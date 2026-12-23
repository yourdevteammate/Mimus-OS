'use client';

import { useActionState } from 'react';
import { Button } from '@/components/ui/button';
import { addCustomDepartment, type AddDepartmentState } from './actions';
import { INPUT } from './workspace-names-form';

export function AddDepartmentForm() {
  const [state, formAction, pending] = useActionState<AddDepartmentState, FormData>(
    addCustomDepartment,
    { error: null },
  );

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <label className="flex flex-col gap-1 text-sm text-ink">
        New department
        <input name="name" required maxLength={40} className={INPUT} />
      </label>
      <Button type="submit" variant="outline" size="sm" disabled={pending} className="self-start">
        {pending ? 'Adding…' : 'Add department'}
      </Button>
      {state.error && (
        <p role="alert" className="text-sm text-danger">
          {state.error}
        </p>
      )}
    </form>
  );
}
