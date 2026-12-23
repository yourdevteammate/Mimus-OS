import { Card } from '@/components/ui/card';
import type { GroundDetail } from '@/src/mock';
import { getOpportunity, pipelineMoney } from '@/src/server/marketing/pipeline';
import { getDepartments } from '@/src/server/workspaces/departments';
import { getCurrentWorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import { notFound, redirect } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { Breadcrumb } from '../../[dealId]/breadcrumb';
import { PeopleCard } from '../../[dealId]/people-card';
import { TimelineCard } from '../../[dealId]/timeline-card';

export default function GroundOpportunityPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<p className="text-ink-muted">Loading…</p>}>
      <GroundOpportunityContent paramsPromise={params} />
    </Suspense>
  );
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

async function GroundOpportunityContent({
  paramsPromise,
}: {
  paramsPromise: Promise<{ id: string }>;
}) {
  await connection();
  const { id } = await paramsPromise;
  const context = await getCurrentWorkspaceContext();
  if (!context) redirect(`/sign-in?next=/ground/opportunity/${id}`);

  // Missing and not-allowed look the same, so ids can't be probed.
  const o = await getOpportunity(context.supabase, id);
  if (!o) notFound();
  const department = (await getDepartments(context.supabase, context.workspaceId)).find(
    (d) => d.slug === 'marketing',
  );

  // The shape the Ground cards already take.
  const detail: GroundDetail = {
    dealId: o.id,
    department: 'marketing',
    title: o.contactName,
    amountLabel: pipelineMoney.format(o.value),
    stageLabel: `${o.pipelineName} · ${o.stageName}`,
    owner: '',
    timeline: [...o.journey].reverse().map((step, index, steps) => ({
      date: day(step.at),
      title:
        index === steps.length - 1 ? `Added at ${step.stageName}` : `Moved to ${step.stageName}`,
      detail: o.pipelineName,
      ...(step.status !== 'open' ? { badge: step.status } : {}),
    })),
    people: [
      {
        name: o.contactName,
        role: [o.contactEmail, o.contactPhone].filter(Boolean).join(' · ') || 'Contact',
      },
    ],
    files: [],
    insightLines: [],
  };
  const facts = [
    ['Status', o.status],
    ['Days in stage', String(o.daysInStage)],
    ['Source', o.source ?? '—'],
    ['Tags', o.tags.length ? o.tags.join(', ') : '—'],
  ];

  return (
    <div className="flex flex-col gap-6">
      <Breadcrumb detail={detail} departmentName={department?.name ?? 'Marketing'} />
      <div>
        <h1 className="text-2xl font-semibold text-ink">{detail.title}</h1>
        <p className="mt-1 text-sm text-ink-muted">
          {detail.amountLabel} · {detail.stageLabel} · From Go High Level
        </p>
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[2fr_1fr]">
        <TimelineCard timeline={detail.timeline} />
        <div className="flex flex-col gap-4">
          <Card className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold text-ink">Opportunity</h2>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              {facts.map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-ink-muted">{label}</dt>
                  <dd className="text-ink">{value}</dd>
                </div>
              ))}
            </dl>
          </Card>
          <PeopleCard people={detail.people} />
        </div>
      </div>
    </div>
  );
}
