import { boundedInt, optionalDate, optionalString } from '@/src/server/agent/tools/input';
import { ToolInputError, type AgentTool } from '@/src/server/agent/tools/types';
import { daysSince, STALLED_DAYS } from '@/src/server/marketing/pipeline';

const STATUSES = ['open', 'won', 'lost', 'abandoned', 'all'];
const DAY_MS = 24 * 60 * 60 * 1000;

export const searchPipeline: AgentTool = {
  name: 'searchPipeline',
  description:
    'Go High Level pipelines the asker can see: which pipeline stage a lead or client is at, how long they have been there, their value, and whether they were won or lost. Filter by contact name or email, status, stalled (open and unmoved for 14+ days) or moved since a date. Without filters, lists the most recently moved opportunities.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Contact name or email' },
      status: { type: 'string', enum: STATUSES },
      stalled: { type: 'boolean', description: 'Only open opportunities unmoved for 14+ days' },
      movedSince: { type: 'string', description: 'ISO 8601 date: only stage moves after this' },
      limit: { type: 'integer', minimum: 1, maximum: 50 },
    },
  },
  async run(ctx, input) {
    const status = optionalString(input, 'status') ?? 'all';
    if (!STATUSES.includes(status)) throw new ToolInputError(`status must be one of ${STATUSES}`);
    // Characters that would break out of a PostgREST or() filter.
    const query = optionalString(input, 'query', 100)
      ?.replace(/[,()%*\\]/g, ' ')
      .trim();
    const movedSince = optionalDate(input, 'movedSince');
    const now = (ctx.now ?? new Date()).getTime();

    let select = ctx.supabase
      .from('crm_opportunities')
      .select(
        'id, connected_account_id, pipeline_id, stage_id, status, name, monetary_value, contact_name, contact_email, contact_phone, contact_tags, source, stage_changed_at, provider_created_at, updated_at',
      )
      .eq('workspace_id', ctx.workspaceId);
    if (query) select = select.or(`contact_name.ilike.%${query}%,contact_email.ilike.%${query}%`);
    if (input.stalled === true) {
      select = select
        .eq('status', 'open')
        .lt('stage_changed_at', new Date(now - STALLED_DAYS * DAY_MS).toISOString());
    } else if (status !== 'all') {
      select = select.eq('status', status);
    }
    if (movedSince) select = select.gte('stage_changed_at', movedSince);

    const [{ data: rows }, { data: pipelines }] = await Promise.all([
      select
        .order('stage_changed_at', { ascending: false, nullsFirst: false })
        .limit(boundedInt(input, 'limit', 20, 1, 50))
        .throwOnError(),
      ctx.supabase
        .from('crm_pipelines')
        .select('connected_account_id, provider_id, name, stages')
        .eq('workspace_id', ctx.workspaceId)
        .throwOnError(),
    ]);
    const pipelineOf = (o: { connected_account_id: string; pipeline_id: string }) =>
      (pipelines ?? []).find(
        (p) => p.connected_account_id === o.connected_account_id && p.provider_id === o.pipeline_id,
      );

    const opportunities = (rows ?? []).map((o) => {
      const pipeline = pipelineOf(o);
      const stage =
        (pipeline?.stages as { id: string; name: string }[] | undefined)?.find(
          (s) => s.id === o.stage_id,
        )?.name ?? 'Unknown stage';
      const days = daysSince(o.stage_changed_at ?? o.provider_created_at ?? o.updated_at, now);
      return {
        id: o.id as string,
        contact: (o.contact_name ?? o.name ?? 'Unnamed contact') as string,
        email: o.contact_email,
        phone: o.contact_phone,
        tags: o.contact_tags,
        pipeline: (pipeline?.name ?? 'Pipeline') as string,
        stage,
        status: o.status,
        value: Number(o.monetary_value ?? 0),
        source: o.source,
        stageChangedAt: o.stage_changed_at as string | null,
        daysInStage: days,
        stalled: o.status === 'open' && days >= STALLED_DAYS,
      };
    });
    return {
      data: {
        opportunities,
        ...(opportunities.length
          ? {}
          : { note: 'No Go High Level opportunities the asker can see match this.' }),
      },
      sources: opportunities.map((o) => ({
        kind: 'crm' as const,
        id: o.id,
        title: `${o.contact} · ${o.stage}`,
        timestamp: o.stageChangedAt,
        provider: 'gohighlevel',
      })),
    };
  },
};
