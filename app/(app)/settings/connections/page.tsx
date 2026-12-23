import {
  isGoogleConfigured,
  isMcpOAuthConfigured,
  isSlackConfigured,
  readWebhookSecret,
} from '@/src/server/connectors/bootstrap';
import { connectionIdentifier, connectionLabel, syncedAgo } from '@/src/server/connectors/labels';
import { canSendAndBook } from '@/src/server/connectors/writeScopes';
import type { AccountType, Provider } from '@/src/server/connectors/types';
import { getBaseUrl } from '@/src/server/http/getBaseUrl';
import { getCurrentWorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense, type ReactNode } from 'react';
import { ConnectorLogo } from '@/components/brand/connector-logo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  connectFirefliesWithKey,
  connectGoHighLevelWithKey,
  connectGranolaWithKey,
  connectStripeWithKey,
  disconnectAccount,
} from './actions';
import { KeyForm } from './key-form';
import { SyncButton } from './sync-button';
import { VisibilitySelect } from './visibility-select';

// Imports started by this page's actions run in after(), inside this limit;
// see google/callback/route.ts.
export const maxDuration = 300;

type SearchParams = Promise<{ [key: string]: string | string[] | undefined }>;

interface AccountRow {
  id: string;
  provider: Provider;
  account_type: AccountType;
  owner_user_id: string;
  scopes: string[] | null;
  external_account_id: string | null;
  provider_team_name: string | null;
  provider_team_domain: string | null;
  scheduling_url: string | null;
  visibility: 'private' | 'team' | 'company';
  status: 'connected' | 'needs_reauth';
  last_synced_at: string | null;
  backfill_completed_at: string | null;
  // Mirror update_connected_accounts (migration 0005): the connector or the
  // workspace Owner may change or disconnect an account, and only Owners
  // and Managers may widen it above Private. RLS still enforces both.
  canEdit: boolean;
  canWiden: boolean;
}

const ERROR_MESSAGES: Record<string, string> = {
  read_only:
    'This workspace is read-only until billing is fixed, so no new accounts can be connected.',
  google_denied: 'Google connection was cancelled.',
  google_invalid_state: 'That Google sign-in expired or came from another session. Try again.',
  google_connect_failed: "Couldn't finish connecting Google. Try again.",
  google_not_configured: "Google connection isn't set up on this deployment yet.",
  microsoft_denied: 'Microsoft connection was cancelled.',
  microsoft_invalid_state:
    'That Microsoft sign-in expired or came from another session. Try again.',
  microsoft_connect_failed: "Couldn't finish connecting Microsoft. Try again.",
  microsoft_not_configured: "Microsoft connection isn't set up on this deployment yet.",
  slack_denied: 'Slack connection was cancelled.',
  slack_invalid_state: 'That Slack sign-in expired or came from another session. Try again.',
  slack_connect_failed: "Couldn't finish connecting Slack. Try again.",
  slack_not_configured: "Slack connection isn't set up on this deployment yet.",
  calendly_denied: 'Calendly connection was cancelled.',
  calendly_invalid_state: 'That Calendly sign-in expired or came from another session. Try again.',
  calendly_connect_failed: "Couldn't finish connecting Calendly. Try again.",
  calendly_not_configured: "Calendly connection isn't set up on this deployment yet.",
  quickbooks_denied: 'QuickBooks connection was cancelled.',
  quickbooks_invalid_state:
    'That QuickBooks sign-in expired or came from another session. Try again.',
  quickbooks_connect_failed: "Couldn't finish connecting QuickBooks. Try again.",
  quickbooks_not_configured: "QuickBooks connection isn't set up on this deployment yet.",
  stripe_denied: 'Stripe connection was cancelled.',
  stripe_invalid_state: 'That Stripe sign-in expired or came from another session. Try again.',
  stripe_connect_failed: "Couldn't finish connecting Stripe. Try again.",
  stripe_not_configured: "Stripe connection isn't set up on this deployment yet.",
  fireflies_denied: 'Fireflies connection was cancelled.',
  fireflies_invalid_state:
    'That Fireflies sign-in expired or came from another session. Try again.',
  fireflies_connect_failed: "Couldn't finish connecting Fireflies. Try again.",
  fireflies_not_configured:
    "Fireflies sign-in isn't set up on this deployment yet. Use an API key instead.",
  fireflies_connected_by_key:
    'That Fireflies account is already connected another way. Disconnect it first, then connect it again.',
  granola_denied: 'Granola connection was cancelled.',
  granola_invalid_state: 'That Granola sign-in expired or came from another session. Try again.',
  granola_connect_failed: "Couldn't finish connecting Granola. Try again.",
  granola_not_configured:
    "Granola sign-in isn't set up on this deployment yet. Use an API key instead.",
  granola_connected_by_key:
    'That Granola account is already connected another way. Disconnect it first, then connect it again.',
};

