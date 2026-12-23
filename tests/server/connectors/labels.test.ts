import { connectionIdentifier, connectionLabel, syncedAgo } from '@/src/server/connectors/labels';
import { describe, expect, it } from 'vitest';

describe('connectionLabel', () => {
  it.each([
    ['google', 'email', 'Google Gmail'],
    ['google', 'calendar', 'Google Calendar'],
    ['microsoft', 'email', 'Outlook Mail'],
    ['microsoft', 'calendar', 'Outlook Calendar'],
    ['slack', 'slack', 'Slack'],
    ['calendly', 'scheduling', 'Calendly'],
  ] as const)('labels %s/%s as %s', (provider, accountType, label) => {
    expect(connectionLabel(provider, accountType)).toBe(label);
  });
});

describe('connectionIdentifier', () => {
  it('shows the address for an email or calendar account', () => {
    expect(
      connectionIdentifier({
        provider: 'microsoft',
        external_account_id: 'sam@example.com',
        scheduling_url: null,
      }),
    ).toBe('sam@example.com');
  });

  it('shows a Calendly account’s booking link, not its API user URI', () => {
    expect(
      connectionIdentifier({
        provider: 'calendly',
        external_account_id: 'https://api.calendly.com/users/af17cec9',
        scheduling_url: 'https://calendly.com/tech-team',
      }),
    ).toBe('calendly.com/tech-team');
  });

  it('shows nothing for a Calendly account whose booking link was never read', () => {
    expect(
      connectionIdentifier({
        provider: 'calendly',
        external_account_id: 'https://api.calendly.com/users/af17cec9',
        scheduling_url: null,
      }),
    ).toBeNull();
  });
  it('shows a QuickBooks company by name, not by its realm id', () => {
    expect(
      connectionIdentifier({
        provider: 'quickbooks',
        external_account_id: '9130350000000001',
        scheduling_url: null,
        provider_team_name: 'Sandbox Co',
      }),
    ).toBe('Sandbox Co');
  });
  it('shows a Stripe account by its business name, not by its acct_ id', () => {
    expect(connectionLabel('stripe', 'payments')).toBe('Stripe');
    expect(
      connectionIdentifier({
        provider: 'stripe',
        external_account_id: 'acct_1TestMerchant',
        scheduling_url: null,
        provider_team_name: 'Acme Payments',
      }),
    ).toBe('Acme Payments');
  });
});

describe('syncedAgo', () => {
  const now = new Date('2026-01-02T12:00:00Z');
  const account = (last_synced_at: string | null, backfill_completed_at: string | null) => ({
    last_synced_at,
    backfill_completed_at,
  });

  it('uses the later of the last sync and the import', () => {
    expect(syncedAgo([account('2026-01-02T11:55:00Z', '2026-01-01T00:00:00Z')], now)).toBe(
      'Last synced 5 minutes ago',
    );
    // Microsoft and Slack only record the import.
    expect(syncedAgo([account(null, '2026-01-02T09:00:00Z')], now)).toBe('Last synced 3 hours ago');
  });

  it('shows the longest-waiting account, and an import still running first', () => {
    const old = account('2025-12-31T12:00:00Z', '2025-12-01T00:00:00Z');
    const fresh = account('2026-01-02T12:00:00Z', '2025-12-01T00:00:00Z');
    expect(syncedAgo([fresh], now)).toBe('Last synced just now');
    expect(syncedAgo([fresh, old], now)).toBe('Last synced 2 days ago');
    expect(syncedAgo([fresh, account(null, null)], now)).toBe('First import in progress');
  });
});
