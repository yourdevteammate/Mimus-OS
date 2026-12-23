import type { BriefRun, Candidate, Meeting, OpenItem } from '@/src/server/briefs/types';
import { getTodayEvents, localDay, type TodayEvent } from '@/src/server/calendar/getTodayEvents';
import { sourceKey } from '@/src/server/briefs/sources';
import { pipelineMoney, STALLED_DAYS } from '@/src/server/marketing/pipeline';
import type { WorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import type { SupabaseClient } from '@supabase/supabase-js';

// Gathers everything a report may talk about, with plain queries under the
// owner's own session and from their own accounts only. What isn't gathered
// here the model never sees, so ignored items and sources turned off are
// dropped in this file, not by asking the model to leave them out.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MAX_THREADS = 60;
const MAX_MESSAGES_PER_THREAD = 5;
const LATEST_LENGTH = 1500;
const EARLIER_LENGTH = 500;
const MAX_CALLS = 20;
const CALL_LENGTH = 4000;
const MAX_SLACK = 30;
const MAX_CONTEXT_PEOPLE = 15;
const CONTEXT_DAYS = 60;
// Sharing one of these domains doesn't make two people colleagues.
const PUBLIC_DOMAINS = new Set(
  'gmail.com googlemail.com outlook.com hotmail.com live.com yahoo.com icloud.com me.com'.split(
    ' ',
  ),
);

export interface Collected {
  timeZone: string;
  candidates: Candidate[];
  openItems: OpenItem[];
  meetings: Meeting[];
  // What the model reads about each meeting's external attendees.
  meetingContext: Record<string, unknown[]>;
  stripePulse: string | null;
  pipelinePulse: string | null;
  mrr: Record<string, number> | null;
  notes: string[];
}

interface MessageRow {
  id: string;
  connected_account_id: string;
  provider_message_id: string;
  thread_id: string | null;
  subject: string | null;
  snippet: string | null;
  body_text: string | null;
  direction: 'inbound' | 'outbound';
  sent_at: string;
  from_person: {
    email: string | null;
    display_name: string | null;
    external_person_id: string | null;
  } | null;
}

const MESSAGE_COLUMNS =
  'id, connected_account_id, provider_message_id, thread_id, subject, snippet, body_text, direction, sent_at, from_person:people!messages_from_person_id_fkey(email, display_name, external_person_id)';

interface Account {
  id: string;
  provider: string;
  account_type: string;
  external_account_id: string | null;
}

interface ItemState {
  status: 'open' | 'done' | 'ignored';
  resolved_at: string | null;
}

const emailRef = (row: MessageRow) =>
  `email:${row.connected_account_id}:${row.thread_id ?? row.provider_message_id}`;
const sender = (row: MessageRow) =>
  row.from_person?.display_name
    ? `${row.from_person.display_name} <${row.from_person.email ?? ''}>`
    : (row.from_person?.email ?? null);
const clip = (text: string | null, length: number) =>
  (text ?? '').replace(/\s+/g, ' ').trim().slice(0, length);

export async function collect(
  supabase: SupabaseClient,
  run: BriefRun,
  sourcesOff: string[],
  now: Date,
): Promise<Collected> {
  const context = {
    supabase,
    userId: run.user_id,
    workspaceId: run.workspace_id,
  } as WorkspaceContext;
  const [{ data: accountRows }, { data: itemRows }] = await Promise.all([
    supabase
      .from('connected_accounts')
      .select('id, provider, account_type, external_account_id')
      .eq('workspace_id', run.workspace_id)
      .eq('owner_user_id', run.user_id)
      .neq('status', 'disconnected')
      .throwOnError(),
    supabase
      .from('brief_items')
      .select('*')
      .eq('workspace_id', run.workspace_id)
      .eq('user_id', run.user_id)
      .throwOnError(),
  ]);
  const connected = (accountRows ?? []) as Account[];
  const accounts = connected.filter((account) => !sourcesOff.includes(sourceKey(account)));
  const readIds = accounts.map((account) => account.id);
  const today = await getTodayEvents(context, now, readIds);
  const { timeZone } = today;
  const { start, end } = localDay(now, timeZone);
  const items = (itemRows ?? []) as (OpenItem & ItemState)[];
  const states = new Map<string, ItemState>(items.map((item) => [item.thread_key, item]));
  const openItems = await withoutOffSources(
    supabase,
    items.filter((item) => item.status === 'open'),
    connected.filter((account) => !accounts.includes(account)),
  );
  const ofType = (type: string) => accounts.filter((account) => account.account_type === type);
  const notes: string[] = [];

  // Noon tomorrow, so a daylight-saving change can't land on the wrong day.
  const tomorrow = await getTodayEvents(context, new Date(end + 12 * HOUR_MS), readIds);
  const meetings = await toMeetings(supabase, today.events, tomorrow.events);

  const [emails, calls, slack, stripe, meetingContext, pipelinePulse] = await Promise.all([
    collectEmail(supabase, ofType('email'), states, openItems, {
      // Midday: only what came in today.
      since: new Date(
        { morning: now.getTime() - 2 * DAY_MS, midday: start, eod: now.getTime() - DAY_MS }[
          run.kind
        ],
      ),
      notes,
    }),
    collectCalls(supabase, ofType('meetings'), states, {
      since: new Date(run.kind === 'morning' ? start - DAY_MS : start),
    }),
    collectSlack(
      supabase,
      ofType('slack'),
      states,
      new Date(run.kind === 'midday' ? start : now.getTime() - DAY_MS),
    ),
    run.kind === 'morning'
      ? collectStripe(supabase, run, ofType('payments'), states, now)
      : { candidates: [], pulse: null, mrr: null },
    attendeeContext(supabase, accounts, [...today.events, ...tomorrow.events], now),
    collectPipeline(
      supabase,
      ofType('crm'),
      new Date(run.kind === 'morning' ? now.getTime() - DAY_MS : start),
      run.kind === 'morning',
      now,
    ),
  ]);

  const candidates = [...emails, ...calls, ...slack, ...stripe.candidates];
  // Open items whose source wasn't gathered above are still carried.
  const covered = new Set(candidates.map((candidate) => candidate.ref));
  for (const item of openItems) {
    if (covered.has(item.thread_key)) continue;
    candidates.push({ ref: item.thread_key, kind: 'carried', messageId: null, data: {} });
  }

  return {
    timeZone,
    candidates,
    openItems,
    meetings,
    meetingContext,
    stripePulse: stripe.pulse,
    pipelinePulse,
    mrr: stripe.mrr,
    notes,
  };
}

// An open item from a source this report doesn't read stays on the list for
// the other report; this one neither shows nor closes it.
async function withoutOffSources<T extends OpenItem>(
  supabase: SupabaseClient,
  items: T[],
  off: Account[],
): Promise<T[]> {
  if (!off.length) return items;
  const offIds = new Set(off.map((account) => account.id));
  const stripeOff = off.some((account) => account.provider === 'stripe');
  // A call's key names its message, not its account.
  const callId = (item: T) => item.thread_key.match(/^call:([^#]+)/)?.[1];
  const calls = items.flatMap((item) => callId(item) ?? []);
  const { data } = calls.length
    ? await supabase
        .from('messages')
        .select('id')
        .in('id', calls)
        .in('connected_account_id', [...offIds])
        .throwOnError()
    : { data: [] };
  const offCalls = new Set((data ?? []).map((row) => row.id as string));
  return items.filter((item) => {
    const [kind, accountId] = item.thread_key.split(':');
    if (kind === 'stripe') return !stripeOff;
    return !offIds.has(accountId) && !offCalls.has(callId(item) ?? '');
  });
}

// Ignored never comes back. Done comes back only when the other side has
// written since it was closed.
export function isClosed(state: ItemState | undefined, latestInbound: string | null): boolean {
  if (!state || state.status === 'open') return false;
  if (state.status === 'ignored' || !state.resolved_at || !latestInbound) return true;
  return Date.parse(latestInbound) <= Date.parse(state.resolved_at);
}

async function collectEmail(
  supabase: SupabaseClient,
  accounts: Account[],
  states: Map<string, ItemState>,
  openItems: OpenItem[],
  { since, notes }: { since: Date; notes: string[] },
): Promise<Candidate[]> {
  if (!accounts.length) return [];
  const { data: recent } = await supabase
    .from('messages')
    .select(MESSAGE_COLUMNS)
    .in(
      'connected_account_id',
      accounts.map((account) => account.id),
    )
    .gte('sent_at', since.toISOString())
    .order('sent_at', { ascending: false })
    .limit(500)
    .returns<MessageRow[]>()
    .throwOnError();

  // Threads already on the list first, then the newest.
  const wanted = new Map<string, { accountId: string; threadId: string }>();
  for (const { thread_key } of openItems) {
    const match = thread_key.match(/^email:([^:]+):(.+)$/);
    if (match) wanted.set(thread_key, { accountId: match[1], threadId: match[2] });
  }
  for (const row of recent ?? []) {
    wanted.set(emailRef(row), {
      accountId: row.connected_account_id,
      threadId: row.thread_id ?? row.provider_message_id,
    });
  }
  if (wanted.size > MAX_THREADS) {
    notes.push(`${wanted.size - MAX_THREADS} older email threads were not read this run.`);
  }

  const inbox = new Map(accounts.map((account) => [account.id, account.external_account_id]));
  const threads = await Promise.all(
    [...wanted].slice(0, MAX_THREADS).map(async ([ref, { accountId, threadId }]) => {
      const { data } = await supabase
        .from('messages')
        .select(MESSAGE_COLUMNS)
        .eq('connected_account_id', accountId)
        .or(`thread_id.eq."${threadId}",provider_message_id.eq."${threadId}"`)
        .order('sent_at', { ascending: false })
        .limit(MAX_MESSAGES_PER_THREAD)
        .returns<MessageRow[]>()
        .throwOnError();
      return { ref, accountId, rows: data ?? [] };
    }),
  );

  return threads.flatMap(({ ref, accountId, rows }): Candidate[] => {
    const [latest] = rows;
    if (!latest) return [];
    const inbound = rows.find((row) => row.direction === 'inbound');
    if (isClosed(states.get(ref), inbound?.sent_at ?? null)) return [];
    return [
      {
        ref,
        kind: 'email',
        messageId: latest.id,
        data: {
          inbox: inbox.get(accountId),
          subject: latest.subject,
          lastMessageFrom: latest.direction === 'outbound' ? 'owner' : 'other side',
          messages: rows.map((row, index) => ({
            from: row.direction === 'outbound' ? 'owner' : sender(row),
            sentAt: row.sent_at,
            text: clip(row.body_text ?? row.snippet, index ? EARLIER_LENGTH : LATEST_LENGTH),
          })),
        },
      },
    ];
  });
}

interface CallRow extends MessageRow {
  message_participants: {
    people: { email: string | null; display_name: string | null } | null;
  }[];
}

const callSummary = (row: MessageRow) =>
  (row.body_text ?? row.snippet ?? '').split(/(?:^|\n\n)Transcript\n/)[0];

async function collectCalls(
  supabase: SupabaseClient,
  accounts: Account[],
  states: Map<string, ItemState>,
  { since }: { since: Date },
): Promise<Candidate[]> {
  if (!accounts.length) return [];
  const { data } = await supabase
    .from('messages')
    .select(`${MESSAGE_COLUMNS}, message_participants(people(email, display_name))`)
    .in(
      'connected_account_id',
      accounts.map((account) => account.id),
    )
    .gte('sent_at', since.toISOString())
    .order('sent_at', { ascending: false })
    .limit(MAX_CALLS)
    .returns<CallRow[]>()
    .throwOnError();

  // A call's commitments are listed once; after that they're carried items.
  const listed = new Set([...states.keys()].map((key) => key.split('#')[0]));
  return (data ?? []).flatMap((row): Candidate[] => {
    const ref = `call:${row.id}`;
    const summary = callSummary(row);
    if (listed.has(ref) || !summary.trim()) return [];
    return [
      {
        ref,
        kind: 'call',
        messageId: row.id,
        data: {
          title: row.subject,
          heldAt: row.sent_at,
          attendees: row.message_participants.map(
            ({ people }) => people?.display_name ?? people?.email,
          ),
          summary: summary.slice(0, CALL_LENGTH),
        },
      },
    ];
  });
}

// Channel messages that name the owner and that they haven't answered in the
// thread since. DMs are never synced, so they can't appear here.
async function collectSlack(
  supabase: SupabaseClient,
  accounts: Account[],
  states: Map<string, ItemState>,
  since: Date,
): Promise<Candidate[]> {
  const perAccount = await Promise.all(
    accounts.map(async (account): Promise<Candidate[]> => {
      const me = account.external_account_id;
      if (!me || !/^\w+$/.test(me)) return [];
      const [{ data: mentions }, { data: mine }] = await Promise.all([
        supabase
          .from('messages')
          .select(MESSAGE_COLUMNS)
          .eq('connected_account_id', account.id)
          .ilike('body_text', `%<@${me.replaceAll('_', '\\_')}%`)
          .gte('sent_at', since.toISOString())
          .order('sent_at', { ascending: false })
          .limit(MAX_SLACK)
          .returns<MessageRow[]>()
          .throwOnError(),
        supabase
          .from('messages')
          .select(
            'thread_id, sent_at, from_person:people!messages_from_person_id_fkey!inner(external_person_id)',
          )
          .eq('connected_account_id', account.id)
          .eq('from_person.external_person_id', me)
          .not('thread_id', 'is', null)
          .gte('sent_at', since.toISOString())
          .returns<{ thread_id: string; sent_at: string }[]>()
          .throwOnError(),
      ]);
      const seen = new Set<string>();
      return (mentions ?? []).flatMap((row): Candidate[] => {
        if (row.from_person?.external_person_id === me) return [];
        const [channel, ts] = row.provider_message_id.split(':');
        const thread = row.thread_id ?? ts;
        const ref = `slack:${account.id}:${channel}:${thread}`;
        const answered = (mine ?? []).some(
          (reply) =>
            reply.thread_id === thread && Date.parse(reply.sent_at) > Date.parse(row.sent_at),
        );
        if (answered || seen.has(ref) || isClosed(states.get(ref), row.sent_at)) return [];
        seen.add(ref);
        return [
          {
            ref,
            kind: 'slack',
            messageId: row.id,
            data: { from: sender(row), sentAt: row.sent_at, text: clip(row.body_text, 1000) },
          },
        ];
      });
    }),
  );
  return perAccount.flat();
}

interface StripeRow {
  entity: string;
  provider_id: string;
  name: string | null;
  counterparty_id: string | null;
  txn_date: string | null;
  due_date: string | null;
  total: number | null;
  balance: number | null;
  currency: string | null;
  status: string | null;
  cancels: string | null;
  canceled_at: string | null;
  exp_month: string | null;
  exp_year: string | null;
}

async function collectStripe(
  supabase: SupabaseClient,
  run: BriefRun,
  accounts: Account[],
  states: Map<string, ItemState>,
  now: Date,
): Promise<{ candidates: Candidate[]; pulse: string | null; mrr: Record<string, number> | null }> {
  if (!accounts.length) return { candidates: [], pulse: null, mrr: null };
  // The weekly pulse covers the week; other days cover the last day.
  const thursday = new Date(`${run.day}T00:00:00Z`).getUTCDay() === 4;
  const isoDay = (daysAgo: number) =>
    new Date(now.getTime() - daysAgo * DAY_MS).toISOString().slice(0, 10);
  const since = isoDay(thursday ? 7 : 1);
  const rows = async (entity: string, statuses?: string[], from?: string) => {
    let query = supabase
      .from('accounting_records')
      .select(
        'entity, provider_id, name, counterparty_id, txn_date, due_date, total, balance, currency, status:raw->>status, cancels:raw->>cancel_at_period_end, canceled_at:raw->>canceled_at, exp_month:raw->payment_method_details->card->>exp_month, exp_year:raw->payment_method_details->card->>exp_year',
      )
      .in(
        'connected_account_id',
        accounts.map((account) => account.id),
      )
      .eq('entity', entity);
    if (statuses) query = query.in('raw->>status', statuses);
    if (from) query = query.gte('txn_date', from);
    // shortcut: the newest 1,000 of each; page through if a merchant outgrows it.
    const { data } = await query
      .order('txn_date', { ascending: false })
      .limit(1000)
      .returns<StripeRow[]>()
      .throwOnError();
    return data ?? [];
  };

  const [failed, invoices, subscriptions, charges, customers] = await Promise.all([
    rows('StripeCharge', ['failed'], since),
    rows('StripeInvoice', ['open', 'uncollectible']),
    rows('StripeSubscription'),
    rows('StripeCharge', ['succeeded'], isoDay(35)),
    rows('StripeCustomer'),
  ]);

  const names = new Map(customers.map((row) => [row.provider_id, row.name]));
  const found: { row: StripeRow; reason: string; extra?: Record<string, unknown> }[] = [];
  for (const row of failed) found.push({ row, reason: 'charge failed' });
  for (const row of invoices) {
    const pastDue = row.due_date !== null && row.due_date < run.day;
    if (row.status === 'uncollectible' || pastDue) found.push({ row, reason: 'invoice unpaid' });
  }
  const sinceMs = Date.parse(since);
  for (const row of subscriptions) {
    if (row.status === 'past_due' || row.status === 'unpaid')
      found.push({ row, reason: `subscription ${row.status}` });
    else if (row.status === 'canceled' && Number(row.canceled_at) * 1000 >= sinceMs)
      found.push({ row, reason: 'subscription canceled' });
    else if (row.status !== 'canceled' && row.cancels === 'true')
      found.push({ row, reason: 'subscription set to cancel at period end' });
  }
  const active = new Set(
    subscriptions.filter((row) => row.status === 'active').map((row) => row.counterparty_id),
  );
  const checked = new Set<string>();
  for (const row of charges) {
    const customer = row.counterparty_id;
    // Newest first, so this is the card currently being charged.
    if (!customer || !active.has(customer) || checked.has(customer) || !row.exp_year) continue;
    checked.add(customer);
    // A card works through the last day of its expiry month.
    const expires = Date.UTC(Number(row.exp_year), Number(row.exp_month), 1);
    if (expires - now.getTime() < 30 * DAY_MS)
      found.push({
        row: { ...row, provider_id: `card:${customer}:${row.exp_year}-${row.exp_month}` },
        reason: 'card expiring',
        extra: { cardExpires: `${row.exp_year}-${String(row.exp_month).padStart(2, '0')}` },
      });
  }

  const candidates = found.flatMap(({ row, reason, extra }): Candidate[] => {
    const ref = `stripe:${row.provider_id}`;
    if (isClosed(states.get(ref), null)) return [];
    return [
      {
        ref,
        kind: 'stripe',
        messageId: null,
        data: {
          id: row.provider_id,
          reason,
          customer: names.get(row.counterparty_id ?? '') ?? row.name ?? row.counterparty_id,
          amount: row.balance ?? row.total,
          currency: row.currency,
          date: row.txn_date,
          due: row.due_date,
          ...extra,
        },
      },
    ];
  });
  if (!thursday) return { candidates, pulse: null, mrr: null };

  // Computed here, never by the model, so the figures are always real.
  const mrr: Record<string, number> = {};
  for (const row of subscriptions) {
    if (row.status !== 'active' && row.status !== 'past_due') continue;
    const currency = (row.currency ?? 'usd').toUpperCase();
    mrr[currency] = (mrr[currency] ?? 0) + Number(row.total ?? 0);
  }
  const { data: previous } = await supabase
    .from('brief_reports')
    .select('mrr:content->mrr')
    .eq('workspace_id', run.workspace_id)
    .eq('user_id', run.user_id)
    .eq('kind', 'morning')
    .eq('day', new Date(Date.parse(run.day) - 7 * DAY_MS).toISOString().slice(0, 10))
    .maybeSingle<{ mrr: Record<string, number> | null }>()
    .throwOnError();
  const money = (amount: number, currency: string) =>
    new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount);
  const totals = Object.entries(mrr).map(([currency, amount]) => {
    const before = previous?.mrr?.[currency];
    const change =
      before === undefined
        ? 'unavailable'
        : money(Math.round((amount - before) * 100) / 100, currency);
    return `MRR ${money(amount, currency)}, change this week ${change}`;
  });
  const activeCount = subscriptions.filter((row) => row.status === 'active').length;
  const pulse = `Stripe pulse: ${[
    ...(totals.length ? totals : ['MRR unavailable']),
    `${activeCount} active subscriptions`,
    failed.length ? `${failed.length} failed payments` : 'no failed payments',
  ].join('; ')}.`;
  return { candidates, pulse, mrr };
}

// One line on the owner's Go High Level pipelines: new leads, stage moves
// and wins/losses since `since`, written by code (the model never sees it),
// plus, for the morning brief, opportunities stalled for 14+ days.
async function collectPipeline(
  supabase: SupabaseClient,
  accounts: Account[],
  since: Date,
  withStalled: boolean,
  now: Date,
): Promise<string | null> {
  if (!accounts.length) return null;
  const ids = accounts.map((account) => account.id);
  const [{ data: pipelines }, { data: changes }, { data: stalled }] = await Promise.all([
    supabase
      .from('crm_pipelines')
      .select('stages')
      .in('connected_account_id', ids)
      .returns<{ stages: { id: string; name: string }[] }[]>()
      .throwOnError(),
    supabase
      .from('crm_stage_changes')
      .select(
        'from_stage_id, to_stage_id, from_status, to_status, opportunity:crm_opportunities(contact_name, name, monetary_value)',
      )
      .in('connected_account_id', ids)
      .gte('changed_at', since.toISOString())
      .order('changed_at')
      .throwOnError(),
    withStalled
      ? supabase
          .from('crm_opportunities')
          .select('contact_name, name, stage_id, stage_changed_at')
          .in('connected_account_id', ids)
          .eq('status', 'open')
          .lt('stage_changed_at', new Date(now.getTime() - STALLED_DAYS * DAY_MS).toISOString())
          .order('stage_changed_at')
          .limit(5)
          .throwOnError()
      : { data: [] },
  ]);
  const stageNames = new Map(
    (pipelines ?? []).flatMap((p) => p.stages.map((stage) => [stage.id, stage.name] as const)),
  );
  const stageName = (id: string) => stageNames.get(id) ?? 'another stage';
  type Opp = { contact_name: string | null; name: string | null; monetary_value?: number | null };
  const who = (o: Opp | null) => o?.contact_name ?? o?.name ?? 'Unnamed contact';

  const created: string[] = [];
  const moved: string[] = [];
  const won: string[] = [];
  const lost: string[] = [];
  for (const change of changes ?? []) {
    const o = change.opportunity as unknown as Opp | null;
    if (change.from_stage_id === null) created.push(who(o));
    else if (change.to_status === 'won' && change.from_status !== 'won')
      won.push(`${who(o)}, ${pipelineMoney.format(Number(o?.monetary_value ?? 0))}`);
    else if (change.to_status === 'lost' && change.from_status !== 'lost') lost.push(who(o));
    else if (change.to_stage_id !== change.from_stage_id)
      moved.push(`${who(o)} → ${stageName(change.to_stage_id as string)}`);
  }
  const list = (names: string[]) =>
    names.slice(0, 5).join(', ') + (names.length > 5 ? `, +${names.length - 5} more` : '');
  const part = (items: string[], one: string, many: string) =>
    items.length ? `${items.length} ${items.length === 1 ? one : many} (${list(items)})` : null;
  const parts = [
    part(created, 'new lead', 'new leads'),
    part(moved, 'moved', 'moved'),
    part(won, 'won', 'won'),
    part(lost, 'lost', 'lost'),
  ].filter(Boolean);
  const stuck = (stalled ?? []).map(
    (o) =>
      `${who(o as Opp)} (${Math.floor((now.getTime() - Date.parse(o.stage_changed_at as string)) / DAY_MS)} days in ${stageName(o.stage_id as string)})`,
  );
  if (!parts.length && !stuck.length) return null;
  return [
    parts.length ? `Go High Level: ${parts.join('; ')}.` : 'Go High Level: no pipeline moves.',
    stuck.length ? `Stalled ${STALLED_DAYS}+ days: ${stuck.join(', ')}.` : null,
  ]
    .filter(Boolean)
    .join(' ');
}

async function toMeetings(
  supabase: SupabaseClient,
  today: TodayEvent[],
  tomorrow: TodayEvent[],
): Promise<Meeting[]> {
  const all = [
    ...today.map((event) => ({ event, day: 'today' as const })),
    ...tomorrow
      .filter((event) => !today.some((other) => other.id === event.id))
      .map((event) => ({ event, day: 'tomorrow' as const })),
  ];
  if (!all.length) return [];
  const { data } = await supabase
    .from('events')
    .select('id, attendees:raw->attendees')
    .in(
      'id',
      all.map(({ event }) => event.id),
    )
    .returns<{ id: string; attendees: unknown }[]>()
    .throwOnError();
  // Google marks the calendar's owner among the attendees with `self`.
  const unanswered = new Set(
    (data ?? [])
      .filter(
        ({ attendees }) =>
          Array.isArray(attendees) &&
          attendees.some((a) => a?.self === true && a?.responseStatus === 'needsAction'),
      )
      .map(({ id }) => id),
  );
  return all.map(({ event, day }) => {
    const overlap = all.find(
      ({ event: other }) =>
        other.id !== event.id &&
        !other.allDay &&
        !event.allDay &&
        Date.parse(other.startsAt) < Date.parse(event.endsAt) &&
        Date.parse(other.endsAt) > Date.parse(event.startsAt),
    );
    return {
      eventId: event.id,
      title: event.title,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      allDay: event.allDay,
      day,
      attendees: event.attendees.flatMap((a) => a.name ?? a.email ?? []),
      flags: [
        ...(overlap ? [`Overlaps ${overlap.event.title}`] : []),
        ...(unanswered.has(event.id) ? ['Invite not answered'] : []),
      ],
      context: null,
      sellOn: null,
      risk: null,
    };
  });
}

// The latest mail and call with each external attendee, per meeting.
async function attendeeContext(
  supabase: SupabaseClient,
  accounts: Account[],
  events: TodayEvent[],
  now: Date,
): Promise<Record<string, unknown[]>> {
  const own = new Set(
    accounts.flatMap((account) => account.external_account_id?.toLowerCase() ?? []),
  );
  const ownDomains = new Set(
    [...own].flatMap((email) => {
      const domain = email.split('@')[1];
      return domain && !PUBLIC_DOMAINS.has(domain) ? domain : [];
    }),
  );
  const external = (email: string | null): email is string =>
    !!email &&
    !own.has(email.toLowerCase()) &&
    !ownDomains.has(email.toLowerCase().split('@')[1] ?? '');
  const emails = [
    ...new Set(events.flatMap((e) => e.attendees.map((a) => a.email).filter(external))),
  ].slice(0, MAX_CONTEXT_PEOPLE);
  const since = new Date(now.getTime() - CONTEXT_DAYS * DAY_MS).toISOString();
  const accountIds = accounts
    .filter((account) => ['email', 'meetings'].includes(account.account_type))
    .map((account) => account.id);
  if (!emails.length || !accountIds.length) return {};

  const history = new Map(
    await Promise.all(
      emails.map(async (email): Promise<[string, unknown[]]> => {
        const { data: people } = await supabase
          .from('people')
          .select('id')
          .in('connected_account_id', accountIds)
          .ilike('email', email.replace(/[\\%_*]/g, '\\$&'))
          .throwOnError();
        const ids = (people ?? []).map((person) => person.id as string);
        if (!ids.length) return [email, []];
        const { data: joined } = await supabase
          .from('message_participants')
          .select('message_id, messages!inner(sent_at)')
          .in('person_id', ids)
          .gte('messages.sent_at', since)
          .limit(200)
          .throwOnError();
        const messageIds = (joined ?? []).map((row) => row.message_id as string);
        const { data } = await supabase
          .from('messages')
          .select(
            `${MESSAGE_COLUMNS}, connected_accounts!inner(account_type), message_participants(people(email, display_name))`,
          )
          .in('connected_account_id', accountIds)
          .or(
            [
              `from_person_id.in.(${ids.join(',')})`,
              ...(messageIds.length ? [`id.in.(${messageIds.join(',')})`] : []),
            ].join(','),
          )
          .gte('sent_at', since)
          .order('sent_at', { ascending: false })
          .limit(3)
          .returns<(CallRow & { connected_accounts: { account_type: string } })[]>()
          .throwOnError();
        const rows = data ?? [];
        return [
          email,
          rows.map((row) => ({
            with: email,
            source: row.connected_accounts.account_type === 'meetings' ? 'call' : 'email',
            date: row.sent_at,
            subject: row.subject,
            text: clip(
              row.connected_accounts.account_type === 'meetings'
                ? callSummary(row)
                : (row.body_text ?? row.snippet),
              800,
            ),
          })),
        ];
      }),
    ),
  );
  return Object.fromEntries(
    events
      .filter((event) => event.attendees.some((a) => external(a.email)))
      .map((event) => [
        event.id,
        event.attendees.flatMap((a) => (a.email ? (history.get(a.email) ?? []) : [])),
      ]),
  );
}
