import { completeGhlKeyConnection } from '@/src/server/connectors/gohighlevel/connect';
import { syncGhlAccount } from '@/src/server/connectors/gohighlevel/sync';
import { pollDueAccounts } from '@/src/server/connectors/pollDueAccounts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LOCATION_ID,
  locationResponse,
  makeFixtureFactory,
  mockGhl,
  opportunity,
  pipelinesResponse,
  searchResponse,
  stubGhlEnv,
  TOKEN,
} from './fixtures';

describe('syncGhlAccount', () => {
  const fx = makeFixtureFactory();
  // What GHL returns for the current run, page by page.
  let pages: unknown[][];
  let searches: URLSearchParams[];
  let unauthorized: boolean;

  beforeEach(() => {
    stubGhlEnv();
    searches = [];
    unauthorized = false;
    mockGhl((url) => {
      if (unauthorized) return Response.json({ statusCode: 401 }, { status: 401 });
      if (url.pathname === `/locations/${LOCATION_ID}`) return locationResponse();
      if (url.pathname === '/opportunities/pipelines') return pipelinesResponse();
      if (url.pathname === '/opportunities/search') {
        searches.push(url.searchParams);
        const index = url.searchParams.has('startAfterId')
          ? pages.findIndex(
              (page) =>
                (page.at(-1) as { id: string } | undefined)?.id ===
                url.searchParams.get('startAfterId'),
            ) + 1
          : 0;
        const page = pages[index] ?? [];
        const last = page.at(-1) as { id: string } | undefined;
        return searchResponse(
          page,
          last && pages[index + 1] ? { startAfter: 1, id: last.id } : undefined,
        );
      }
    });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  async function connect() {
    const { workspaceId, userId } = await fx.makeWorkspaceUser();
    const [row] = await completeGhlKeyConnection({
      workspaceId,
      userId,
      apiKey: TOKEN,
      locationId: LOCATION_ID,
    });
    return row.id;
  }

  const opportunities = async (accountId: string) =>
    (
      await fx.supabase
        .from('crm_opportunities')
        .select('*')
        .eq('connected_account_id', accountId)
        .order('provider_id')
        .throwOnError()
    ).data!;

  const history = async (accountId: string) =>
    (
      await fx.supabase
        .from('crm_stage_changes')
        .select('from_stage_id, to_stage_id, from_status, to_status')
        .eq('connected_account_id', accountId)
        .not('from_status', 'is', null)
        .throwOnError()
    ).data!;

  it('imports pipelines with stages in order, and every opportunity across pages', async () => {
    const full = Array.from({ length: 100 }, (_, i) =>
      opportunity(`o${String(i).padStart(3, '0')}`),
    );
    pages = [full, [opportunity('o100', { contact: null, name: 'Walk-in' })]];
    const accountId = await connect();

    await syncGhlAccount(accountId);

    const { data: pipelines } = await fx.supabase
      .from('crm_pipelines')
      .select('provider_id, name, stages')
      .eq('connected_account_id', accountId)
      .throwOnError();
    expect(pipelines).toEqual([
      {
        provider_id: 'pipe-1',
        name: 'New patients',
        stages: [
          { id: 'st-new', name: 'New lead', position: 0 },
          { id: 'st-booked', name: 'Booked', position: 1 },
          { id: 'st-won', name: 'Treatment started', position: 2 },
        ],
      },
    ]);

    const rows = await opportunities(accountId);
    expect(rows).toHaveLength(101);
    expect(rows[0]).toMatchObject({
      provider_id: 'o000',
      pipeline_id: 'pipe-1',
      stage_id: 'st-new',
      status: 'open',
      monetary_value: 1200,
      contact_provider_id: 'contact-o000',
      contact_name: 'Contact o000',
      contact_email: 'o000@example.com',
      contact_phone: '+15555550100',
      contact_tags: ['lead'],
      source: 'Facebook ad',
      deleted_at: null,
    });
    expect(Date.parse(rows[0].stage_changed_at)).toBe(Date.parse('2026-12-01T10:00:00.000Z'));
    // No contact on the opportunity: its own name stands in.
    expect(rows[100]).toMatchObject({ provider_id: 'o100', contact_name: 'Walk-in' });

    expect(searches[0].get('locationId')).toBe(LOCATION_ID);
    expect(searches[0].get('status')).toBe('all');
    expect(searches[0].get('limit')).toBe('100');
    expect(searches[1].get('startAfterId')).toBe('o099');

    const { data: account } = await fx.supabase
      .from('connected_accounts')
      .select('backfill_completed_at, last_synced_at')
      .eq('id', accountId)
      .single()
      .throwOnError();
    expect(account!.backfill_completed_at).not.toBeNull();
    expect(account!.last_synced_at).not.toBeNull();
  });

  it('records stage moves and wins, soft-deletes what GHL dropped, and replays cleanly', async () => {
    pages = [[opportunity('a'), opportunity('b'), opportunity('c')]];
    const accountId = await connect();
    await syncGhlAccount(accountId);

    pages = [
      [
        opportunity('a', {
          pipelineStageId: 'st-booked',
          lastStageChangeAt: '2026-12-20T09:00:00.000Z',
        }),
        opportunity('b', { status: 'won', lastStatusChangeAt: '2026-12-20T11:00:00.000Z' }),
      ],
    ];
    await syncGhlAccount(accountId);
    await syncGhlAccount(accountId);

    const rows = await opportunities(accountId);
    expect(rows.map((r) => [r.provider_id, r.stage_id, r.status, r.deleted_at === null])).toEqual([
      ['a', 'st-booked', 'open', true],
      ['b', 'st-new', 'won', true],
      ['c', 'st-new', 'open', false],
    ]);
    expect(await history(accountId)).toEqual(
      expect.arrayContaining([
        {
          from_stage_id: 'st-new',
          to_stage_id: 'st-booked',
          from_status: 'open',
          to_status: 'open',
        },
        { from_stage_id: 'st-new', to_stage_id: 'st-new', from_status: 'open', to_status: 'won' },
      ]),
    );
    expect(await history(accountId)).toHaveLength(2);
  });

  it('a revoked token puts the connection in needs_reauth when the daily poll runs', async () => {
    pages = [[opportunity('a')]];
    const accountId = await connect();
    await syncGhlAccount(accountId);
    await fx.supabase
      .from('connected_accounts')
      .update({ last_synced_at: '2026-01-01T00:00:00Z' })
      .eq('id', accountId)
      .throwOnError();
    unauthorized = true;

    const result = await pollDueAccounts('gohighlevel', { limit: 50 });

    expect(result.failed).toContain(accountId);
    const { data } = await fx.supabase
      .from('connected_accounts')
      .select('status')
      .eq('id', accountId)
      .single()
      .throwOnError();
    expect(data!.status).toBe('needs_reauth');
  });
});
