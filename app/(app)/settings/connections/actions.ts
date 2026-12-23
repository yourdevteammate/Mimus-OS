'use server';

import { assertWorkspaceWritable, isWorkspaceReadOnly } from '@/src/server/billing/killSwitch';
import {
  completeFirefliesKeyConnection,
  completeGranolaKeyConnection,
  completeStripeKeyConnection,
  completeGhlKeyConnection,
  getConnector,
  registerGranolaWebhook,
} from '@/src/server/connectors/bootstrap';
import { claimAccountsToSync, syncAccount } from '@/src/server/connectors/syncNow';
import type { ConnectedAccountRow, Provider } from '@/src/server/connectors/types';
import { getBaseUrl } from '@/src/server/http/getBaseUrl';
import { getCurrentWorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { after } from 'next/server';

async function requireContext() {
  const context = await getCurrentWorkspaceContext();
  if (!context) {
    throw new Error('Not signed in');
  }
  return context;
}

export async function updateConnectionVisibility(
  connectedAccountId: string,
  visibility: 'private' | 'team' | 'company',
) {
  const { supabase, workspaceId } = await requireContext();
  // Narrowing back to Private is a privacy control the policy promises
  // always works, so only widening is blocked while billing is lapsed.
  if (visibility !== 'private') {
    await assertWorkspaceWritable(workspaceId);
  }
  const { data, error } = await supabase
    .from('connected_accounts')
    .update({ visibility })
    .eq('id', connectedAccountId)
    .select('id');
  if (error) {
    throw new Error(
      error.code === '42501'
        ? 'Only Owners and Managers can share an account beyond Private.'
        : error.message,
    );
  }
  if (!data?.length) {
    throw new Error('You can’t change this account’s visibility.');
  }
  revalidatePath('/settings/connections');
}

// No assertWorkspaceWritable: disconnecting is how a user withdraws
// Mimus's access, which the Privacy Policy promises works even while
// billing is past due or canceled.
export async function disconnectAccount(connectedAccountId: string) {
  const { supabase } = await requireContext();

  // This update, through the signed-in user's own RLS-scoped client, is
  // the authorization check -- it only succeeds under
  // update_connected_accounts' policy (owner or workspace Owner). The
  // connector's disconnect() then does the work RLS structurally can't
  // authorize (revoking the provider token, purging content rows), via
  // the service role.
  const { data, error } = await supabase
    .from('connected_accounts')
    .update({ status: 'disconnected', disconnected_at: new Date().toISOString() })
    .eq('id', connectedAccountId)
    .select('provider')
    .single();
  if (error) throw error;

  await getConnector(data.provider as Provider).disconnect(connectedAccountId);
  revalidatePath('/settings/connections');
}

export type SyncState = { message: string | null; error: string | null };

// The sync runs after the response: an import can take minutes. Only the
// caller's own accounts are claimed, so an unknown provider matches none.
export async function syncProvider(provider: Provider): Promise<SyncState> {
  const { workspaceId, userId } = await requireContext();
  if (await isWorkspaceReadOnly(workspaceId)) {
    return {
      message: null,
      error: 'This workspace is read-only until billing is fixed, so nothing new can be synced.',
    };
  }
  const accounts = await claimAccountsToSync({ workspaceId, userId, provider });
  if (accounts.length === 0) {
    return { message: 'Synced recently. Try again in a few minutes.', error: null };
  }
  for (const account of accounts) {
    after(() => syncAccount(provider, account));
  }
  return { message: 'Sync started. New data shows up within a few minutes.', error: null };
}

export type KeyFormState = { error: string | null };

// Connects an account from an API key the user pastes (Stripe without the
// Stripe App; Fireflies and Granola always). The import runs after the
// response, like the OAuth callbacks' first import.
async function connectWithKey(
  provider: Provider,
  label: string,
  complete: (params: {
    workspaceId: string;
    userId: string;
    apiKey: string;
  }) => Promise<ConnectedAccountRow[]>,
  formData: FormData,
  afterConnect?: (connectedAccountId: string) => Promise<void>,
): Promise<KeyFormState> {
  const { workspaceId, userId } = await requireContext();
  // A lapsed workspace can't add accounts (each one starts an import).
  await assertWorkspaceWritable(workspaceId);

  let rows;
  try {
    rows = await complete({ workspaceId, userId, apiKey: String(formData.get('apiKey') ?? '') });
  } catch (err) {
    return { error: err instanceof Error ? err.message : `Could not connect ${label}.` };
  }
  for (const row of rows) {
    after(async () => {
      // Webhook setup failing leaves the daily poll, so it never blocks the import.
      await afterConnect?.(row.id).catch((err) =>
        console.error(`${label} webhook setup failed for account ${row.id}`, err),
      );
      await getConnector(provider)
        .backfill(row.id)
        .catch((err) => console.error(`${label} import failed for account ${row.id}`, err));
    });
  }
  revalidatePath('/settings/connections');
  redirect(`/settings/connections?connected=${provider}`);
}

export async function connectStripeWithKey(
  _previous: KeyFormState,
  formData: FormData,
): Promise<KeyFormState> {
  return connectWithKey('stripe', 'Stripe', completeStripeKeyConnection, formData);
}

export async function connectGoHighLevelWithKey(
  _previous: KeyFormState,
  formData: FormData,
): Promise<KeyFormState> {
  const locationId = String(formData.get('locationId') ?? '');
  return connectWithKey(
    'gohighlevel',
    'Go High Level',
    (params) => completeGhlKeyConnection({ ...params, locationId }),
    formData,
  );
}

export async function connectFirefliesWithKey(
  _previous: KeyFormState,
  formData: FormData,
): Promise<KeyFormState> {
  return connectWithKey('fireflies', 'Fireflies', completeFirefliesKeyConnection, formData);
}

export async function connectGranolaWithKey(
  _previous: KeyFormState,
  formData: FormData,
): Promise<KeyFormState> {
  // Granola delivers to this deployment's own origin.
  const origin = await getBaseUrl();
  return connectWithKey('granola', 'Granola', completeGranolaKeyConnection, formData, (id) =>
    registerGranolaWebhook(id, origin),
  );
}
