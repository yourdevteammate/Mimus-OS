'use client';

import Link from 'next/link';
import { useState, useTransition } from 'react';
import { Button } from '@/components/ui/button';
import type { ItemStatus } from '@/src/server/briefs/reports';
import { updateItem } from './actions';

export function ItemActions({
  id,
  name,
  status,
  draft,
}: {
  id: string;
  name: string;
  status: ItemStatus;
  draft: { label: string; question: string } | null;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const set = (next: ItemStatus) =>
    startTransition(async () => {
      try {
        setError((await updateItem(id, next)).error);
      } catch {
        setError('Couldn’t save. Try again.');
      }
    });

  return (
    <div className="flex flex-wrap items-center gap-2">
      {status === 'open' ? (
        <>
          {draft && (
            <Link
              href={`/ask?q=${encodeURIComponent(draft.question)}`}
              aria-label={`${draft.label}: ${name}`}
              className="rounded-md border border-ink px-3 py-1.5 text-sm font-medium text-ink hover:bg-paper"
            >
              {draft.label}
            </Link>
          )}
          <Button
            variant="ghost"
            size="sm"
            disabled={pending}
            aria-label={`Done: ${name}`}
            onClick={() => set('done')}
          >
            Done
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={pending}
            aria-label={`Ignore: ${name}`}
            onClick={() => set('ignored')}
          >
            Ignore
          </Button>
        </>
      ) : (
        <>
          <span className="text-sm text-ink-faint">{status === 'done' ? 'Done' : 'Ignored'}</span>
          <Button
            variant="ghost"
            size="sm"
            disabled={pending}
            aria-label={`Undo: ${name}`}
            onClick={() => set('open')}
          >
            Undo
          </Button>
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
