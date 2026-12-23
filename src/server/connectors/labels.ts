import type { AccountType, Provider } from '@/src/server/connectors/types';

// One OAuth grant can produce several connected_accounts rows (Google and
// Microsoft each create an email row and a calendar row), so the UI names
// each row by what it actually reads rather than by provider alone.
const LABELS: Record<Provider, Partial<Record<AccountType, string>>> = {
  google: { email: 'Google Gmail', calendar: 'Google Calendar' },
  microsoft: { email: 'Outlook Mail', calendar: 'Outlook Calendar' },
  slack: { slack: 'Slack' },
  calendly: { scheduling: 'Calendly' },
  quickbooks: { accounting: 'QuickBooks' },
  stripe: { payments: 'Stripe' },
  fireflies: { meetings: 'Fireflies' },
  granola: { meetings: 'Granola' },
  gohighlevel: { crm: 'Go High Level' },
};

export function connectionLabel(provider: Provider, accountType: AccountType): string {
  return LABELS[provider][accountType] ?? provider;
}

// The line under the label that tells two connections of the same kind
// apart. Calendly's external_account_id is an API URI (the connector needs
// it for API calls) that means nothing to a person, so a Calendly account
// shows its public booking link instead -- or nothing, for a connection
// made before Mimus read that link.
export function connectionIdentifier(account: {
  provider: Provider;
  external_account_id: string | null;
  scheduling_url: string | null;
  provider_team_name?: string | null;
}): string | null {
  // A QuickBooks realm id, Stripe acct_ id or GHL location id means nothing; the business name does.
  if (
    account.provider === 'quickbooks' ||
    account.provider === 'stripe' ||
    account.provider === 'fireflies' ||
    account.provider === 'granola' ||
    account.provider === 'gohighlevel'
  ) {
    return account.provider_team_name ?? null;
  }
  if (account.provider === 'calendly') {
    return account.scheduling_url?.replace(/^https?:\/\//, '') ?? null;
  }
  return account.external_account_id;
}

// How fresh a connector is, judged by its longest-waiting account.
// Microsoft and Slack only record backfill_completed_at.
export function syncedAgo(
  accounts: { last_synced_at: string | null; backfill_completed_at: string | null }[],
  now: Date = new Date(),
): string {
  if (accounts.some((account) => !account.backfill_completed_at)) return 'First import in progress';
  const oldest = Math.min(
    ...accounts.map((account) =>
      Math.max(
        Date.parse(account.backfill_completed_at!),
        account.last_synced_at ? Date.parse(account.last_synced_at) : 0,
      ),
    ),
  );
  const minutes = Math.floor((now.getTime() - oldest) / 60_000);
  if (minutes < 1) return 'Last synced just now';
  const format = new Intl.RelativeTimeFormat('en');
  if (minutes < 60) return `Last synced ${format.format(-minutes, 'minute')}`;
  if (minutes < 24 * 60) return `Last synced ${format.format(-Math.floor(minutes / 60), 'hour')}`;
  return `Last synced ${format.format(-Math.floor(minutes / (24 * 60)), 'day')}`;
}
