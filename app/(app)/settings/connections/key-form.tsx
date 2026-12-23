'use client';

import { useActionState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import type { KeyFormState } from './actions';

// Paste-a-key connection (Stripe, Fireflies, Granola, Go High Level). Mimus only reads
// with the key; it never writes to the provider's data.
export function KeyForm({
  action,
  title,
  help,
  placeholder,
  extraField,
}: {
  action: (previous: KeyFormState, formData: FormData) => Promise<KeyFormState>;
  title: string;
  help: ReactNode;
  placeholder: string;
  // A second value the key needs, such as GHL's Location ID.
  extraField?: { name: string; label: string; placeholder: string };
}) {
  const [state, formAction, pending] = useActionState<KeyFormState, FormData>(action, {
    error: null,
  });

  return (
    <form action={formAction} className="mt-3 flex flex-col gap-2">
      <label className="flex flex-col gap-1 text-sm font-medium text-ink">
        {title}
        <span className="text-xs font-normal text-ink-muted">{help}</span>
        <input
          name="apiKey"
          type="password"
          required
          autoComplete="off"
          placeholder={placeholder}
          className="w-full rounded-md border border-line-muted bg-paper px-3 py-2 text-sm text-ink focus:border-ink-faint focus:outline-none"
        />
      </label>
      {extraField && (
        <label className="flex flex-col gap-1 text-sm font-medium text-ink">
          {extraField.label}
          <input
            name={extraField.name}
            type="text"
            required
            autoComplete="off"
            placeholder={extraField.placeholder}
            className="w-full rounded-md border border-line-muted bg-paper px-3 py-2 text-sm text-ink focus:border-ink-faint focus:outline-none"
          />
        </label>
      )}
      <div>
        <Button type="submit" className="min-h-11" disabled={pending}>
          {pending ? 'Connecting…' : 'Connect with key'}
        </Button>
      </div>
      {state.error && (
        <p role="alert" className="text-sm text-danger">
          {state.error}
        </p>
      )}
    </form>
  );
}