const linkButton =
  'inline-flex min-h-11 cursor-pointer items-center rounded-md bg-ink px-4 py-2 text-sm font-medium text-ink-foreground transition-colors hover:bg-ink/90';
const textLink = 'text-sm font-medium text-accent-strong hover:text-accent';

interface Tile {
  provider: Provider;
  name: string;
  description: ReactNode;
  // What the Connect and Add another links call one account.
  account?: string;
  // For providers whose sign-in is hidden until the operator sets it up.
  operatorNote?: string;
  // Added to "<name> is connected." after a successful connection.
  connectedNote?: string;
  keyForm?: ReactNode;
}

const TILES: Tile[] = [
  {
    provider: 'google',
    name: 'Gmail & Google Calendar',
    description: (
      <>
        Your inbox and calendar, read-only. You can separately allow Mimus to send scheduling
        replies and book meetings. Our{' '}
        <Link href="/privacy" className="underline underline-offset-2 hover:text-ink">
          Privacy Policy
        </Link>{' '}
        explains how Mimus uses Google data.
      </>
    ),
    account: 'Google account',
    operatorNote:
      "Google connection isn't set up on this deployment yet. The operator needs to set the GOOGLE_OAUTH_* environment variables.",
  },
  {
    provider: 'microsoft',
    name: 'Microsoft Outlook',
    account: 'Microsoft account',
    description:
      'Your Outlook mail and calendar, read-only. You can separately allow Mimus to send scheduling replies and book meetings.',
  },
  {
    provider: 'slack',
    name: 'Slack',
    description: "The channels you're in, read-only. No DMs.",
    account: 'Slack workspace',
    operatorNote:
      "Slack connection isn't set up on this deployment yet. The operator needs to set the SLACK_* environment variables.",
  },
  {
    provider: 'calendly',
    name: 'Calendly',
    description: 'Your booked meetings and your scheduling link.',
  },
  {
    provider: 'quickbooks',
    name: 'QuickBooks',
    description: 'Your company’s accounting data, for Canopy → Finance.',
  },
  {
    provider: 'stripe',
    name: 'Stripe',
    description: 'Your payments, invoices and subscriptions, for Sky and Canopy → Finance.',
    keyForm: (
      <KeyForm
        action={connectStripeWithKey}
        title="Connect Stripe with an API key"
        help="In Stripe, open Developers → API keys → Create restricted key, and give it Read access to Balance, Charges, Customers, Invoices, Subscriptions, Payouts and Events."
        placeholder="rk_live_…"
      />
    ),
  },
  {
    provider: 'gohighlevel',
    name: 'Go High Level',
    description: 'Your pipelines and the contacts on them, for Canopy → Marketing.',
    keyForm: (
      <KeyForm
        action={connectGoHighLevelWithKey}
        title="Connect Go High Level pipelines"
        help="In your GHL sub-account, open Settings → Private Integrations → Create, and tick only opportunities.readonly, contacts.readonly and locations.readonly. Mimus reads your pipelines and the contacts on them; it never changes anything in GHL."
        placeholder="Private Integration token (pit-…)"
        extraField={{
          name: 'locationId',
          label:
            'Location ID (Settings → Business Profile, or the id after /location/ in the GHL address bar)',
          placeholder: 've9EPM428h8vShlRW1KT',
        }}
      />
    ),
  },
  {
    provider: 'fireflies',
    name: 'Fireflies',
    description:
      'Meetings from the last 90 days, with summaries, action items and transcripts. New ones arrive once a day, or within minutes with an API key.',
    connectedNote:
      'If you used an API key, open Manage → Set up instant import to get new meetings within minutes.',
    keyForm: (
      <KeyForm
        action={connectFirefliesWithKey}
        title="Connect Fireflies meeting notes"
        help="In Fireflies, open Integrations → Fireflies API and copy your API key. Mimus imports your meetings from the last 90 days: summaries, action items and transcripts."
        placeholder="Fireflies API key"
      />
    ),
  },
  {
    provider: 'granola',
    name: 'Granola',
    description:
      'Meeting notes from the last 90 days. New ones arrive once a day, or right away with an API key. The free plan shares only the last 30 days, without transcripts.',
    keyForm: (
      <KeyForm
        action={connectGranolaWithKey}
        title="Connect Granola meeting notes"
        help="Needs a Granola Business or Enterprise plan. In Granola, open Settings → Connect → API keys and create a personal key. Mimus imports your notes from the last 90 days, and new notes as they’re written."
        placeholder="grn_…"
      />
    ),
  },
];

