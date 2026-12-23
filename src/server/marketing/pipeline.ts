import type { Deal } from '@/src/mock';
import type { SupabaseClient } from '@supabase/supabase-js';

// Go High Level pipelines, read with the user's own session so RLS
// (can_see_connected_account) decides what they see. GHL sends no currency,
// so values are plain numbers shown as dollars.
const DAY_MS = 24 * 60 * 60 * 1000;
export const STALLED_DAYS = 14;

export const pipelineMoney = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

export interface PipelineBoard {
  id: string;
  name: string;
  stages: { id: string; label: string }[];
  deals: Deal[];
}

interface PipelineRow {
  provider_id: string;
  connected_account_id: string;
  name: string;
  stages: { id: string; name: string }[];
}

interface OpportunityRow {
  id: string;
  connected_account_id: string;
  pipeline_id: string;
  stage_id: string;
  status: string;
  name: string | null;
  monetary_value: number | null;
  contact_name: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  contact_tags: string[];
  source: string | null;
  stage_changed_at: string | null;
  provider_created_at: string | null;
  updated_at: string;
}

export const daysSince = (iso: string | null, now = Date.now()) =>
  iso ? Math.max(0, Math.floor((now - Date.parse(iso)) / DAY_MS)) : 0;

export function toDeal(o: OpportunityRow, now = Date.now()): Deal {
  const days = daysSince(o.stage_changed_at ?? o.provider_created_at ?? o.updated_at, now);
  const stalled = o.status === 'open' && days >= STALLED_DAYS;
  return {
    id: o.id,
    company: o.contact_name ?? o.name ?? 'Unnamed contact',
    amount: Number(o.monetary_value ?? 0),
    stage: o.stage_id,
    daysInStage: days,
    href: `/ground/opportunity/${o.id}`,
    ...(stalled ? { flagged: true, flagReason: `Stalled ${days} days` } : {}),
  };
}

export async function getPipelineBoards(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<PipelineBoard[]> {
  const [{ data: pipelines }, { data: opportunities }] = await Promise.all([
    supabase
      .from('crm_pipelines')
      .select('provider_id, connected_account_id, name, stages')
      .eq('workspace_id', workspaceId)
      .order('name')
      .returns<PipelineRow[]>()
      .throwOnError(),
    // shortcut: the 2,000 most recently moved open deals; page if a board outgrows it.
    supabase
      .from('crm_opportunities')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('status', 'open')
      .order('stage_changed_at', { ascending: false, nullsFirst: false })
      .limit(2000)
      .returns<OpportunityRow[]>()
      .throwOnError(),
  ]);
  const now = Date.now();
  return (pipelines ?? []).map((p) => ({
    id: p.provider_id,
    name: p.name,
    stages: p.stages.map((s) => ({ id: s.id, label: s.name })),
    deals: (opportunities ?? [])
      .filter(
        (o) => o.pipeline_id === p.provider_id && o.connected_account_id === p.connected_account_id,
      )
      .map((o) => toDeal(o, now)),
  }));
}

export interface PipelineSummary {
  openCount: number;
  openValue: number;
  stalledCount: number;
  wonCount: number;
  wonValue: number;
}

// Per workspace, wins counted since the start of this month (UTC).
export async function getPipelineSummary(
  supabase: SupabaseClient,
  workspaceIds: string[],
  now = new Date(),
): Promise<Map<string, PipelineSummary>> {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const { data } = await supabase
    .rpc('pipeline_totals', {
      p_workspace_ids: workspaceIds,
      p_since: monthStart.toISOString(),
    })
    .throwOnError();
  const summaries = new Map<string, PipelineSummary>();
  for (const row of (data ?? []) as Record<string, number | string>[]) {
    const s = summaries.get(row.workspace_id as string) ?? {
      openCount: 0,
      openValue: 0,
      stalledCount: 0,
      wonCount: 0,
      wonValue: 0,
    };
    s.openCount += Number(row.open_count);
    s.openValue += Number(row.open_value);
    s.stalledCount += Number(row.stalled_count);
    s.wonCount += Number(row.won_count);
    s.wonValue += Number(row.won_value);
    summaries.set(row.workspace_id as string, s);
  }
  return summaries;
}

export interface OpportunityDetail {
  id: string;
  contactName: string;
  contactEmail: string | null;
  contactPhone: string | null;
  tags: string[];
  source: string | null;
  value: number;
  status: string;
  pipelineName: string;
  stageName: string;
  daysInStage: number;
  journey: { stageName: string; status: string; at: string }[];
}

// Missing and not-allowed both give null, so ids can't be probed.
export async function getOpportunity(
  supabase: SupabaseClient,
  id: string,
): Promise<OpportunityDetail | null> {
  const { data: o } = await supabase
    .from('crm_opportunities')
    .select('*')
    .eq('id', id)
    .maybeSingle<OpportunityRow>();
  if (!o) return null;
  const [{ data: pipeline }, { data: changes }] = await Promise.all([
    supabase
      .from('crm_pipelines')
      .select('name, stages')
      .eq('connected_account_id', o.connected_account_id)
      .eq('provider_id', o.pipeline_id)
      .maybeSingle<{ name: string; stages: { id: string; name: string }[] }>(),
    supabase
      .from('crm_stage_changes')
      .select('to_stage_id, to_status, changed_at')
      .eq('opportunity_id', id)
      .order('changed_at')
      .throwOnError(),
  ]);
  const stageName = (stageId: string) =>
    pipeline?.stages.find((s) => s.id === stageId)?.name ?? 'Unknown stage';
  return {
    id: o.id,
    contactName: o.contact_name ?? o.name ?? 'Unnamed contact',
    contactEmail: o.contact_email,
    contactPhone: o.contact_phone,
    tags: o.contact_tags,
    source: o.source,
    value: Number(o.monetary_value ?? 0),
    status: o.status,
    pipelineName: pipeline?.name ?? 'Pipeline',
    stageName: stageName(o.stage_id),
    daysInStage: toDeal(o).daysInStage,
    journey: (changes ?? []).map((c) => ({
      stageName: stageName(c.to_stage_id as string),
      status: c.to_status as string,
      at: c.changed_at as string,
    })),
  };
}
