import { createServiceClient } from '@/src/db/service';
import {
  getOpportunity,
  getPipelineBoards,
  getPipelineSummary,
} from '@/src/server/marketing/pipeline';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgentFixture, type AgentFixture } from '../agent/fixtures';

const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

describe('marketing pipeline read layer', () => {
  let fx: AgentFixture;
  let account: string;
  let adaId: string;

  beforeAll(async () => {
    fx = await createAgentFixture('ghl-pipeline');
    // Alice's GHL is private to start with; Bob has his own, hidden one.
    account = await fx.connect(fx.alice, 'gohighlevel', 'crm', 'private');
    const hidden = await fx.connect(fx.bob, 'gohighlevel', 'crm', 'private');
    const service = createServiceClient();
    const base = { workspace_id: fx.workspaceId, connected_account_id: account };
    await service
      .from('crm_pipelines')
      .insert([
        {
          ...base,
          provider_id: 'p1',
          name: 'New patients',
          stages: [
            { id: 's-new', name: 'New lead', position: 0 },
            { id: 's-booked', name: 'Booked', position: 1 },
          ],
        },
        { ...base, connected_account_id: hidden, provider_id: 'p2', name: 'Hidden', stages: [] },
      ])
      .throwOnError();
    const opp = (id: string, fields: object) => ({
      ...base,
      provider_id: id,
      pipeline_id: 'p1',
      stage_id: 's-new',
      status: 'open',
      monetary_value: 100,
      ...fields,
    });
    const { data } = await service
      .from('crm_opportunities')
      .insert([
        opp('ada', {
          contact_name: 'Ada',
          contact_email: 'ada@example.com',
          monetary_value: 1000,
          stage_changed_at: ago(20),
          provider_created_at: ago(30),
        }),
        opp('bo', { contact_name: 'Bo', stage_id: 's-booked', stage_changed_at: ago(2) }),
        opp('cy', { contact_name: 'Cy', status: 'won', monetary_value: 500 }),
        {
          ...opp('hid', { contact_name: 'Hidden' }),
          connected_account_id: hidden,
          pipeline_id: 'p2',
        },
      ])
      .select('id, provider_id')
      .throwOnError();
    adaId = data!.find((row) => row.provider_id === 'ada')!.id as string;
    // Ada moves on to Booked today.
    await service
      .from('crm_opportunities')
      .update({ stage_id: 's-booked', stage_changed_at: ago(0) })
      .eq('id', adaId)
      .throwOnError();
  });

  afterAll(async () => {
    await fx.cleanup();
  });

  it('shows the owner nothing while the connection is private', async () => {
    const owner = await fx.signIn(fx.owner);
    expect(await getPipelineBoards(owner, fx.workspaceId)).toEqual([]);
    expect((await getPipelineSummary(owner, [fx.workspaceId])).size).toBe(0);
  });

  it('builds a board per visible pipeline, stages in order, open deals in their columns', async () => {
    const alice = await fx.signIn(fx.alice);
    const boards = await getPipelineBoards(alice, fx.workspaceId);

    expect(boards).toHaveLength(1);
    expect(boards[0]).toMatchObject({
      id: 'p1',
      name: 'New patients',
      stages: [
        { id: 's-new', label: 'New lead' },
        { id: 's-booked', label: 'Booked' },
      ],
    });
    const deals = boards[0].deals;
    // Won deals leave the board.
    expect(deals.map((d) => d.company).sort()).toEqual(['Ada', 'Bo']);
    const ada = deals.find((d) => d.company === 'Ada')!;
    expect(ada).toMatchObject({
      stage: 's-booked',
      amount: 1000,
      daysInStage: 0,
      href: `/ground/opportunity/${adaId}`,
    });
    expect(ada.flagged).toBeFalsy();
  });

  it('flags opportunities unmoved for 14 days or more as stalled', async () => {
    const service = createServiceClient();
    await service
      .from('crm_opportunities')
      .update({ stage_changed_at: ago(15) })
      .eq('connected_account_id', account)
      .eq('provider_id', 'bo')
      .throwOnError();
    const alice = await fx.signIn(fx.alice);
    const bo = (await getPipelineBoards(alice, fx.workspaceId))[0].deals.find(
      (d) => d.company === 'Bo',
    )!;
    expect(bo).toMatchObject({ flagged: true, flagReason: 'Stalled 15 days' });

    const summary = (await getPipelineSummary(alice, [fx.workspaceId])).get(fx.workspaceId);
    expect(summary).toMatchObject({ openCount: 2, openValue: 1100, stalledCount: 1 });
  });

  it('gives one opportunity with its stage journey, and nothing to those who cannot see it', async () => {
    const alice = await fx.signIn(fx.alice);
    const detail = await getOpportunity(alice, adaId);
    expect(detail).toMatchObject({
      contactName: 'Ada',
      contactEmail: 'ada@example.com',
      pipelineName: 'New patients',
      stageName: 'Booked',
      status: 'open',
      value: 1000,
    });
    expect(detail!.journey.map((step) => step.stageName)).toEqual(['New lead', 'Booked']);

    const owner = await fx.signIn(fx.owner);
    expect(await getOpportunity(owner, adaId)).toBeNull();
  });
});