export default function ConnectionsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<p className="text-ink-muted">Loading…</p>}>
      <ConnectionsList searchParams={searchParams} />
    </Suspense>
  );
}

async function ConnectionsList({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const context = await getCurrentWorkspaceContext();

  if (!context) {
    return (
      <Card>
        <Link
          href="/sign-in?next=/settings/connections"
          className="font-medium text-accent-strong hover:text-accent"
        >
          Sign in
        </Link>
      </Card>
    );
  }

  const { supabase, workspaceId, userId, role } = context;
  const { error: errorParam, connected: connectedParam } = await searchParams;
  const errorCode = typeof errorParam === 'string' ? errorParam : null;

  const { data } = await supabase
    .from('connected_accounts')
    .select(
      'id, provider, account_type, owner_user_id, scopes, external_account_id, provider_team_name, provider_team_domain, scheduling_url, visibility, status, last_synced_at, backfill_completed_at',
    )
    .eq('workspace_id', workspaceId)
    .in('status', ['connected', 'needs_reauth'])
    .order('created_at');
  const accounts: AccountRow[] = ((data ?? []) as Omit<AccountRow, 'canEdit' | 'canWiden'>[]).map(
    (account) => {
      const canEdit = account.owner_user_id === userId || role === 'owner';
      return { ...account, canEdit, canWiden: canEdit && role !== 'member' };
    },
  );

  // Only for an account that is really there, so a link can't fake it.
  const connectedTile = TILES.find(
    ({ provider }) =>
      provider === connectedParam &&
      accounts.some(
        (account) =>
          account.provider === provider &&
          account.owner_user_id === userId &&
          account.status === 'connected',
      ),
  );

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold text-ink">Connections</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Connect the accounts Mimus reads from. Access is read-only unless you allow Mimus to send
          scheduling replies and book meetings from an account. Each connection has its own
          visibility.
        </p>
      </div>

      {errorCode && (
        <p role="alert" className="rounded-md bg-danger-soft px-4 py-3 text-sm text-danger">
          {ERROR_MESSAGES[errorCode] ?? "Couldn't connect that account. Try again."}
        </p>
      )}

      {connectedTile && !errorCode && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-accent-soft px-4 py-3 text-sm text-ink"
        >
          <p>
            <span className="font-medium">{connectedTile.name} is connected.</span> New data shows
            up within a few minutes. {connectedTile.connectedNote}
          </p>
          <Link href="/settings/connections" className="font-medium underline underline-offset-2">
            Dismiss
          </Link>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {TILES.map((tile) => (
          <ConnectorTile
            key={tile.provider}
            tile={tile}
            accounts={accounts.filter((account) => account.provider === tile.provider)}
            userId={userId}
          />
        ))}
      </div>
    </div>
  );
}

// Whether signing in can work here. Microsoft, Calendly, QuickBooks and
// Stripe always offer it: their start routes explain missing credentials.
function canSignIn(provider: Provider): boolean {
  switch (provider) {
    case 'google':
      return isGoogleConfigured();
    case 'slack':
      return isSlackConfigured();
    case 'fireflies':
    case 'granola':
      return isMcpOAuthConfigured(provider);
    case 'gohighlevel':
      return false;
    default:
      return true;
  }
}

// Sending scheduling replies and booking meetings need permissions a
// normal connect never asks for. Shown only on the user's own accounts:
// the person who connected an account is the only one who can grant it.
function SendAndBook({ provider, rows }: { provider: 'google' | 'microsoft'; rows: AccountRow[] }) {
  const address = rows[0]?.external_account_id ?? '';
  if (rows.every((row) => canSendAndBook(provider, row.scopes))) {
    return <Badge variant="accent-soft">Can send and book</Badge>;
  }
  const params = new URLSearchParams({ access: 'write', account: address });
  return (
    <Link href={`/api/connectors/${provider}/start?${params}`} className={textLink}>
      Allow sending and booking
    </Link>
  );
}

// One connector. The user's own accounts decide its state: a teammate's
// shared account must not stop them connecting theirs.
function ConnectorTile({
  tile,
  accounts,
  userId,
}: {
  tile: Tile;
  accounts: AccountRow[];
  userId: string;
}) {
  const { provider, name, keyForm } = tile;
  const own = accounts.filter((account) => account.owner_user_id === userId);
  const working = own.filter((account) => account.status === 'connected');
  const needsReauth = working.length < own.length;
  const connected = own.length > 0 && !needsReauth;
  const signIn = canSignIn(provider);
  const startHref = `/api/connectors/${provider}/start`;
  const headingId = `connector-${provider}`;
  const ownGroups = groupAccounts(own).length;

  const keySection = keyForm && (
    <details className="w-full">
      <summary className={signIn || connected ? `w-fit cursor-pointer ${textLink}` : linkButton}>
        {connected ? 'Add another with an API key' : 'Connect with an API key'}
      </summary>
      {keyForm}
    </details>
  );

  let badge = <Badge className="normal-case!">Not connected</Badge>;
  if (needsReauth) {
    badge = (
      <Badge variant="danger-soft" className="normal-case!">
        Needs reconnect
      </Badge>
    );
  } else if (connected) {
    badge = (
      <Badge variant="accent-soft" className="normal-case!">
        {ownGroups > 1 ? `Connected · ${ownGroups} accounts` : 'Connected'}
      </Badge>
    );
  } else if (accounts.length > 0) {
    badge = <Badge className="normal-case!">Connected by a teammate</Badge>;
  } else if (!signIn && !keyForm) {
    badge = <Badge className="normal-case!">Not available</Badge>;
  }

  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-4 rounded-card border border-line-muted bg-paper-raised p-5 text-ink has-[details[open]]:col-span-full"
    >
      <div className="flex items-start gap-3">
        <ConnectorLogo provider={provider} />
        <div className="flex min-w-0 flex-col items-start gap-1.5">
          <h2 id={headingId} className="text-base font-semibold text-ink">
            {name}
          </h2>
          {badge}
        </div>
      </div>
      <p className="text-sm text-ink-muted">{tile.description}</p>

      <div className="mt-auto flex flex-col gap-3">
        {working.length > 0 && <p className="text-xs text-ink-muted">{syncedAgo(working)}</p>}
        <div className="flex flex-wrap items-center gap-3">
          {connected && (
            <Button disabled className="min-h-11 cursor-not-allowed">
              Connected
            </Button>
          )}
          {!connected && signIn && (
            <Link href={startHref} prefetch={false} className={linkButton}>
              {needsReauth ? 'Reconnect' : 'Connect'} {tile.account ?? name}
            </Link>
          )}
          {!connected && keySection}
          {!connected && !signIn && !keyForm && (
            <p className="text-sm text-ink-muted">{tile.operatorNote}</p>
          )}
          {working.length > 0 && <SyncButton provider={provider} name={name} />}
        </div>

        {accounts.length > 0 && (
          <details className="border-t border-line-muted pt-3">
            <summary className={`w-fit cursor-pointer ${textLink}`}>Manage</summary>
            <div className="mt-3 flex flex-col gap-4">
              {groupAccounts(accounts).map((group) => (
                <AccountGroup key={group.key} group={group} userId={userId} />
              ))}
              {own.length > 0 && signIn && (
                <Link href={startHref} prefetch={false} className={`w-fit ${textLink}`}>
                  Add another {tile.account ?? `${name} account`}
                </Link>
              )}
              {connected && keySection}
            </div>
          </details>
        )}
      </div>
    </section>
  );
}

