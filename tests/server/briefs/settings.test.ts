import { createServiceClient } from '@/src/db/service';
import { getReport, listReports, setItemStatus } from '@/src/server/briefs/reports';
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

  it('is off by default, saves an owner’s choices, and tidies the lists', async () => {
    expect(await loadBriefPreferences(owner, fx.workspaceId, fx.owner.id)).toEqual(
      DEFAULT_BRIEF_PREFERENCES,
    );
    await save(owner, fx.owner.id, {
      morningEnabled: true,
      morningTime: '06:30',
      headings: [' PHC ', '', 'phc', 'MAG 330'],
      skipMeetings: [],
    });
    expect(await loadBriefPreferences(owner, fx.workspaceId, fx.owner.id)).toMatchObject({
      morningEnabled: true,
      morningTime: '06:30',
      eodEnabled: false,
      headings: ['PHC', 'MAG 330'],
      skipMeetings: [],
    });
  });

  it('puts the Sunday batch only on a calendar the owner connected', async () => {
    const mine = await fx.connect(fx.owner, 'google', 'calendar');
    const shared = await fx.connect(fx.bob, 'google', 'calendar', 'company');
    await save(owner, fx.owner.id, { sundayCalendarAccountId: mine });
    expect(await loadBriefPreferences(owner, fx.workspaceId, fx.owner.id)).toMatchObject({
      sundayCalendarAccountId: mine,
    });
    await expect(save(owner, fx.owner.id, { sundayCalendarAccountId: shared })).rejects.toThrow(
      /row-level security/,
    );
  });

  it('matches the defaults the database uses', async () => {
    const { data } = await service
      .from('brief_settings')
      .upsert({ workspace_id: fx.workspaceId, user_id: fx.bob.id })
      .select('*')
      .single()
      .throwOnError();
    expect(data).toMatchObject({
      skip_meetings: DEFAULT_BRIEF_PREFERENCES.skipMeetings,
      morning_time: '06:00:00',
      eod_time: '17:00:00',
    });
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
        heading: 'PHC',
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
