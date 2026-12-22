import { createServiceClient } from '@/src/db/service';
import { readApiKey } from '@/src/server/connectors/apiKeyConnection';
import { ghlGet } from '@/src/server/connectors/gohighlevel/client';

// GHL's opportunity search has no "changed since" filter, so every sync
// reads the location's whole pipeline: pipelines, then every opportunity.
// Upserts are idempotent and the crm_stage_changes trigger records each
// stage or status move, so the first import and the daily poll are the
// same run.
const PAGE_SIZE = 100;
// shortcut: stops at 20,000 opportunities a run; page on with startAfter
// across runs if a client's location is bigger than that.
const MAX_PAGES = 200;
const UPSERT_CHUNK = 500;

interface GhlStage {
  id: string;
  name: string;
  position: number;
}
interface GhlPipeline {
  id: string;
  name: string;
  stages?: GhlStage[];
}
interface GhlOpportunity {
  id: string;
  name?: string | null;
  monetaryValue?: number | null;
  pipelineId: string;
  pipelineStageId: string;
  status: 'open' | 'won' | 'lost' | 'abandoned';
  source?: string | null;
  lastStageChangeAt?: string | null;
  lastStatusChangeAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  contactId?: string | null;
  contact?: {
    id?: string;
    name?: string | null;
    email?: string | null;
    phone?: string | null;
    tags?: string[] | null;
  } | null;
}

export async function syncGhlAccount(connectedAccountId: string): Promise<void> {
  const supabase = createServiceClient();
  const { data: account } = await supabase
    .from('connected_accounts')
    .select('workspace_id, external_account_id, backfill_completed_at')
    .eq('id', connectedAccountId)
    .single()
    .throwOnError();
  const workspaceId = account!.workspace_id as string;
  const locationId = account!.external_account_id as string;
  const token = await readApiKey(connectedAccountId);
  // Rows this run doesn't touch are gone from GHL.
  const runAt = new Date().toISOString();

  const { pipelines } = await ghlGet<{ pipelines: GhlPipeline[] }>(
    token,
    '/opportunities/pipelines',
    { locationId },
  );
  if (pipelines.length) {
    await supabase
      .from('crm_pipelines')
      .upsert(
        pipelines.map((p) => ({
          workspace_id: workspaceId,
          connected_account_id: connectedAccountId,
          provider_id: p.id,
          name: p.name,
          stages: [...(p.stages ?? [])]
            .sort((a, b) => a.position - b.position)
            .map(({ id, name, position }) => ({ id, name, position })),
          raw: p,
          deleted_at: null,
          updated_at: runAt,
        })),
        { onConflict: 'connected_account_id,provider_id' },
      )
      .throwOnError();
  }

  let cursor: { startAfter: string; startAfterId: string } | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result: {
      opportunities: GhlOpportunity[];
      meta?: { startAfter?: number | string; startAfterId?: string };
    } = await ghlGet(token, '/opportunities/search', {
      locationId,
      status: 'all',
      limit: String(PAGE_SIZE),
      ...(cursor ?? {}),
    });
    for (let i = 0; i < result.opportunities.length; i += UPSERT_CHUNK) {
      await supabase
        .from('crm_opportunities')
        .upsert(
          result.opportunities
            .slice(i, i + UPSERT_CHUNK)
            .map((o) => toRow(o, workspaceId, connectedAccountId, runAt)),
          { onConflict: 'connected_account_id,provider_id' },
        )
        .throwOnError();
    }
    const { startAfter, startAfterId } = result.meta ?? {};
    if (result.opportunities.length < PAGE_SIZE || startAfter == null || !startAfterId) break;
    cursor = { startAfter: String(startAfter), startAfterId };
  }

  for (const table of ['crm_pipelines', 'crm_opportunities']) {
    await supabase
      .from(table)
      .update({ deleted_at: runAt })
      .eq('connected_account_id', connectedAccountId)
      .is('deleted_at', null)
      .lt('updated_at', runAt)
      .throwOnError();
  }

  await supabase
    .from('connected_accounts')
    .update({
      last_synced_at: runAt,
      ...(account!.backfill_completed_at ? {} : { backfill_completed_at: runAt }),
    })
    .eq('id', connectedAccountId)
    .throwOnError();
}

function toRow(o: GhlOpportunity, workspaceId: string, connectedAccountId: string, runAt: string) {
  return {
    workspace_id: workspaceId,
    connected_account_id: connectedAccountId,
    provider_id: o.id,
    pipeline_id: o.pipelineId,
    stage_id: o.pipelineStageId,
    status: o.status,
    name: o.name ?? null,
    monetary_value: o.monetaryValue ?? null,
    contact_provider_id: o.contact?.id ?? o.contactId ?? null,
    contact_name: o.contact?.name || o.name || null,
    contact_email: o.contact?.email ?? null,
    contact_phone: o.contact?.phone ?? null,
    contact_tags: o.contact?.tags ?? [],
    source: o.source ?? null,
    stage_changed_at: o.lastStageChangeAt ?? null,
    status_changed_at: o.lastStatusChangeAt ?? null,
    provider_created_at: o.createdAt ?? null,
    provider_updated_at: o.updatedAt ?? null,
    raw: o,
    deleted_at: null,
    updated_at: runAt,
  };
}