interface ConnectionGroup {
  key: string;
  heading: string;
  subheading?: string | null;
  rows: AccountRow[];
}

// One Google or Microsoft grant connects both mail and calendar for one
// address, so those rows are grouped by address. Every other grant is one
// row, named after its workspace or business.
function groupAccounts(accounts: AccountRow[]): ConnectionGroup[] {
  const groups = new Map<string, ConnectionGroup>();
  for (const account of accounts) {
    const byAddress = account.provider === 'google' || account.provider === 'microsoft';
    const key = (byAddress && account.external_account_id) || account.id;
    const group = groups.get(key);
    if (group) {
      group.rows.push(account);
      continue;
    }
    groups.set(key, {
      key,
      heading:
        account.provider === 'slack'
          ? (account.provider_team_name ?? 'Slack workspace')
          : (connectionIdentifier(account) ??
            connectionLabel(account.provider, account.account_type)),
      subheading: account.provider === 'slack' ? account.provider_team_domain : null,
      rows: [account],
    });
  }
  return [...groups.values()];
}

function AccountGroup({ group, userId }: { group: ConnectionGroup; userId: string }) {
  const { rows } = group;
  const { provider } = rows[0];
  const isOwn = rows.every((row) => row.owner_user_id === userId);
  // Microsoft's permissions are recorded on its mail row.
  const writeRows =
    provider === 'microsoft' ? rows.filter((row) => row.account_type === 'email') : rows;
  return (
    <div
      role="group"
      aria-label={group.heading}
      className="rounded-md border border-line-muted p-4"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col">
          <span className="text-sm font-medium break-all text-ink">{group.heading}</span>
          {group.subheading && (
            <span className="text-sm break-all text-ink-muted">{group.subheading}</span>
          )}
        </div>
        {(provider === 'google' || provider === 'microsoft') &&
          isOwn &&
          writeRows.length > 0 &&
          rows.every((row) => row.status === 'connected') &&
          canSignIn(provider) && <SendAndBook provider={provider} rows={writeRows} />}
      </div>
      <ul className="flex flex-col divide-y divide-line-muted">
        {rows.map((account) => (
          <AccountItem
            key={account.id}
            account={account}
            setup={
              provider === 'fireflies' && isOwn ? (
                <FirefliesWebhookSetup accountId={account.id} />
              ) : null
            }
          />
        ))}
      </ul>
    </div>
  );
}

