// Re-syncs one provider's accounts that have no webhook subscription:
// Calendly's Free plan has none, and Google's, QuickBooks' and Stripe's
// daily catch-ups run here too. Kept at the connectors root, like resumeBackfills.ts, so the cron
// routes can import it.
import { createServiceClient } from '@/src/db/service';
import { markNeedsReauthIfRevoked } from '@/src/server/connectors/authErrors';
import { getConnector } from '@/src/server/connectors/bootstrap';

// An account synced more recently than this isn't due again yet.
export const POLL_INTERVAL_MS = 10 * 60 * 1000;

// Longest-waiting first. Accounts whose first import never finished are
// left to resume-backfills, and accounts that need reconnecting are
// skipped (the token refresh that failed for them would only fail again).
export async function pollDueAccounts(
  provider:
    'google' | 'calendly' | 'quickbooks' | 'stripe' | 'fireflies' | 'granola' | 'gohighlevel',
  { limit = 10, now = new Date() }: { limit?: number; now?: Date } = {},
): Promise<{ polled: string[]; failed: string[] }> {
  const supabase = createServiceClient();
  const { data } = await supabase
    .from('connected_accounts')
    .select('id')
    .eq('provider', provider)
    .eq('status', 'connected')
    .is('watch_channel_id', null)
    .not('backfill_completed_at', 'is', null)
    // Null: imported before its provider had a poll (Google).
    .or(
      `last_synced_at.is.null,last_synced_at.lt.${new Date(now.getTime() - POLL_INTERVAL_MS).toISOString()}`,
    )
    // A failed poll leaves last_synced_at old; ordering by the last attempt
    // first stops a few failing accounts from taking every run's slots.
    .order('last_attempt_at', { ascending: true, nullsFirst: true })
    .order('last_synced_at', { ascending: true })
    .limit(limit)
    .throwOnError();

  const polled: string[] = [];
  const failed: string[] = [];
  // One at a time, so a run stays well inside one function's time limit
  // and one account's failure doesn't stop the rest.
  for (const account of data ?? []) {
    await supabase
      .from('connected_accounts')
      .update({ last_attempt_at: now.toISOString() })
      .eq('id', account.id)
      .throwOnError();
    try {
      await getConnector(provider).poll(account.id);
      polled.push(account.id);
    } catch (err) {
      console.error(`Polling ${provider} account ${account.id} failed`, err);
      await markNeedsReauthIfRevoked(err, account.id);
      failed.push(account.id);
    }
  }
  return { polled, failed };
}
