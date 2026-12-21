import { createServiceClient } from '@/src/db/service';
import { getReport, listReports, setItemStatus } from '@/src/server/briefs/reports';
import { DEFAULT_INSTRUCTIONS } from '@/src/server/briefs/defaultInstructions';
import {
  DEFAULT_BRIEF_PREFERENCES,
  loadBriefPreferences,
  saveBriefPreferences,
} from '@/src/server/briefs/settings';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgentFixture, type AgentFixture } from '../agent/fixtures';

describe('brief settings and item status', () => {
  const service = createServiceClient();
  let fx: AgentFixture;
  let owner: SupabaseClient;
  let member: SupabaseClient;

  beforeAll(async () => {
    fx = await createAgentFixture('Brief settings');
    [owner, member] = await Promise.all([fx.signIn(fx.owner), fx.signIn(fx.alice)]);
  });
  afterAll(() => fx.cleanup());

  const save = (client: SupabaseClient, userId: string, changes = {}) =>
    saveBriefPreferences(client, fx.workspaceId, userId, {
      ...DEFAULT_BRIEF_PREFERENCES,
      ...changes,
    });

  it('is off by default, and saves an owner’s choices', async () => {
    expect(await loadBriefPreferences(owner, fx.workspaceId, fx.owner.id)).toEqual(
      DEFAULT_BRIEF_PREFERENCES,
    );
    await save(owner, fx.owner.id, {
      morningEnabled: true,
      morningTime: '06:30',
      instructions: 'Only mail from clients.',
      eodSourcesOff: ['slack/slack'],
    });
    expect(await loadBriefPreferences(owner, fx.workspaceId, fx.owner.id)).toMatchObject({
      morningEnabled: true,
      morningTime: '06:30',
      eodEnabled: false,
      instructions: 'Only mail from clients.',
      morningSourcesOff: [],
      eodSourcesOff: ['slack/slack'],
    });
  });

  it('matches the defaults the database uses', async () => {
    const { data } = await service
      .from('brief_settings')
      .upsert({ workspace_id: fx.workspaceId, user_id: fx.bob.id })
      .select('*')
      .single()
      .throwOnError();
    expect(data).toMatchObject({
      instructions: '',
      morning_sources_off: [],
      eod_sources_off: [],
      morning_time: '06:00:00',
      eod_time: '17:00:00',
      midday_enabled: false,
      midday_time: '12:30:00',
      midday_sources_off: [],
    });
  });

  it('starts everyone from the default text, and keeps an unedited one on it', async () => {
    expect(DEFAULT_BRIEF_PREFERENCES.instructions).toBe(DEFAULT_INSTRUCTIONS);
    for (const instructions of [DEFAULT_INSTRUCTIONS, `${DEFAULT_INSTRUCTIONS}\n`, '  ']) {
      await save(owner, fx.owner.id, { instructions });
      const { data } = await service
        .from('brief_settings')
        .select('instructions')
        .eq('workspace_id', fx.workspaceId)
        .eq('user_id', fx.owner.id)
        .single()
        .throwOnError();
      expect(data!.instructions).toBe('');
    }
    expect(await loadBriefPreferences(owner, fx.workspaceId, fx.owner.id)).toMatchObject({
      instructions: DEFAULT_INSTRUCTIONS,
    });
  });

  it('refuses unknown sources, and a report that is on with nothing to read', async () => {
    await fx.connect(fx.owner, 'google', 'email');
    await expect(
      save(owner, fx.owner.id, { morningSourcesOff: ['google/everything'] }),
    ).rejects.toThrow('Unknown source');
    const off = { eodSourcesOff: ['google/email'] };
    await expect(save(owner, fx.owner.id, { eodEnabled: true, ...off })).rejects.toThrow(
      'EOD digest needs at least one source',
    );
    await save(owner, fx.owner.id, off);
    await expect(
      save(owner, fx.owner.id, { middayEnabled: true, middaySourcesOff: ['google/email'] }),
    ).rejects.toThrow('Midday digest needs at least one source');
  });

  it('saves the midday digest like the other two', async () => {
    await save(owner, fx.owner.id, {
      middayEnabled: true,
      middayTime: '13:15',
      middaySourcesOff: ['slack/slack'],
    });
    expect(await loadBriefPreferences(owner, fx.workspaceId, fx.owner.id)).toMatchObject({
      middayEnabled: true,
      middayTime: '13:15',
      middaySourcesOff: ['slack/slack'],
    });
    await expect(save(owner, fx.owner.id, { middayTime: '12:60' })).rejects.toThrow(
      'needs a time',
    );
  });

  it('refuses a bad time, and the database refuses a member', async () => {
    await expect(save(owner, fx.owner.id, { eodTime: '25:00' })).rejects.toThrow('needs a time');
    await expect(save(member, fx.alice.id)).rejects.toThrow(/row-level security/);
  });

  it('lets only the owner of an item change it, and undo it', async () => {
    const mine = { workspace_id: fx.workspaceId, user_id: fx.owner.id };
    const { data: item } = await service
      .from('brief_items')
      .insert({
        ...mine,
        thread_key: 'email:x',
        tier: 'today',
        heading: 'Clients',
        counterparty: 'Sam',
        status_line: 'Asked',
        ball: 'me',
      })
      .select('id')
      .single()
      .throwOnError();
    const { data: report } = await service
      .from('brief_reports')
      .insert({
        ...mine,
        kind: 'eod',
        day: '2026-12-22',
        status: 'ok',
        content: { items: [{ id: item!.id }] },
      })
      .select('id')
      .single()
      .throwOnError();
    const scope = { supabase: owner, workspaceId: fx.workspaceId, userId: fx.owner.id };

    await setItemStatus(scope, item!.id, 'ignored');
    expect((await getReport(scope, report!.id)).statuses).toEqual({ [item!.id]: 'ignored' });
    await setItemStatus(scope, item!.id, 'open');
    expect((await getReport(scope, report!.id)).statuses).toEqual({ [item!.id]: 'open' });
    expect(await listReports(scope, 'morning')).toEqual([]);

    await expect(
      setItemStatus({ ...scope, supabase: member }, item!.id, 'ignored'),
    ).rejects.toThrow();
  });
});
