import { createClientAsUser } from '@/src/db/asUser';
import { createServiceClient } from '@/src/db/service';
import { logAgentRequest } from '@/src/server/agent/logAgentRequest';
import { createAiProvider } from '@/src/server/agent/providers';
import type { AiProvider, ModelTier } from '@/src/server/agent/providers/types';
import { costUsd } from '@/src/server/agent/router/tiers';
import { recordAgentSpend, resolveSpendCappedTier } from '@/src/server/billing/spendCaps';
import { collect } from '@/src/server/briefs/collect';
import { promptData, SUBMIT_REPORT, systemPrompt } from '@/src/server/briefs/prompt';
import { refreshAccounts } from '@/src/server/briefs/refresh';
import type { BriefRun, BriefSettings, ReportContent } from '@/src/server/briefs/types';
import { validateReport, type ValidReport } from '@/src/server/briefs/validate';
import type { SupabaseClient } from '@supabase/supabase-js';

const MAX_REPORT_TOKENS = 16_000;

export async function claimDueBriefs(limit: number): Promise<BriefRun[]> {
  const { data } = await createServiceClient()
    .rpc('claim_due_briefs', { p_limit: limit })
    .throwOnError();
  return (data ?? []) as BriefRun[];
}

interface RunOptions {
  provider?: () => AiProvider;
  refresh?: typeof refreshAccounts;
  now?: Date;
}

// Writes one claimed report. A failure marks the row failed, and
// claim_due_briefs hands it out once more.
export async function runBrief(run: BriefRun, options: RunOptions = {}): Promise<void> {
  try {
    await writeReport(run, options);
  } catch (err) {
    console.error(`[briefs] ${run.kind} report ${run.id} failed`, err);
    await finish(createServiceClient(), run, { status: 'failed' });
  }
}

async function finish(supabase: SupabaseClient, run: BriefRun, values: Record<string, unknown>) {
  await supabase
    .from('brief_reports')
    .update({ ...values, finished_at: new Date().toISOString() })
    .eq('id', run.id)
    .throwOnError();
}

async function writeReport(
  run: BriefRun,
  { provider = createAiProvider, refresh = refreshAccounts, now = new Date() }: RunOptions,
) {
  const tier = await resolveSpendCappedTier(run.workspace_id, 'standard', now);
  if (tier === null) {
    await finish(createServiceClient(), run, { status: 'spend_cap_reached' });
    return;
  }
  const model = provider();

  // From here on everything is read and written as the owner, under RLS.
  const supabase = await createClientAsUser(run.user_id);
  try {
    await writeAsOwner(supabase, run, tier, model, refresh, now);
  } finally {
    await supabase.auth.signOut({ scope: 'local' });
  }
}

async function writeAsOwner(
  supabase: SupabaseClient,
  run: BriefRun,
  tier: ModelTier,
  model: AiProvider,
  refresh: typeof refreshAccounts,
  now: Date,
) {
  const { data } = await supabase
    .from('brief_settings')
    .select('instructions, morning_sources_off, midday_sources_off, eod_sources_off')
    .eq('workspace_id', run.workspace_id)
    .eq('user_id', run.user_id)
    .single()
    .throwOnError();
  const settings = data as BriefSettings;
  const sourcesOff = settings[`${run.kind}_sources_off`];
  const coverage = await refresh(run, sourcesOff);
  const collected = await collect(supabase, run, sourcesOff, now);

  const completion = await model.complete({
    tier,
    system: systemPrompt(run, settings),
    maxTokens: MAX_REPORT_TOKENS,
    tools: [SUBMIT_REPORT],
    toolChoice: { name: SUBMIT_REPORT.name },
    messages: [{ role: 'user', content: promptData(run, collected, now) }],
  });
  let report: ValidReport | null = null;
  let invalid: unknown;
  try {
    const call = completion.content.find((block) => block.type === 'tool_use');
    if (completion.stopReason === 'max_tokens') throw new Error('The report was cut off');
    report = validateReport(call?.input, collected);
  } catch (err) {
    invalid = err;
  }

  // The tokens are spent whether or not the report is usable.
  const cost = costUsd(completion.modelId, completion.usage);
  await logAgentRequest({
    workspaceId: run.workspace_id,
    userId: run.user_id,
    nature: { morning: 'morning_brief', midday: 'midday_digest', eod: 'eod_digest' }[run.kind],
    priority: 'background',
    modelTier: tier,
    modelId: completion.modelId,
    inputTokens: completion.usage.inputTokens,
    outputTokens: completion.usage.outputTokens,
    costUsd: cost,
    sourceIds: {
      messages: collected.candidates.flatMap((candidate) => candidate.messageId ?? []),
      events: collected.meetings.map((meeting) => meeting.eventId),
    },
    status: report ? 'ok' : 'error',
  });
  if (cost > 0) await recordAgentSpend(run.workspace_id, cost, now);
  if (!report) throw invalid;

  const ids = await saveItems(supabase, run, report);
  const content: ReportContent = {
    timeZone: collected.timeZone,
    items: report.items.flatMap((item) => {
      const id = ids.get(item.thread_key);
      return id ? [{ ...item, id }] : [];
    }),
    meetings: report.meetings,
    moreCallItems: report.moreCallItems,
    stripePulse: collected.stripePulse,
    pipelinePulse: collected.pipelinePulse,
    mrr: collected.mrr,
    ignored: report.ignored,
  };
  await finish(supabase, run, {
    status: 'ok',
    coverage: [...coverage, ...collected.notes],
    content,
  });
}

// Saves the open list and returns each saved item's id by thread_key.
async function saveItems(supabase: SupabaseClient, run: BriefRun, report: ValidReport) {
  const mine = { workspace_id: run.workspace_id, user_id: run.user_id };
  const now = new Date().toISOString();
  // The owner may have ignored something while the report was being written.
  const { data: ignored } = await supabase
    .from('brief_items')
    .select('thread_key')
    .match({ ...mine, status: 'ignored' })
    .throwOnError();
  const skip = new Set((ignored ?? []).map((row) => row.thread_key as string));
  const rows = report.items
    .filter((item) => !skip.has(item.thread_key))
    .map((item) => ({
      ...mine,
      thread_key: item.thread_key,
      tier: item.tier,
      heading: item.heading,
      counterparty: item.counterparty,
      status_line: item.status_line,
      ball: item.ball,
      action: item.action,
      due_on: item.due_on,
      status: 'open',
      resolved_at: null,
      updated_at: now,
    }));
  if (report.resolved.length) {
    await supabase
      .from('brief_items')
      .update({ status: 'done', resolved_at: now, updated_at: now })
      .match({ ...mine, status: 'open' })
      .in('thread_key', report.resolved)
      .throwOnError();
  }
  if (!rows.length) return new Map<string, string>();
  const { data } = await supabase
    .from('brief_items')
    .upsert(rows, { onConflict: 'workspace_id,user_id,thread_key' })
    .select('id, thread_key')
    .throwOnError();
  return new Map((data ?? []).map((row) => [row.thread_key as string, row.id as string]));
}
