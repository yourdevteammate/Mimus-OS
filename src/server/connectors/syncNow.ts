// "Sync again" on the connections page. Kept at the connectors root, like
// pollDueAccounts.ts, so the page's actions can import it.
import { createServiceClient } from '@/src/db/service';
import { markNeedsReauthIfRevoked } from '@/src/server/connectors/authErrors';
import { getConnector } from '@/src/server/connectors/bootstrap';
import { POLL_INTERVAL_MS } from '@/src/server/connectors/pollDueAccounts';
import type { Provider } from '@/src/server/connectors/types';
import { embedAfterImport } from '@/src/server/rag/embedPending';

// Their poll() isn't implemented; re-running the import is safe and catches them up.
const NO_POLL = new Set<Provider>(['microsoft', 'slack']);

interface AccountToSync {
  id: string;
  backfill_completed_at: string | null;
}

// Marks the user's own accounts as being synced and returns them. One
// conditional update, so two clicks can't both claim an account; one tried
// in the last 10 minutes, or still on its first import, isn't claimed.
export async function claimAccountsToSync({
  workspaceId,
  userId,
  provider,
  now = new Date(),
}: {
  workspaceId: string;
  userId: string;
  provider: Provider;
  now?: Date;
}): Promise<AccountToSync[]> {
  const cutoff = new Date(now.getTime() - POLL_INTERVAL_MS).toISOString();
  const { data } = await createServiceClient()
    .from('connected_accounts')
    .update({ last_attempt_at: now.toISOString() })
    .eq('workspace_id', workspaceId)
    .eq('owner_user_id', userId)
    .eq('provider', provider)
    .eq('status', 'connected')
    .or(`last_attempt_at.is.null,last_attempt_at.lt.${cutoff}`)
    .or(`backfill_completed_at.not.is.null,created_at.lt.${cutoff}`)
    .select('id, backfill_completed_at')
    .throwOnError();
  return data ?? [];
}

export async function syncAccount(provider: Provider, account: AccountToSync): Promise<void> {
  const connector = getConnector(provider);
  try {
    if (NO_POLL.has(provider) || !account.backfill_completed_at) {
      await connector.backfill(account.id);
    } else {
      await connector.poll(account.id);
    }
    await embedAfterImport(account.id);
  } catch (err) {
    console.error(`Syncing ${provider} account ${account.id} failed`, err);
    await markNeedsReauthIfRevoked(err, account.id);
  }
}
