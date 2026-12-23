import { createServiceClient } from '@/src/db/service';
import { runTool, type ToolContext } from '@/src/server/agent/tools';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgentFixture, type AgentFixture } from '../fixtures';

const NOW = new Date('2026-12-22T12:00:00Z');

describe('searchPipeline tool (real local Supabase)', () => {
  let fx: AgentFixture;
  let owner: ToolContext;
  let alice: ToolContext;
  let adaId: string;

  beforeAll(async () => {
    fx = await createAgentFixture('Pipeline tool');
    // The owner's GHL is private: only the owner may see it.
    const ghl = await fx.connect(fx.owner, 'gohighlevel', 'crm', 'private');
    const service = createServiceClient();
    const base = { workspace_id: fx.workspaceId, connected_account_id: ghl };
    await service
      .from('crm_pipelines')
      .insert({
        ...base,
        provider_id: 'p1',
        name: 'Leads',
        stages: [
          { id: 's-new', name: 'New lead', position: 0 },
          { id: 's-booked', name: 'Booked', position: 1 },
        ],
      })
      .throwOnError();
    const opp = (id: string, fields: object) => ({
      ...base,
      provider_id: id,
      pipeline_id: 'p1',
      stage_id: 's-new',
      status: 'open',
      monetary_value: 300,
      ...fields,
    });
    const { data } = await service
      .from('crm_opportunities')
      .insert([
        opp('ada', {
          contact_name: 'Ada Lovelace',
          contact_email: 'ada@example.com',
          stage_id: 's-booked',
          stage_changed_at: '2026-11-22T12:00:00Z',
        }),
        opp('bo', { contact_name: 'Bo Diddley', stage_changed_at: '2026-12-21T12:00:00Z' }),
        opp('cy', { contact_name: 'Cy Twombly', status: 'won' }),
      ])
      .select('id, provider_id')
      .throwOnError();
    adaId = data!.find((row) => row.provider_id === 'ada')!.id as string;
    const ctx = async (user: typeof fx.owner) => ({
      supabase: await fx.signIn(user),
      userId: user.id,
      workspaceId: fx.workspaceId,
      now: NOW,
    });
    [owner, alice] = await Promise.all([ctx(fx.owner), ctx(fx.alice)]);
  });
  afterAll(() => fx.cleanup());

  it('finds a contact by name or email with their stage, cited to Ground', async () => {
    const result = await runTool(['searchPipeline'], 'searchPipeline', { query: 'ada@' }, owner);

    expect(result.isError).toBe(false);
    expect((result.data as { opportunities: unknown[] }).opportunities).toEqual([
      expect.objectContaining({
        contact: 'Ada Lovelace',
        email: 'ada@example.com',
        pipeline: 'Leads',
        stage: 'Booked',
        status: 'open',
        value: 300,
        daysInStage: 30,
        stalled: true,
      }),
    ]);
    expect(result.sources).toEqual([
      {
        kind: 'crm',
        id: adaId,
        title: 'Ada Lovelace · Booked',
        timestamp: '2026-11-22T12:00:00+00:00',
        provider: 'gohighlevel',
      },
    ]);
  });

  it('filters to stalled or by status', async () => {
    const stalled = await runTool(['searchPipeline'], 'searchPipeline', { stalled: true }, owner);
    expect(
      (stalled.data as { opportunities: { contact: string }[] }).opportunities.map(
        (o) => o.contact,
      ),
    ).toEqual(['Ada Lovelace']);

    const won = await runTool(['searchPipeline'], 'searchPipeline', { status: 'won' }, owner);
    expect(
      (won.data as { opportunities: { contact: string }[] }).opportunities.map((o) => o.contact),
    ).toEqual(['Cy Twombly']);
  });

  it('shows another member nothing from a private connection', async () => {
    const result = await runTool(['searchPipeline'], 'searchPipeline', {}, alice);
    expect(result.data).toMatchObject({ opportunities: [] });
    expect(result.sources).toEqual([]);
  });
});
