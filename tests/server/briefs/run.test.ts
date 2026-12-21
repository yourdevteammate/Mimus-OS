import { createClientAsUser } from '@/src/db/asUser';
import { createServiceClient } from '@/src/db/service';
import type { AiCompletion, AiCompletionRequest } from '@/src/server/agent/providers/types';
import { refreshAccounts } from '@/src/server/briefs/refresh';
import { runBrief } from '@/src/server/briefs/run';
import type { BriefKind, BriefRun, ReportContent } from '@/src/server/briefs/types';
import { getConnector } from '@/src/server/connectors/bootstrap';
import { writeScopesFor } from '@/src/server/connectors/writeScopes';
import { upsertEvent, upsertMessage, type NormalizedMessage } from '@/src/server/shared/normalize';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentFixture, type AgentFixture } from '../agent/fixtures';

// A Tuesday, 07:00 in Los Angeles.
const NOW = new Date('2026-12-22T15:00:00Z');
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

type Answer =
  Record<string, unknown> | ((data: { candidates: { ref: string }[] }) => Record<string, unknown>);

describe('runBrief', () => {
  const service = createServiceClient();
  let fx: AgentFixture;
  let email: string;
  let calls: string;
  const prompts: AiCompletionRequest[] = [];

  beforeEach(async () => {
    prompts.length = 0;
    fx = await createAgentFixture('Briefs');
    email = await fx.connect(fx.owner, 'google', 'email');
    calls = await fx.connect(fx.owner, 'fireflies', 'meetings');
    await service
      .from('scheduling_rules')
      .insert({
        workspace_id: fx.workspaceId,
        user_id: fx.owner.id,
        time_zone: 'America/Los_Angeles',
      })
      .throwOnError();
    await service
      .from('brief_settings')
      .insert({
        workspace_id: fx.workspaceId,
        user_id: fx.owner.id,
        morning_enabled: true,
        headings: ['AI Teammates'],
        instructions: 'Never mention the Contreras invoice.',
      })
      .throwOnError();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  // The model is the one mocked boundary.
  const model =
    (answer: Answer, stopReason: AiCompletion['stopReason'] = 'tool_use') =>
    () => ({
      complete: vi.fn(async (request: AiCompletionRequest): Promise<AiCompletion> => {
        prompts.push(structuredClone(request));
        const data = JSON.parse(request.messages[0].content as string);
        return {
          modelId: 'gpt-6.1-sol',
          stopReason,
          usage: { inputTokens: 1000, outputTokens: 100 },
          content: [
            {
              type: 'tool_use',
              id: 'x',
              name: 'submit_report',
              input: typeof answer === 'function' ? answer(data) : answer,
            },
          ],
        };
      }),
    });
  // Lists every candidate it was given.
  const listAll: Answer = (data) => ({
    items: data.candidates.map(({ ref }) => ({
      ref,
      tier: 'today',
      heading: 'AI Teammates',
      counterparty: 'Someone',
      status: 'Waiting',
      ball: 'me',
    })),
    resolved: [],
    meetings: [],
    ignored: 'Promos.',
  });

  async function claim(kind: BriefKind = 'morning', day = '2026-12-22'): Promise<BriefRun> {
    const { data } = await service
      .from('brief_reports')
      .insert({ workspace_id: fx.workspaceId, user_id: fx.owner.id, kind, day })
      .select('*')
      .single()
      .throwOnError();
    return data as BriefRun;
  }

  async function report(run: BriefRun) {
    const { data } = await service
      .from('brief_reports')
      .select('*')
      .eq('id', run.id)
      .single()
      .throwOnError();
    return data as { status: string; coverage: string[]; content: ReportContent };
  }

  async function write(answer: Answer = listAll, kind: BriefKind = 'morning', day?: string) {
    const run = await claim(kind, day);
    await runBrief(run, { provider: model(answer), refresh: async () => [], now: NOW });
    return report(run);
  }

  const mail = (accountId: string, id: string, extra: Partial<NormalizedMessage> = {}) =>
    upsertMessage(fx.workspaceId, accountId, {
      providerMessageId: id,
      threadId: `t-${id}`,
      subject: `Subject ${id}`,
      bodyText: `Body ${id}`,
      direction: 'inbound',
      sentAt: hoursAgo(3),
      from: { email: 'sam@client.com', displayName: 'Sam' },
      ...extra,
    });
  const promptText = () => prompts.at(-1)!.messages[0].content as string;

  it('writes a report from the owner’s own mail, saves its items, and logs the spend', async () => {
    const messageId = await mail(email, 'm1');
    const result = await write();

    expect(result.status).toBe('ok');
    expect(result.content.timeZone).toBe('America/Los_Angeles');
    expect(result.content.items).toMatchObject([
      { thread_key: `email:${email}:t-m1`, tier: 'today', heading: 'AI Teammates', messageId },
    ]);
    expect(prompts[0].toolChoice).toEqual({ name: 'submit_report' });
    expect(prompts[0].system).toContain('Never mention the Contreras invoice.');
    const { data: log } = await service
      .from('agent_logs')
      .select('nature, status, user_id')
      .eq('workspace_id', fx.workspaceId)
      .single()
      .throwOnError();
    expect(log).toEqual({ nature: 'morning_brief', status: 'ok', user_id: fx.owner.id });
  });

  it('never shows the model another user’s mail, not even mail shared with the owner', async () => {
    await mail(await fx.connect(fx.bob, 'google', 'email'), 'private');
    await mail(await fx.connect(fx.bob, 'google', 'email', 'company'), 'shared');
    await mail(email, 'mine');
    await write();
    expect(promptText()).toContain('Subject mine');
    expect(promptText()).not.toMatch(/Subject (private|shared)/);
  });

  it('acts as the owner in the database: another user’s private rows do not exist', async () => {
    await mail(await fx.connect(fx.bob, 'google', 'email'), 'private');
    const { data } = await createClientAsUser(fx.owner.id)
      .from('messages')
      .select('id')
      .throwOnError();
    expect(data).toEqual([]);
  });

  it('never reads a skipped meeting, and leaves the transcript out of the others', async () => {
    const call = (id: string, title: string, attendee: string) =>
      upsertMessage(fx.workspaceId, calls, {
        providerMessageId: id,
        subject: title,
        bodyText: `Summary\nNotes from ${id}\n\nTranscript\nAlice: verbatim ${id}`,
        direction: 'inbound',
        sentAt: hoursAgo(5),
        participants: [{ person: { email: attendee }, role: 'to' }],
      });
    await call('ok', 'Pilot review', 'sam@client.com');
    await call('title', 'Immigration check-in', 'sam@client.com');
    await call('person', 'Quick chat', 'kim@smith-legal.com');
    await write();
    expect(promptText()).toContain('Notes from ok');
    expect(promptText()).not.toMatch(/Notes from (title|person)|verbatim/);
  });

  it('lists a call’s commitments once, then carries them', async () => {
    await upsertMessage(fx.workspaceId, calls, {
      providerMessageId: 'c1',
      subject: 'Pilot review',
      bodyText: 'Summary\nAlice sends the proposal',
      direction: 'inbound',
      sentAt: hoursAgo(5),
    });
    await write();
    const eod = await write({ items: [], resolved: [] }, 'eod');
    expect(JSON.parse(promptText()).candidates).toEqual([]);
    expect(eod.content.items).toHaveLength(1);
  });

  it('never resurfaces an ignored item; a done one returns only on a new reply', async () => {
    await mail(email, 'ignored');
    await mail(email, 'done');
    await write();
    const close = (id: string, status: string) =>
      service
        .from('brief_items')
        .update({ status, resolved_at: hoursAgo(1) })
        .eq('thread_key', `email:${email}:t-${id}`)
        .throwOnError();
    await close('ignored', 'ignored');
    await close('done', 'done');

    expect((await write(listAll, 'eod')).content.items).toEqual([]);

    await mail(email, 'ignored-2', { threadId: 't-ignored', sentAt: hoursAgo(0.5) });
    await mail(email, 'done-2', { threadId: 't-done', sentAt: hoursAgo(0.5) });
    const next = await write(listAll, 'morning', '2026-12-23');
    expect(next.content.items.map((item) => item.thread_key)).toEqual([`email:${email}:t-done`]);
  });

  it('gives today’s meetings their history, and flags overlaps', async () => {
    const calendar = await fx.connect(fx.owner, 'google', 'calendar');
    await mail(email, 'history', { sentAt: hoursAgo(24 * 20), subject: 'Pilot terms' });
    const event = (id: string, start: string, end: string) =>
      upsertEvent(fx.workspaceId, calendar, {
        providerEventId: id,
        title: `Meeting ${id}`,
        startsAt: start,
        endsAt: end,
        attendees: [{ person: { email: 'sam@client.com', displayName: 'Sam' } }],
      });
    const first = await event('a', '2026-12-22T18:00:00Z', '2026-12-22T19:00:00Z');
    await event('b', '2026-12-22T18:30:00Z', '2026-12-22T19:30:00Z');
    await event('c', '2026-12-23T18:00:00Z', '2026-12-23T19:00:00Z');
    const { content } = await write({
      items: [],
      resolved: [],
      meetings: [{ eventId: first, context: 'Agreed pilot terms.', risk: 'Price.' }],
    });
    expect(promptText()).toContain('Pilot terms');
    expect(content.meetings).toMatchObject([
      { title: 'Meeting a', day: 'today', flags: ['Overlaps Meeting b'], risk: 'Price.' },
      { title: 'Meeting b', day: 'today', flags: ['Overlaps Meeting a'], context: null },
      { title: 'Meeting c', day: 'tomorrow', flags: [] },
    ]);
  });

  it('surfaces a Slack mention until the owner answers in the thread', async () => {
    const slack = await fx.connect(fx.owner, 'slack', 'slack');
    await service
      .from('connected_accounts')
      .update({ external_account_id: 'U0ME' })
      .eq('id', slack)
      .throwOnError();
    const post = (id: string, text: string, from: string, hours: number, threadId?: string) =>
      upsertMessage(fx.workspaceId, slack, {
        providerMessageId: `C1:${id}`,
        threadId,
        bodyText: text,
        direction: 'inbound',
        sentAt: hoursAgo(hours),
        from: { externalPersonId: from },
      });
    await post('1.0', '<@U0ME> can you approve?', 'U0SAM', 5);
    await post('2.0', '<@U0ME> answered already', 'U0SAM', 5);
    await post('2.1', 'Yes', 'U0ME', 4, '2.0');
    await post('3.0', 'nothing for her', 'U0SAM', 5);
    await write();
    expect(JSON.parse(promptText()).candidates.map((c: { ref: string }) => c.ref)).toEqual([
      `slack:${slack}:C1:1.0`,
    ]);
  });

  it('reports Stripe trouble, with revenue on Thursdays computed by code', async () => {
    const stripe = await fx.connect(fx.owner, 'stripe', 'payments');
    const record = (entity: string, id: string, raw: object, extra = {}) => ({
      workspace_id: fx.workspaceId,
      connected_account_id: stripe,
      entity,
      provider_id: id,
      counterparty_id: 'cus_1',
      currency: 'usd',
      txn_date: '2026-12-21',
      raw,
      ...extra,
    });
    await service
      .from('accounting_records')
      .insert([
        record('StripeCustomer', 'cus_1', {}, { name: 'Acme', counterparty_id: null }),
        record('StripeCharge', 'ch_bad', { status: 'failed' }, { total: 497 }),
        record(
          'StripeCharge',
          'ch_ok',
          {
            status: 'succeeded',
            payment_method_details: { card: { exp_month: 12, exp_year: 2026 } },
          },
          { total: 497 },
        ),
        record('StripeSubscription', 'sub_1', { status: 'active' }, { total: 497 }),
        record(
          'StripeSubscription',
          'sub_2',
          { status: 'active', cancel_at_period_end: true },
          { total: 100 },
        ),
        record('StripeInvoice', 'in_paid', { status: 'paid' }, { due_date: '2026-12-01' }),
        record('StripeInvoice', 'in_late', { status: 'open' }, { due_date: '2026-12-01' }),
      ])
      .throwOnError();

    expect((await write()).content.stripePulse).toBeNull();
    const refs = JSON.parse(promptText()).candidates.map((c: { ref: string }) => c.ref);
    expect(refs.sort()).toEqual([
      'stripe:card:cus_1:2026-12',
      'stripe:ch_bad',
      'stripe:in_late',
      'stripe:sub_2',
    ]);

    const thursday = await write(listAll, 'morning', '2026-12-24');
    expect(thursday.content.mrr).toEqual({ USD: 597 });
    expect(thursday.content.stripePulse).toBe(
      'Stripe pulse: MRR $597.00, change this week unavailable; 2 active subscriptions; 1 failed payments.',
    );
  });

  it('marks the run failed when the report is unusable, and still bills it', async () => {
    const run = await claim();
    await runBrief(run, {
      provider: model({ items: [] }, 'max_tokens'),
      refresh: async () => [],
      now: NOW,
    });
    expect((await report(run)).status).toBe('failed');
    const { data } = await service
      .from('agent_logs')
      .select('status')
      .eq('workspace_id', fx.workspaceId)
      .throwOnError();
    expect(data).toEqual([{ status: 'error' }]);
  });

  it('stops before any model call once the spend cap is reached', async () => {
    const { data: plan } = await service
      .from('plans')
      .insert({ name: 'Brief cap plan', ai_spend_cap_usd: 0 })
      .select('id')
      .single()
      .throwOnError();
    await service
      .from('workspace_subscriptions')
      .upsert({ workspace_id: fx.workspaceId, plan_id: plan!.id, status: 'active' })
      .throwOnError();
    expect((await write()).status).toBe('spend_cap_reached');
    expect(prompts).toEqual([]);
  });

  it('still reports when an account fails to refresh, and says which', async () => {
    await mail(email, 'm1');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(getConnector('fireflies'), 'poll').mockResolvedValue();
    vi.spyOn(getConnector('google'), 'poll').mockRejectedValue(
      Object.assign(new Error('revoked'), { code: 'invalid_grant' }),
    );
    const run = await claim();
    await runBrief(run, { provider: model(listAll), refresh: refreshAccounts, now: NOW });
    const result = await report(run);
    expect(result.status).toBe('ok');
    expect(result.coverage).toEqual([
      expect.stringMatching(/^Google Gmail · .*: not read, needs reconnecting\.$/),
    ]);
  });

  it('does not wait forever for a slow account', async () => {
    vi.spyOn(getConnector('fireflies'), 'poll').mockResolvedValue();
    vi.spyOn(getConnector('google'), 'poll').mockReturnValue(new Promise(() => {}));
    expect(await refreshAccounts(await claim(), 20)).toEqual([
      expect.stringContaining('still syncing'),
    ]);
  });

  describe('the Sunday batch event', () => {
    const sundayItems: Answer = (data) => ({
      ...(listAll as (d: typeof data) => Record<string, unknown>)(data),
      items: data.candidates.map(({ ref }) => ({
        ref,
        tier: 'sunday',
        heading: 'AI Teammates',
        counterparty: 'IRS',
        status: 'Letter arrived',
        action: 'File the letter',
        ball: 'me',
      })),
    });
    let save: ReturnType<typeof vi.fn>;
    let scopes: string[];
    const turnOn = async () => {
      const calendar = await fx.connect(fx.owner, 'google', 'calendar');
      await service.from('connected_accounts').update({ scopes }).eq('id', calendar).throwOnError();
      await service
        .from('brief_settings')
        .update({ sunday_calendar_account_id: calendar })
        .eq('user_id', fx.owner.id)
        .throwOnError();
      return calendar;
    };
    beforeEach(() => {
      scopes = writeScopesFor('google');
      save = vi.fn(async () => {});
      vi.spyOn(getConnector('google'), 'saveSundayBatch').mockImplementation(save as never);
    });

    it('lists the open Sunday items on the coming Sunday', async () => {
      const calendar = await turnOn();
      await mail(email, 'm1');
      await write(sundayItems);
      expect(save).toHaveBeenCalledExactlyOnceWith(calendar, {
        sunday: '2026-12-27',
        timeZone: 'America/Los_Angeles',
        lines: ['AI Teammates: IRS. File the letter'],
      });
    });

    it('is off unless a calendar is picked, and rests on Sunday', async () => {
      await write();
      await turnOn();
      await write(listAll, 'morning', '2026-12-27');
      expect(save).not.toHaveBeenCalled();
    });

    it('never costs the owner the report when the calendar refuses', async () => {
      scopes = [];
      await turnOn();
      const denied = await write();
      expect(denied.status).toBe('ok');
      expect(denied.coverage.join()).toMatch(/Sunday batch event: not updated.*Connections page/);
      expect(save).not.toHaveBeenCalled();
    });
  });
});
