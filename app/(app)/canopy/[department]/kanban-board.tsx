import { Card } from '@/components/ui/card';
import type { Deal, DealStage } from '@/src/mock';
import { pipelineMoney } from '@/src/server/marketing/pipeline';
import { DealCard } from './deal-card';

const SAMPLE_STAGES: { id: DealStage; label: string }[] = [
  { id: 'discovery', label: 'Discovery' },
  { id: 'proposal', label: 'Proposal' },
  { id: 'negotiation', label: 'Negotiation' },
];

// Sample deals use the three sample stages; a GHL pipeline passes its own.
export function KanbanBoard({
  deals,
  departmentName,
  stages = SAMPLE_STAGES,
}: {
  deals: Deal[];
  departmentName: string;
  stages?: { id: string; label: string }[];
}) {
  if (deals.length === 0) {
    return (
      <Card>
        <p className="text-sm text-ink-muted">No pipeline data yet for {departmentName}.</p>
      </Card>
    );
  }

  return (
    <div className="grid auto-cols-[minmax(15rem,1fr)] grid-flow-col gap-4 overflow-x-auto pb-2">
      {stages.map((stage) => {
        const stageDeals = deals.filter((deal) => deal.stage === stage.id);
        const total = stageDeals.reduce((sum, deal) => sum + deal.amount, 0);

        return (
          <div key={stage.id} className="flex flex-col gap-3 rounded-card bg-paper p-3">
            <div className="flex items-baseline justify-between px-1">
              <h3 className="font-semibold text-ink">{stage.label}</h3>
              <span className="text-sm text-ink-muted">{pipelineMoney.format(total)}</span>
            </div>
            <div className="flex flex-col gap-3">
              {stageDeals.map((deal) => (
                <DealCard key={deal.id} deal={deal} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
