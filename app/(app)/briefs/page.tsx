import { getReport, listReports } from '@/src/server/briefs/reports';
import type { BriefKind } from '@/src/server/briefs/types';
import { getCurrentWorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { Card } from '@/components/ui/card';
import { EmptyStateCard } from '../empty-state-card';
import { ReportView } from './report-view';

type SearchParams = Promise<{ kind?: string | string[]; day?: string | string[] }>;

const KINDS: { kind: BriefKind; label: string }[] = [
  { kind: 'morning', label: 'Morning brief' },
  { kind: 'midday', label: 'Midday digest' },
  { kind: 'eod', label: 'EOD digest' },
];

const dayLabel = (day: string) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(new Date(`${day}T00:00:00Z`));

export default function BriefsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<p className="text-ink-muted">Loading…</p>}>
      <BriefsContent searchParamsPromise={searchParams} />
    </Suspense>
  );
}

async function BriefsContent({ searchParamsPromise }: { searchParamsPromise: SearchParams }) {
  await connection();
  const params = await searchParamsPromise;
  const context = await getCurrentWorkspaceContext();
  if (!context) redirect('/sign-in?next=/briefs');
  if (context.role !== 'owner') {
    return (
      <Card>
        <h1 className="mb-2 text-2xl font-semibold text-ink">Briefs</h1>
        <p className="text-sm text-ink-muted">Only workspace owners get briefs.</p>
      </Card>
    );
  }

  // Without a choice, open whichever report is newest.
  const asked = KINDS.find(({ kind }) => kind === params.kind)?.kind;
  const kind = asked ?? (await listReports(context))[0]?.kind ?? 'morning';
  const reports = await listReports(context, kind);
  const chosen = reports.find((report) => report.day === params.day) ?? reports[0];
  const selected = chosen ? await getReport(context, chosen.id) : null;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-ink">
            {KINDS.find((k) => k.kind === kind)!.label}
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            {selected ? `${dayLabel(selected.report.day)} · ` : ''}Only you can see this.
          </p>
        </div>
        <Link
          href="/settings/briefs"
          className="text-sm font-medium text-accent-strong hover:text-accent"
        >
          Brief settings
        </Link>
      </div>
      <nav aria-label="Reports" className="flex gap-2">
        {KINDS.map((option) => (
          <Link
            key={option.kind}
            href={`/briefs?kind=${option.kind}`}
            aria-current={option.kind === kind ? 'page' : undefined}
            className={`rounded-pill px-3 py-1 text-sm font-medium ${
              option.kind === kind
                ? 'bg-ink text-ink-foreground'
                : 'text-ink-muted hover:bg-paper-raised'
            }`}
          >
            {option.label}
          </Link>
        ))}
      </nav>
      {selected ? (
        <ReportView report={selected.report} statuses={selected.statuses} />
      ) : (
        <EmptyStateCard
          title="No reports yet"
          body="Choose when Mimus writes your Morning brief, Midday digest and EOD digest. Each one sorts your email, calls, Slack mentions and Stripe by what needs you."
          action={{ href: '/settings/briefs', label: 'Set up briefs' }}
        />
      )}
      {reports.length > 1 && (
        <nav aria-label="Past days" className="flex flex-wrap gap-3 text-sm">
          {reports.map((report) => (
            <Link
              key={report.id}
              href={`/briefs?kind=${kind}&day=${report.day}`}
              aria-current={report.id === chosen!.id ? 'page' : undefined}
              className={
                report.id === chosen!.id ? 'font-medium text-ink' : 'text-ink-muted hover:text-ink'
              }
            >
              {dayLabel(report.day)}
            </Link>
          ))}
        </nav>
      )}
    </div>
  );
}
