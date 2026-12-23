import { createServiceClient } from '@/src/db/service';
import { getConnector } from '@/src/server/connectors/bootstrap';
import { registerConnector } from '@/src/server/connectors/registry';
import { claimAccountsToSync, syncAccount } from '@/src/server/connectors/syncNow';
import type { Connector, Provider } from '@/src/server/connectors/types';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const NOW = new Date();
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

describe('sync now', () => {
  const supabase = createServiceClient();
  const userIds: string[] = [];
  const poll = vi.fn<(id: string) => Promise<void>>(async () => {});
  const backfill = vi.fn<(id: string) => Promise<void>>(async () => {});
  const real: Connector[] = [];
  let workspaceId: string;
  let userId: string;

  async function makeUser() {
    const id = randomUUID();
    const { error } = await supabase.auth.admin.createUser({
      id,
      email: `sync-now-${id}@example.com`,
      email_confirm: true,
    });
    if (error) throw error;
    userIds.push(id);
    return id;
  }

  beforeEach(async () => {
    for (const provider of ['calendly', 'slack', 'microsoft'] as const) {
      const connector = getConnector(provider);
      real.push(connector);
      registerConnector({ ...connector, poll, backfill });
    }
    const { data: company } = await supabase
      .from('companies')
      .insert({ name: 'Sync now co' })
      .select('id')
      .single()
      .throwOnError();
    const { data: workspace } = await supabase
      .from('workspaces')
      .insert({ company_id: company!.id, name: 'Sync now ws' })
      .select('id')
      .single()
      .throwOnError();
    workspaceId = workspace!.id as string;
    userId = await makeUser();
  });

  afterEach(async () => {
    poll.mockReset();
    backfill.mockReset();
    real.splice(0).forEach(registerConnector);
    await Promise.all(userIds.splice(0).map((id) => supabase.auth.admin.deleteUser(id)));
  });

  async function makeAccount(overrides: Record<string, unknown> = {}) {
    const { data } = await supabase
      .from('connected_accounts')
      .insert({
        workspace_id: workspaceId,
        owner_user_id: userId,
        provider: 'calendly',
        account_type: 'scheduling',
        external_account_id: randomUUID(),
        backfill_completed_at: minutesAgo(60),
        ...overrides,
      })
      .select('id')
      .single()
      .throwOnError();
    return data!.id as string;
  }

  const claim = async (provider: Provider = 'calendly', now = NOW) =>
    (await claimAccountsToSync({ workspaceId, userId, provider, now })).map((row) => row.id);

  it('claims only the user’s own connected accounts of that provider', async () => {
    const own = await makeAccount();
    await makeAccount({ owner_user_id: await makeUser(), visibility: 'company' });
    await makeAccount({ status: 'needs_reauth' });
    await makeAccount({ provider: 'slack', account_type: 'slack' });

    expect(await claim()).toEqual([own]);
  });

  it('claims an account once per 10 minutes, even for simultaneous clicks', async () => {
    const id = await makeAccount();

    const claims = await Promise.all([claim(), claim()]);
    expect(claims.flat()).toEqual([id]);
    expect(await claim('calendly', new Date(NOW.getTime() + 9 * 60_000))).toEqual([]);
    expect(await claim('calendly', new Date(NOW.getTime() + 11 * 60_000))).toEqual([id]);
  });

  it('leaves a first import that may still be running alone, and retries an old one', async () => {
    await makeAccount({ backfill_completed_at: null });
    const stuck = await makeAccount({ backfill_completed_at: null, created_at: minutesAgo(30) });

    expect(await claim()).toEqual([stuck]);
  });

  it('polls when the provider can, and re-imports otherwise', async () => {
    const calendly = await makeAccount();
    await syncAccount('calendly', { id: calendly, backfill_completed_at: minutesAgo(60) });
    expect(poll).toHaveBeenCalledExactlyOnceWith(calendly);
    expect(backfill).not.toHaveBeenCalled();

    // An unfinished first import, and the two providers without a poll.
    await syncAccount('calendly', { id: calendly, backfill_completed_at: null });
    await syncAccount('slack', { id: calendly, backfill_completed_at: minutesAgo(60) });
    await syncAccount('microsoft', { id: calendly, backfill_completed_at: minutesAgo(60) });
    expect(backfill).toHaveBeenCalledTimes(3);
    expect(poll).toHaveBeenCalledTimes(1);
  });

  it('flags an account whose access was revoked, so its tile offers Reconnect', async () => {
    const id = await makeAccount();
    poll.mockRejectedValue(Object.assign(new Error('revoked'), { code: 'invalid_grant' }));

    await syncAccount('calendly', { id, backfill_completed_at: minutesAgo(60) });

    const { data } = await supabase
      .from('connected_accounts')
      .select('status')
      .eq('id', id)
      .single()
      .throwOnError();
    expect(data!.status).toBe('needs_reauth');
  });
});
