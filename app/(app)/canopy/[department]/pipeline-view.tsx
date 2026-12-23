import { Card } from '@/components/ui/card';
import {
  pipelineMoney,
  type PipelineBoard,
  type PipelineSummary,
} from '@/src/server/marketing/pipeline';
import { KanbanBoard } from './kanban-board';

// Canopy from Go High Level: pipeline totals, then each pipeline as a board
// with one column per GHL stage. Read-only.
export function PipelineView({
  boards,
  summary,
  departmentName,
}: {
  boards: PipelineBoard[];
  summary: PipelineSummary | undefined;
  departmentName: string;
}) {
  const tiles = [
    ['Open pipeline', pipelineMoney.format(summary?.openValue ?? 0)],
    ['Open opportunities', String(summary?.openCount ?? 0)],
    ['Won this month', pipelineMoney.format(summary?.wonValue ?? 0)],
    ['Stalled 14+ days', String(summary?.stalledCount ?? 0)],
  ];

  return (
    <section aria-label="Go High Level pipelines" className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {tiles.map(([label, value]) => (
          <Card key={label} className="flex flex-col gap-2">
            <p className="text-sm text-ink-muted">{label}</p>
            <p className="text-2xl font-semibold text-ink">{value}</p>
          </Card>
        ))}
      </div>
      {boards.map((board) => (
        <div key={board.id} className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold text-ink">{board.name}</h2>
          <KanbanBoard deals={board.deals} departmentName={departmentName} stages={board.stages} />
        </div>
      ))}
    </section>
  );
}
