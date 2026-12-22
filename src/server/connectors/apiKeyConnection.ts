import { createServiceClient } from '@/src/db/service';
import { readStoredAccessToken } from '@/src/server/connectors/accessToken';
import type { AccountType, ConnectedAccountRow, Provider } from '@/src/server/connectors/types';
import {
  bufferToPgBytea,
  decryptToken,
  encryptToken,
  pgByteaToBuffer,
} from '@/src/server/crypto/tokenVault';

// Meeting-notes connections (Fireflies, Granola). A pasted API key is
// stored like an access token with no refresh token and no scopes, and used
// as is until it's removed or the provider rejects it (then needs_reauth).
// An OAuth sign-in (mcpOAuth.ts) stores its tokens and granted scopes the
// same way: non-null scopes is what marks an OAuth connection.

// The same account can't be connected both ways where the two read
// different ids for the same meeting (Granola), or every note would import twice.
export class ConnectionMethodConflictError extends Error {
  constructor(label: string) {
    super(
      `This ${label} account is already connected another way. Disconnect it first, then connect it again.`,
    );
    this.name = 'ConnectionMethodConflictError';
  }
}

export async function saveApiKeyConnection(params: {
  workspaceId: string;
  userId: string;
  provider: Provider;
  accountType: AccountType;
  externalAccountId: string;
  name: string | null;
  // The API key, or an OAuth access token.
  apiKey: string;
  refreshToken?: string | null;
  // Granted OAuth scopes; leave out for a pasted key.
  scopes?: string[] | null;
  // Set for providers whose key and OAuth reads use different meeting ids.
  refuseMethodSwitch?: string;
  // Generated only for a brand-new row: a reconnect keeps the secret the
  // user already pasted into the provider.
  newWebhookSecret?: () => string;
}): Promise<ConnectedAccountRow> {
  const supabase = createServiceClient();
  const { ciphertext, keyVersion } = await encryptToken(params.apiKey);
  const secret = {
    encrypted_access_token: bufferToPgBytea(ciphertext),
    encrypted_refresh_token: params.refreshToken
      ? bufferToPgBytea((await encryptToken(params.refreshToken)).ciphertext)
      : null,
    key_version: keyVersion,
    updated_at: new Date().toISOString(),
  };

  // Private by default, like every connection. Reconnecting (a new key after
  // needs_reauth) keeps the row, its visibility and the imported notes.
  const { data: existing } = await supabase
    .from('connected_accounts')
    .select('id, scopes')
    .eq('workspace_id', params.workspaceId)
    .eq('owner_user_id', params.userId)
    .eq('provider', params.provider)
    .eq('external_account_id', params.externalAccountId)
    .neq('status', 'disconnected')
    .limit(1)
    .maybeSingle()
    .throwOnError();

  const scopes = params.scopes ?? null;
  if (existing && params.refuseMethodSwitch && Boolean(existing.scopes) !== Boolean(scopes)) {
    throw new ConnectionMethodConflictError(params.refuseMethodSwitch);
  }

  let accountId: string;
  if (existing) {
    accountId = existing.id as string;
    // The webhook secret was encrypted under the old key version: re-encrypt
    // it alongside the new key so one key_version reads both.
    const webhookSecret = await readWebhookSecret(accountId);
    await supabase
      .from('connected_account_secrets')
      .update({ ...secret, ...(await encryptedWebhookSecret(webhookSecret)) })
      .eq('connected_account_id', accountId)
      .throwOnError();
  } else {
    const { data: account } = await supabase
      .from('connected_accounts')
      .insert({
        workspace_id: params.workspaceId,
        owner_user_id: params.userId,
        provider: params.provider,
        account_type: params.accountType,
        visibility: 'private',
        external_account_id: params.externalAccountId,
        scopes,
      })
      .select('id')
      .single()
      .throwOnError();
    accountId = account!.id as string;
    await supabase
      .from('connected_account_secrets')
      .insert({
        connected_account_id: accountId,
        ...secret,
        ...(await encryptedWebhookSecret(params.newWebhookSecret?.() ?? null)),
      })
      .throwOnError();
  }

  const { data: row } = await supabase
    .from('connected_accounts')
    .update({ status: 'connected', provider_team_name: params.name, scopes })
    .eq('id', accountId)
    .select('*')
    .single()
    .throwOnError();
  return row as ConnectedAccountRow;
}

export async function readApiKey(connectedAccountId: string): Promise<string> {
  return (await readStoredAccessToken(connectedAccountId)).accessToken;
}

// Null for an unknown account or one without a secret: the caller rejects
// the delivery either way.
export async function readWebhookSecret(connectedAccountId: string): Promise<string | null> {
  const { data } = await createServiceClient()
    .from('connected_account_secrets')
    .select('encrypted_webhook_secret, key_version')
    .eq('connected_account_id', connectedAccountId)
    .maybeSingle();
  if (!data?.encrypted_webhook_secret || data.key_version == null) return null;
  return decryptToken(pgByteaToBuffer(data.encrypted_webhook_secret as string), data.key_version);
}

// Granola hands back its signing secret after the account exists.
export async function storeWebhookSecret(connectedAccountId: string, secret: string) {
  const supabase = createServiceClient();
  const { data } = await supabase
    .from('connected_account_secrets')
    .select('key_version')
    .eq('connected_account_id', connectedAccountId)
    .single()
    .throwOnError();
  const { ciphertext, keyVersion } = await encryptToken(secret);
  // shortcut: one key_version column covers both secrets, so a key rotation
  // between connect and this call would leave them on different versions;
  // give the webhook secret its own key_version column if rotation lands.
  if (keyVersion !== data!.key_version) {
    throw new Error('Token key version changed since the API key was stored; reconnect.');
  }
  await supabase
    .from('connected_account_secrets')
    .update({ encrypted_webhook_secret: bufferToPgBytea(ciphertext) })
    .eq('connected_account_id', connectedAccountId)
    .throwOnError();
}

async function encryptedWebhookSecret(secret: string | null) {
  if (!secret) return {};
  return { encrypted_webhook_secret: bufferToPgBytea((await encryptToken(secret)).ciphertext) };
}
