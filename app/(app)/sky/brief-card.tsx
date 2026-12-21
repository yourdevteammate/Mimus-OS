import { latestFreshReport } from '@/src/server/briefs/reports';
import { BRIEF_NAMES } from '@/src/server/briefs/types';
import type { WorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import Link from 'next/link';
import { Card } from '@/components/ui/card';

// Points an owner at a report written in the last few hours.
export async function BriefCard({ context }: { context: WorkspaceContext }) {
  if (context.role !== 'owner') return null;
  const latest = await latestFreshReport(context);
  if (!latest) return null;
  const name = BRIEF_NAMES[latest.kind];
  return (
    <Card className="flex flex-wrap items-center justify-between gap-3">
      <p className="font-medium text-ink">Your {name} is ready.</p>
      <Link
        href={`/briefs?kind=${latest.kind}`}
        className="text-sm font-medium text-accent-strong hover:text-accent"
      >
        Open {name}
      </Link>
    </Card>
  );
}
