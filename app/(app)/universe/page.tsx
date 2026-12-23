import { getFinanceSummary } from '@/src/server/finance/summary';
import { getPipelineSummary } from '@/src/server/marketing/pipeline';
import { getWorkspaceActivity } from '@/src/server/workspaces/activity';
import {
  getCurrentWorkspaceContext,
  ownedWorkspaces,
} from '@/src/server/workspaces/getCurrentWorkspaceContext';
import { redirect } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { CompanyCard } from './company-card';

export default function UniversePage() {
  return (
    <Suspense fallback={<p className="text-ink-muted">Loading…</p>}>
      <UniverseContent />
    </Suspense>
  );
}

async function UniverseContent() {
  await connection();
  const context = await getCurrentWorkspaceContext();
  if (!context) redirect('/sign-in?next=/universe');

  const owned = ownedWorkspaces(context.memberships);
  if (owned.length === 0) redirect('/sky');

  // Read with the owner's own session: each card shows only what RLS lets
  // them see in that workspace.
  const ids = owned.map((m) => m.workspaceId);
  const [activity, finance, pipeline] = await Promise.all([
    getWorkspaceActivity(context.supabase, ids, { days: 7 }),
    getFinanceSummary(context.supabase, ids),
    getPipelineSummary(context.supabase, ids),
  ]);

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="text-3xl font-semibold text-ink">Universe</h1>
        <p className="mt-1 text-sm text-ink-muted">Every company you own, at a glance</p>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {owned.map((membership) => (
          <CompanyCard
            key={membership.workspaceId}
            membership={membership}
            activity={activity.get(membership.workspaceId)}
            finance={finance.get(membership.workspaceId)}
            pipeline={pipeline.get(membership.workspaceId)}
          />
        ))}
      </div>
    </div>
  );
}
