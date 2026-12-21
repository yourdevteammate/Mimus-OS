import { loadBriefPreferences } from '@/src/server/briefs/settings';
import { sourceKey } from '@/src/server/briefs/sources';
import { loadSchedulingRules } from '@/src/server/scheduling/rules';
import { getCurrentWorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { Card } from '@/components/ui/card';
import { BriefsForm } from './briefs-form';

export default function BriefSettingsPage() {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold text-ink">Brief settings</h1>
        <p className="mt-1 text-sm text-ink-muted">
          When a report is on, Mimus reads the sources you choose at that time each day and uses AI
          to write it. Only you can see your reports. Mimus never sends anything from them.
        </p>
      </div>
      <Suspense fallback={<p className="text-ink-muted">Loading…</p>}>
        <BriefSettings />
      </Suspense>
    </div>
  );
}

async function BriefSettings() {
  await connection();
  const context = await getCurrentWorkspaceContext();
  if (!context) redirect('/sign-in?next=/settings/briefs');
  if (context.role !== 'owner') {
    return (
      <Card>
        <p className="text-sm text-ink-muted">Only workspace owners get briefs.</p>
      </Card>
    );
  }
  const { supabase, workspaceId, userId } = context;
  const [preferences, rules, { data: accounts }] = await Promise.all([
    loadBriefPreferences(supabase, workspaceId, userId),
    loadSchedulingRules(supabase, workspaceId, userId),
    supabase
      .from('connected_accounts')
      .select('provider, account_type')
      .eq('workspace_id', workspaceId)
      .eq('owner_user_id', userId)
      .neq('status', 'disconnected')
      .throwOnError(),
  ]);
  return (
    <Card>
      <p className="mb-6 text-sm text-ink-muted">
        Times are in {rules.timeZone}. Change it in{' '}
        <Link href="/settings/scheduling" className="underline underline-offset-2">
          Scheduling
        </Link>
        .
      </p>
      <BriefsForm initial={preferences} connected={(accounts ?? []).map(sourceKey)} />
    </Card>
  );
}