function AccountItem({ account, setup }: { account: AccountRow; setup?: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <div className="flex min-w-0 flex-col">
        <span className="flex items-center gap-2 font-medium text-ink">
          {connectionLabel(account.provider, account.account_type)}
          {account.status === 'needs_reauth' && (
            <Badge variant="danger-soft">Needs reconnect</Badge>
          )}
        </span>
        {account.provider === 'stripe' && account.canEdit && (
          // Stripe Apps have no revoke API, so disconnecting here can't end access there.
          <span className="text-xs text-ink-faint">
            To end access in Stripe too, uninstall the Mimus app or delete the key you pasted.
          </span>
        )}
        {account.provider === 'gohighlevel' && account.canEdit && (
          <span className="text-xs text-ink-faint">
            To end access in Go High Level too, delete the Private Integration there.
          </span>
        )}
        {account.provider === 'fireflies' && account.canEdit && (
          <span className="text-xs text-ink-faint">
            To end access in Fireflies too, delete the API key and the Mimus webhook there.
          </span>
        )}
        {setup}
      </div>
      <div className="flex items-center gap-3">
        {account.canEdit ? (
          <>
            <VisibilitySelect
              accountId={account.id}
              visibility={account.visibility}
              canWiden={account.canWiden}
            />
            <DisconnectButton accountId={account.id} />
          </>
        ) : (
          <Badge variant="accent-soft">{account.visibility}</Badge>
        )}
      </div>
    </li>
  );
}

function DisconnectButton({ accountId }: { accountId: string }) {
  async function onSubmit() {
    'use server';
    await disconnectAccount(accountId);
  }

  return (
    <form action={onSubmit}>
      <Button variant="danger" size="sm" type="submit">
        Disconnect
      </Button>
    </form>
  );
}

// Fireflies has no API to register a webhook, so the person who connected
// it pastes this URL and secret into Fireflies themselves. Shown only to
// them: the secret is what proves a delivery came from their Fireflies.
async function FirefliesWebhookSetup({ accountId }: { accountId: string }) {
  const secret = await readWebhookSecret(accountId);
  if (!secret) return null;
  const url = `${await getBaseUrl()}/api/webhooks/fireflies?account=${accountId}`;
  const field =
    'w-full rounded-md border border-line-muted bg-paper px-2 py-1 font-mono text-xs text-ink';
  return (
    <details className="mt-2 text-sm text-ink-muted">
      <summary className="cursor-pointer font-medium text-accent-strong hover:text-accent">
        Set up instant import
      </summary>
      <div className="mt-2 flex max-w-xl flex-col gap-2">
        <p>
          Without this, new meetings arrive once a day. In Fireflies, open Settings → Developer
          settings → Webhooks, paste these, tick “Meeting transcribed” and “Resend when a meeting’s
          notes change”, and save.
        </p>
        <label className="flex flex-col gap-1">
          Webhook URL
          <input readOnly value={url} className={field} />
        </label>
        <label className="flex flex-col gap-1">
          Signing secret
          <input readOnly value={secret} className={field} />
        </label>
      </div>
    </details>
  );
}
