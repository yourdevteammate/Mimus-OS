import { createServiceClient } from '@/src/db/service';
import { markNeedsReauthIfRevoked, isRevokedAuthError } from '@/src/server/connectors/authErrors';
import { getConnector } from '@/src/server/connectors/bootstrap';
import { connectionIdentifier, connectionLabel } from '@/src/server/connectors/labels';
import type { ConnectedAccountRow, Provider } from '@/src/server/connectors/types';
import { sourceKey } from '@/src/server/briefs/sources';
import type { BriefRun } from '@/src/server/briefs/types';

// Slack arrives live, and Outlook has no poll: both are read as last synced.
const POLLED = new Set<Provider>([
  'google',
  'calendly',
  'stripe',
  'fireflies',
  'granola',
  // GHL's only other sync is daily: this keeps midday and evening digests current.
  'gohighlevel',
]);
const READ = new Set<Provider>([...POLLED, 'microsoft', 'slack']);

// Leaves most of the function's 300 seconds for reading and writing.
const REFRESH_TIMEOUT_MS = 90_000;

type Account = ConnectedAccountRow & {
  scheduling_url: string | null;
  provider_team_name: string | null;
};

// Brings the owner's own accounts up to date just before a run, and returns
// one line per account that wasn't fully read. One failure never stops a run.
export async function refreshAccounts(
  run: Pick<BriefRun, 'workspace_id' | 'user_id'>,
  sourcesOff: string[] = [],
  timeoutMs = REFRESH_TIMEOUT_MS,
): Promise<string[]> {
  const { data } = await createServiceClient()
    .from('connected_accounts')
    .select('*')
    .eq('workspace_id', run.workspace_id)
    .eq('owner_user_id', run.user_id)
    .neq('status', 'disconnected')
    .order('created_at')
    .throwOnError();
  const accounts = ((data ?? []) as Account[]).filter(
    (account) => READ.has(account.provider) && !sourcesOff.includes(sourceKey(account)),
  );
  if (!accounts.length) return ['No sources to read.'];

  const lines = await Promise.all(
    accounts.map(async (account) => {
      const name = [
        connectionLabel(account.provider, account.account_type),
        account.provider === 'slack' ? account.provider_team_name : connectionIdentifier(account),
      ]
        .filter(Boolean)
        .join(' · ');
      if (account.status !== 'connected') return `${name}: not read, needs reconnecting.`;
      if (!POLLED.has(account.provider)) return null;
      let timer: NodeJS.Timeout | undefined;
      try {
        const timeout = new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), timeoutMs);
        });
        const outcome = await Promise.race([
          getConnector(account.provider).poll(account.id),
          timeout,
        ]);
        return outcome === 'timeout'
          ? `${name}: still syncing, recent items may be missing.`
          : null;
      } catch (err) {
        console.error(`[briefs] refreshing account ${account.id} failed`, err);
        await markNeedsReauthIfRevoked(err, account.id);
        return isRevokedAuthError(err)
          ? `${name}: not read, needs reconnecting.`
          : `${name}: could not refresh, recent items may be missing.`;
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  return lines.filter((line): line is string => line !== null);
}
