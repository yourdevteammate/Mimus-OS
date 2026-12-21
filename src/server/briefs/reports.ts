import type { BriefKind, ReportContent } from '@/src/server/briefs/types';
import type { SupabaseClient } from '@supabase/supabase-js';

export const ITEM_STATUSES = ['open', 'done', 'ignored'] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export interface StoredReport {
  id: string;
  kind: BriefKind;
  day: string;
  started_at: string;
  status: 'running' | 'ok' | 'failed' | 'spend_cap_reached';
  coverage: string[];
  content: ReportContent | null;
}

const DAYS_LISTED = 14;

type Scope = { supabase: SupabaseClient; workspaceId: string; userId: string };

// Newest first, without their contents.
export async function listReports({ supabase, workspaceId, userId }: Scope, kind?: BriefKind) {
  let query = supabase
    .from('brief_reports')
    .select('id, kind, day, status, started_at')
    .eq('workspace_id', workspaceId)
    .eq('user_id', userId);
  if (kind) query = query.eq('kind', kind);
  const { data } = await query
    .order('started_at', { ascending: false })
    .limit(DAYS_LISTED)
    .throwOnError();
  return (data ?? []) as Pick<StoredReport, 'id' | 'kind' | 'day' | 'status' | 'started_at'>[];
}

// Newer than this counts as today's, whatever the owner's time zone.
const FRESH_MS = 18 * 60 * 60 * 1000;

// The newest report, if it was written in the last few hours.
export async function latestFreshReport(scope: Scope) {
  const [latest] = await listReports(scope);
  const fresh = latest?.status === 'ok' && Date.now() - Date.parse(latest.started_at) < FRESH_MS;
  return fresh ? latest : null;
}

// A report and what the owner has since done with its items.
export async function getReport(
  { supabase, workspaceId, userId }: Scope,
  id: string,
): Promise<{ report: StoredReport; statuses: Record<string, ItemStatus> }> {
  const { data } = await supabase
    .from('brief_reports')
    .select('id, kind, day, status, started_at, coverage, content')
    .eq('workspace_id', workspaceId)
    .eq('user_id', userId)
    .eq('id', id)
    .single()
    .throwOnError();
  const report = data as StoredReport;
  const ids = report.content?.items.map((item) => item.id) ?? [];
  if (!ids.length) return { report, statuses: {} };
  const { data: items } = await supabase
    .from('brief_items')
    .select('id, status')
    .in('id', ids)
    .throwOnError();
  return { report, statuses: Object.fromEntries((items ?? []).map((i) => [i.id, i.status])) };
}

// RLS limits this to the owner's own items; a write that matches none is an error.
export async function setItemStatus(
  { supabase, workspaceId, userId }: Scope,
  id: string,
  status: ItemStatus,
): Promise<void> {
  const now = new Date().toISOString();
  await supabase
    .from('brief_items')
    .update({ status, resolved_at: status === 'open' ? null : now, updated_at: now })
    .eq('workspace_id', workspaceId)
    .eq('user_id', userId)
    .eq('id', id)
    .select('id')
    .single()
    .throwOnError();
}
