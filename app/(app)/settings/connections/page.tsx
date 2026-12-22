import {
  isGoogleConfigured,
  isMcpOAuthConfigured,
  isSlackConfigured,
  readWebhookSecret,
} from '@/src/server/connectors/bootstrap';
import { connectionIdentifier, connectionLabel } from '@/src/server/connectors/labels';
import { canSendAndBook } from '@/src/server/connectors/writeScopes';
import type { AccountType, Provider } from '@/src/server/connectors/types';
import { getBaseUrl } from '@/src/server/http/getBaseUrl';
import { getCurrentWorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense, type ReactNode } from 'react';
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
import { VisibilitySelect } from './visibility-select';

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
  'inline-flex rounded-md bg-ink px-4 py-2 text-sm font-medium text-ink-foreground transition-colors hover:bg-ink/90';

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
  const { error: errorParam } = await searchParams;
  const errorCode = typeof errorParam === 'string' ? errorParam : null;

  const { data } = await supabase
    .from('connected_accounts')
    .select(
      'id, provider, account_type, owner_user_id, scopes, external_account_id, provider_team_name, provider_team_domain, scheduling_url, visibility, status',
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

  const byProvider = (provider: Provider) =>
    accounts.filter((account) => account.provider === provider);
  const otherAccounts = accounts.filter(
    (account) => account.provider !== 'google' && account.provider !== 'slack',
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

      <GoogleCard
        accounts={byProvider('google')}
        configured={isGoogleConfigured()}
        userId={userId}
      />
      <SlackCard accounts={byProvider('slack')} configured={isSlackConfigured()} />

      <Card>
        <h2 className="mb-4 text-lg font-semibold text-ink">Other connectors</h2>
        {otherAccounts.length > 0 && (
          <ul className="mb-6 flex flex-col divide-y divide-line-muted">
            {otherAccounts.map((account) => (
              <AccountItem
                key={account.id}
                account={account}
                showIdentifier
                setup={
                  account.provider === 'fireflies' && account.owner_user_id === userId ? (
                    <FirefliesWebhookSetup accountId={account.id} />
                  ) : null
                }
                sendAndBook={
                  account.provider === 'microsoft' &&
                  account.account_type === 'email' &&
                  account.owner_user_id === userId ? (
                    <SendAndBook provider="microsoft" rows={[account]} />
                  ) : null
                }
              />
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-3">
          <Link href="/api/connectors/microsoft/start" className={linkButton}>
            Connect Microsoft
          </Link>
          <Link href="/api/connectors/calendly/start" className={linkButton}>
            Connect Calendly
          </Link>
          <Link href="/api/connectors/quickbooks/start" className={linkButton}>
            Connect QuickBooks
          </Link>
          <Link href="/api/connectors/stripe/start" className={linkButton}>
            Connect Stripe
          </Link>
          {isMcpOAuthConfigured('fireflies') && (
            <Link href="/api/connectors/fireflies/start" className={linkButton}>
              Connect Fireflies
            </Link>
          )}
          {isMcpOAuthConfigured('granola') && (
            <Link href="/api/connectors/granola/start" className={linkButton}>
              Connect Granola
            </Link>
          )}
        </div>
        <p className="mt-3 max-w-2xl text-sm text-ink-muted">
          Fireflies and Granola: sign in to import your meetings from the last 90 days, with
          summaries, action items and transcripts. New meetings arrive once a day. Granola’s free
          plan shares only the last 30 days, without transcripts.
        </p>
        <div className="mt-6 flex flex-col gap-6">
          <KeyForm
            action={connectStripeWithKey}
            title="Connect Stripe with an API key"
            help="In Stripe, open Developers → API keys → Create restricted key, and give it Read access to Balance, Charges, Customers, Invoices, Subscriptions, Payouts and Events."
            placeholder="rk_live_…"
            connectedNote="Connected. Your Stripe data is importing and shows on Sky and Canopy → Finance in a minute."
          />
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
            connectedNote="Connected. Your pipelines are importing and show on Canopy → Marketing in a minute."
          />
          <details className="text-sm text-ink-muted">
            <summary className="cursor-pointer font-medium text-accent-strong hover:text-accent">
              Use a Fireflies or Granola API key instead
            </summary>
            <p className="mt-2 max-w-2xl">
              A key also brings new meetings in within minutes: Granola’s right away, Fireflies’
              once you set up instant import on the connection.
            </p>
            <div className="mt-4 flex flex-col gap-6">
              <KeyForm
                action={connectFirefliesWithKey}
                title="Connect Fireflies meeting notes"
                help="In Fireflies, open Integrations → Fireflies API and copy your API key. Mimus imports your meetings from the last 90 days: summaries, action items and transcripts."
                placeholder="Fireflies API key"
                connectedNote="Connected. Your meetings are importing. To get new meetings within minutes, open “Set up instant import” on the Fireflies connection above."
              />
              <KeyForm
                action={connectGranolaWithKey}
                title="Connect Granola meeting notes"
                help="Needs a Granola Business or Enterprise plan. In Granola, open Settings → Connect → API keys and create a personal key. Mimus imports your notes from the last 90 days, and new notes as they’re written."
                placeholder="grn_…"
                connectedNote="Connected. Your Granola notes are importing and Sky can search them in a few minutes."
              />
            </div>
          </details>
        </div>
      </Card>
    </div>
  );
}

interface ConnectionGroup {
  key: string;
  heading: string;
  subheading?: string | null;
  rows: AccountRow[];
  action?: ReactNode;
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
    <Link
      href={`/api/connectors/${provider}/start?${params}`}
      className="text-sm font-medium text-accent-strong hover:text-accent"
    >
      Allow sending and booking
    </Link>
  );
}

// The shared MCP-style connector card: one group per connected account
// (Google address or Slack workspace), each with its own Reconnect link
// when needed, then a Connect / Add another button -- or a note for the
// operator when this deployment has no app credentials for the provider.
function ConnectorCard({
  title,
  description,
  groups,
  startHref,
  configured,
  connectLabel,
  addAnotherLabel,
  notConfiguredNote,
}: {
  title: string;
  description: ReactNode;
  groups: ConnectionGroup[];
  startHref: string;
  configured: boolean;
  connectLabel: string;
  addAnotherLabel: string;
  notConfiguredNote: ReactNode;
}) {
  return (
    <Card>
      <h2 className="text-lg font-semibold text-ink">{title}</h2>
      <p className="mt-1 mb-4 text-sm text-ink-muted">{description}</p>

      {groups.length > 0 && (
        <div className="mb-6 flex flex-col gap-4">
          {groups.map((group) => (
            <div
              key={group.key}
              role="group"
              aria-label={group.heading}
              className="rounded-md border border-line-muted p-4"
            >
              <div className="mb-2 flex items-center justify-between gap-3">
                <div className="flex min-w-0 flex-col">
                  <span className="text-sm font-medium break-all text-ink">{group.heading}</span>
                  {group.subheading && (
                    <span className="text-sm break-all text-ink-muted">{group.subheading}</span>
                  )}
                </div>
                {group.rows.some((row) => row.status === 'needs_reauth') && configured ? (
                  <Link
                    href={startHref}
                    className="text-sm font-medium text-accent-strong hover:text-accent"
                  >
                    Reconnect
                  </Link>
                ) : (
                  configured && group.action
                )}
              </div>
              <ul className="flex flex-col divide-y divide-line-muted">
                {group.rows.map((account) => (
                  <AccountItem key={account.id} account={account} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      {configured ? (
        <Link href={startHref} className={linkButton}>
          {groups.length > 0 ? addAnotherLabel : connectLabel}
        </Link>
      ) : (
        <p className="text-sm text-ink-muted">{notConfiguredNote}</p>
      )}
    </Card>
  );
}

// One Google grant connects both Gmail and Calendar for one address, so
// accounts are grouped by address, each listing its two rows.
function GoogleCard({
  accounts,
  configured,
  userId,
}: {
  accounts: AccountRow[];
  configured: boolean;
  userId: string;
}) {
  const byAddress = new Map<string, AccountRow[]>();
  for (const account of accounts) {
    const address = account.external_account_id ?? 'Google account';
    byAddress.set(address, [...(byAddress.get(address) ?? []), account]);
  }

  return (
    <ConnectorCard
      title="Gmail & Google Calendar"
      description={
        <>
          Connect a Google account to give Mimus read-only access to its inbox and calendar. You can
          connect more than one, and separately allow Mimus to send scheduling replies and book
          meetings from one. Our{' '}
          <Link href="/privacy" className="underline underline-offset-2 hover:text-ink">
            Privacy Policy
          </Link>{' '}
          explains how Mimus uses Google data.
        </>
      }
      groups={[...byAddress].map(([address, rows]) => ({
        key: address,
        heading: address,
        rows,
        action: rows.every((row) => row.owner_user_id === userId) ? (
          <SendAndBook provider="google" rows={rows} />
        ) : null,
      }))}
      startHref="/api/connectors/google/start"
      configured={configured}
      connectLabel="Connect Google account"
      addAnotherLabel="Add another Google account"
      notConfiguredNote={
        <>
          Google connection isn&apos;t set up on this deployment yet. The operator needs to set the
          GOOGLE_OAUTH_* environment variables.
        </>
      }
    />
  );
}

// One Slack grant is one row, so each connected Slack workspace is its
// own group, named after the workspace.
function SlackCard({ accounts, configured }: { accounts: AccountRow[]; configured: boolean }) {
  return (
    <ConnectorCard
      title="Slack"
      description="Connect a Slack workspace to give Mimus read-only access to the channels you're in. No DMs. You can connect more than one."
      groups={accounts.map((account) => ({
        key: account.id,
        heading: account.provider_team_name ?? 'Slack workspace',
        subheading: account.provider_team_domain,
        rows: [account],
      }))}
      startHref="/api/connectors/slack/start"
      configured={configured}
      connectLabel="Connect Slack workspace"
      addAnotherLabel="Add another Slack workspace"
      notConfiguredNote={
        <>
          Slack connection isn&apos;t set up on this deployment yet. The operator needs to set the
          SLACK_* environment variables.
        </>
      }
    />
  );
}

function AccountItem({
  account,
  showIdentifier = false,
  sendAndBook,
  setup,
}: {
  account: AccountRow;
  showIdentifier?: boolean;
  sendAndBook?: ReactNode;
  setup?: ReactNode;
}) {
  const identifier = showIdentifier ? connectionIdentifier(account) : null;
  return (
    <li className="flex flex-wrap items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <div className="flex min-w-0 flex-col">
        <span className="flex items-center gap-2 font-medium text-ink">
          {connectionLabel(account.provider, account.account_type)}
          {account.status === 'needs_reauth' && (
            <Badge variant="danger-soft">Needs reconnect</Badge>
          )}
        </span>
        {identifier && <span className="text-sm break-all text-ink-muted">{identifier}</span>}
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
        {sendAndBook}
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
