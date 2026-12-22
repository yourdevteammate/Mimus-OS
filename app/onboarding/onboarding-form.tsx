'use client';

import { useActionState, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ProgressBar } from '@/components/ui/progress-bar';
import { DEPARTMENTS } from '@/src/mock';
import { createCompany, type OnboardingState } from './actions';

const INPUT =
  'w-full rounded-md border border-line-muted bg-paper px-3 py-2 text-sm text-ink focus:border-ink-faint focus:outline-none';

// Two steps in one form, so one action creates everything; the third step
// (connecting sources) is /onboarding/connect.
export function OnboardingForm() {
  const [state, formAction, pending] = useActionState<OnboardingState, FormData>(createCompany, {
    error: null,
  });
  const [step, setStep] = useState<1 | 2>(1);
  const [stepError, setStepError] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);

  function next() {
    const data = new FormData(form.current!);
    if (!data.get('companyName')?.toString().trim())
      return setStepError('Company name is required');
    if (!data.get('workspaceName')?.toString().trim()) {
      return setStepError('Workspace name is required');
    }
    setStepError(null);
    setStep(2);
  }

  const error = stepError ?? state.error;
  return (
    <form ref={form} action={formAction} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <p className="text-xs text-ink-muted">Step {step} of 3</p>
        <ProgressBar value={step} max={3} />
      </div>

      {/* hidden, not unmounted: both steps' fields are submitted together. */}
      <div hidden={step !== 1} className="flex flex-col gap-4">
        <label className="flex flex-col gap-1 text-sm text-ink">
          Company name
          <input name="companyName" maxLength={100} autoComplete="organization" className={INPUT} />
        </label>
        <label className="flex flex-col gap-1 text-sm text-ink">
          Workspace name
          <input name="workspaceName" maxLength={100} defaultValue="General" className={INPUT} />
          <span className="text-xs text-ink-muted">
            A workspace is a team inside your company. You can add more later.
          </span>
        </label>
        <Button type="button" onClick={next}>
          Next
        </Button>
      </div>

      <fieldset hidden={step !== 2} className="flex flex-col gap-3">
        <legend className="mb-1 text-sm font-medium text-ink">Departments</legend>
        <p className="text-xs text-ink-muted">
          Pick the ones your company has, and rename any. You can add more later, but not remove
          them.
        </p>
        {DEPARTMENTS.map((department) => (
          <div key={department.slug} className="flex items-center gap-3">
            <label className="flex w-32 shrink-0 items-center gap-2 text-sm text-ink">
              <input type="checkbox" name="departments" value={department.slug} defaultChecked />
              {department.name}
            </label>
            <input
              name={`department:${department.slug}`}
              aria-label={`Name for ${department.name}`}
              maxLength={40}
              defaultValue={department.name}
              className={INPUT}
            />
          </div>
        ))}
        <div className="mt-2 flex gap-2">
          <Button type="button" variant="outline" onClick={() => setStep(1)}>
            Back
          </Button>
          <Button type="submit" disabled={pending} className="flex-1">
            {pending ? 'Creating…' : 'Create company'}
          </Button>
        </div>
      </fieldset>

      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </form>
  );
}
