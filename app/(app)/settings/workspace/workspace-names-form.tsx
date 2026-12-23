'use client';

import { useActionState } from 'react';
import { Button } from '@/components/ui/button';
import type { Department } from '@/src/mock';
import { saveWorkspaceNames, type WorkspaceNamesState } from './actions';

export const INPUT =
  'w-full rounded-md border border-line-muted bg-paper px-3 py-2 text-sm text-ink focus:border-ink-faint focus:outline-none';

export function WorkspaceNamesForm({
  workspaceName,
  departments,
}: {
  workspaceName: string;
  departments: Department[];
}) {
  const [state, formAction, pending] = useActionState<WorkspaceNamesState, FormData>(
    saveWorkspaceNames,
    { error: null, saved: false },
  );

  return (
    <form action={formAction} className="flex flex-col gap-4">
      <label className="flex flex-col gap-1 text-sm text-ink">
        Workspace name
        <input
          name="workspaceName"
          required
          maxLength={100}
          defaultValue={workspaceName}
          className={INPUT}
        />
      </label>
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 text-sm font-medium text-ink">Departments</legend>
        <p className="text-xs text-ink-muted">Leave a name blank to go back to the original.</p>
        {departments.map((department) => (
          <label key={department.slug} className="flex flex-col gap-1 text-sm text-ink">
            {department.name}
            <input
              name={`department:${department.slug}`}
              maxLength={40}
              defaultValue={department.name}
              className={INPUT}
            />
          </label>
        ))}
      </fieldset>
      <Button type="submit" disabled={pending}>
        {pending ? 'Saving…' : 'Save'}
      </Button>
      {state.error && (
        <p role="alert" className="text-sm text-danger">
          {state.error}
        </p>
      )}
      {state.saved && !pending && <p className="text-sm text-ink-muted">Saved</p>}
    </form>
  );
}
