import {
  getPipelineBoards,
  getPipelineSummary,
  pipelineMoney,
} from '@/src/server/marketing/pipeline';
import type { WorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import { KpiTile } from './kpi-tile';
import { NeedsYouCard } from './needs-you-card';

// Go High Level pipeline tiles and the longest-stalled opportunities.
// Renders nothing until the user can see a GHL connection (RLS decides).
export async function PipelineRow({ context }: { context: WorkspaceContext }) {
  const [boards, summaries] = await Promise.all([
    getPipelineBoards(context.supabase, context.workspaceId),
    getPipelineSummary(context.supabase, [context.workspaceId]),
  ]);
  const summary = summaries.get(context.workspaceId);
  if (!boards.length || !summary) return null;

  const stalled = boards
    .flatMap((board) =>
      board.deals
        .filter((deal) => deal.flagged)
        .map((deal) => ({
          deal,
          stage: board.stages.find((s) => s.id === deal.stage)?.label ?? board.name,
        })),
    )
    .sort((a, b) => b.deal.daysInStage - a.deal.daysInStage)
    .slice(0, 5);

  return (
    <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <KpiTile
          tile={{
            id: 'ghl-open',
            label: 'Open pipeline',
            value: pipelineMoney.format(summary.openValue),
            variant: 'stat-icon',
            statIconLabel: `${summary.openCount} open, ${summary.stalledCount} stalled, from Go High Level`,
          }}
        />
        <KpiTile
          tile={{
            id: 'ghl-won',
            label: 'Won this month',
            value: pipelineMoney.format(summary.wonValue),
            variant: 'stat-icon',
            statIconLabel: `${summary.wonCount} won, from Go High Level`,
          }}
        />
      </div>
      {stalled.length > 0 && (
        <NeedsYouCard
          note="From Go High Level"
          items={stalled.map(({ deal, stage }) => ({
            category: 'Stalled',
            description: `${deal.company} has sat in ${stage} for ${deal.daysInStage} days`,
            amountLabel: pipelineMoney.format(deal.amount),
            href: deal.href,
          }))}
        />
      )}
    </>
  );
}
