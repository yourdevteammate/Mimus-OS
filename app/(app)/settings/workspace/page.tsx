import { DEPARTMENTS } from '@/src/mock';
import { getDepartments } from '@/src/server/workspaces/departments';
import { getCurrentWorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import { redirect } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { addDepartment } from './actions';
import { AddDepartmentForm } from './add-department-form';
import { WorkspaceNamesForm } from './workspace-names-form';

export default function WorkspaceSettingsPage() {
  return (
    <Suspense fallback={<p className="text-ink-muted">Loading…</p>}>
      <WorkspaceSettingsContent />
    </Suspense>
  );
}

async function WorkspaceSettingsContent() {
  await connection();
  const context = await getCurrentWorkspaceContext();
  if (!context) {
    redirect('/sign-in?next=/settings/workspace');
  }

  if (context.role !== 'owner') {
    return (
      <Card>
        <h1 className="mb-2 text-2xl font-semibold text-ink">Workspace</h1>
        <p className="text-sm text-ink-muted">Only workspace owners can rename the workspace.</p>
      </Card>
    );
  }

  const departments = await getDepartments(context.supabase, context.workspaceId);
  const unused = DEPARTMENTS.filter((d) => !departments.some((used) => used.slug === d.slug));

  return (
    <Card>
      <h1 className="mb-4 text-2xl font-semibold text-ink">Workspace</h1>
      <WorkspaceNamesForm workspaceName={context.workspaceName} departments={departments} />
      <section className="mt-8 flex flex-col gap-3 border-t border-line-muted pt-6">
        <h2 className="text-sm font-medium text-ink">Add a department</h2>
        <p className="text-xs text-ink-muted">
          Once added, a department stays: it can be renamed but not removed.
        </p>
        {unused.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {unused.map((department) => (
              <form key={department.slug} action={addDepartment.bind(null, department.slug)}>
                <Button type="submit" variant="outline" size="sm">
                  Add {department.name}
                </Button>
              </form>
            ))}
          </div>
        )}
        <AddDepartmentForm />
      </section>
    </Card>
  );
}
