import { getReceivables } from '@/src/server/finance/receivables';
import { getDepartments } from '@/src/server/workspaces/departments';
import { getStripeSummary } from '@/src/server/finance/stripe';
import { getPipelineBoards, getPipelineSummary } from '@/src/server/marketing/pipeline';
import { showsDemoData } from '@/src/server/workspaces/demoData';
import { getCurrentWorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import { DEPARTMENTS, getDealsForDepartment, type DepartmentSlug } from '@/src/mock';
import { notFound, redirect } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { EmptyStateCard } from '../../empty-state-card';
import { DepartmentPills } from './department-pills';
import { FinanceView } from './finance-view';
import { InsightRail } from './insight-rail';
import { KanbanBoard } from './kanban-board';
import { MetricTiles } from './metric-tiles';
import { PipelineView } from './pipeline-view';
import { StripeView } from './stripe-view';

export default function CanopyDepartmentPage({
  params,
}: {
  params: Promise<{ department: string }>;
}) {
  return (
    <Suspense fallback={<p className="text-ink-muted">Loading…</p>}>
      <CanopyDepartmentContent paramsPromise={params} />
    </Suspense>
  );
}

async function CanopyDepartmentContent({
  paramsPromise,
}: {
  paramsPromise: Promise<{ department: string }>;
}) {
  await connection();
  const { department: slug } = await paramsPromise;

  const context = await getCurrentWorkspaceContext();
  if (!context) {
    redirect(`/sign-in?next=/canopy/${encodeURIComponent(slug)}`);
  }

  const departments = await getDepartments(context.supabase, context.workspaceId);
  const department = departments.find((d) => d.slug === slug);
  // Unknown, or not one this workspace uses: open the first one it does.
  if (!department) {
    if (!departments.length) notFound();
    redirect(`/canopy/${departments[0].slug}`);
  }

  // No connector or sample data fills a department the owner added.
  if (!DEPARTMENTS.some((d) => d.slug === department.slug)) {
    return (
      <div className="flex flex-col gap-8">
        <DepartmentPills departments={departments} activeSlug={department.slug} />
        <EmptyStateCard
          title={`Nothing feeds ${department.name} yet`}
          body="Mimus has no data source for departments you add yourself yet."
          action={null}
        />
      </div>
    );
  }

  // Real books beat sample data once the user can see a QuickBooks or Stripe connection.
  const [receivables, stripe] =
    department.slug === 'finance'
      ? await Promise.all([
          getReceivables(context.supabase, context.workspaceId),
          getStripeSummary(context.supabase, [context.workspaceId]).then((summaries) =>
            summaries.get(context.workspaceId),
          ),
        ])
      : [null, undefined];
  if (receivables || stripe) {
    return (
      <div className="flex flex-col gap-8">
        <DepartmentPills departments={departments} activeSlug={department.slug} />
        {receivables && <FinanceView receivables={receivables} />}
        {stripe && <StripeView summary={stripe} />}
      </div>
    );
  }

  // Go High Level pipelines, once the user can see a GHL connection.
  if (department.slug === 'marketing') {
    const [boards, summaries] = await Promise.all([
      getPipelineBoards(context.supabase, context.workspaceId),
      getPipelineSummary(context.supabase, [context.workspaceId]),
    ]);
    if (boards.length) {
      return (
        <div className="flex flex-col gap-8">
          <DepartmentPills departments={departments} activeSlug={department.slug} />
          <PipelineView
            boards={boards}
            summary={summaries.get(context.workspaceId)}
            departmentName={department.name}
          />
        </div>
      );
    }
  }

  if (!(await showsDemoData(context.workspaceId))) {
    return (
      <div className="flex flex-col gap-8">
        <DepartmentPills departments={departments} activeSlug={department.slug} />
        <EmptyStateCard
          title="No pipeline data yet"
          body={`${department.name} deals, metrics and insights appear here once their data source is connected.`}
        />
      </div>
    );
  }

  const deals = getDealsForDepartment(slug as DepartmentSlug);

  return (
    <div className="flex flex-col gap-8">
      <DepartmentPills departments={departments} activeSlug={department.slug} />
      <MetricTiles deals={deals} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[2fr_1fr]">
        <KanbanBoard deals={deals} departmentName={department.name} />
        <InsightRail departmentName={department.name} deals={deals} />
      </div>
    </div>
  );
}
