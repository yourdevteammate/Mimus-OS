'use client';

import { RefreshCw } from 'lucide-react';
import { useActionState } from 'react';
import { Button } from '@/components/ui/button';
import type { Provider } from '@/src/server/connectors/types';
import { syncProvider, type SyncState } from './actions';

export function SyncButton({ provider, name }: { provider: Provider; name: string }) {
  const [state, formAction, pending] = useActionState<SyncState>(
    syncProvider.bind(null, provider),
    { message: null, error: null },
  );

  return (
    <form action={formAction} className="contents">
      <Button
        type="submit"
        variant="outline"
        disabled={pending}
        aria-label={`Sync ${name} again`}
        className="inline-flex min-h-11 items-center gap-2"
      >
        <RefreshCw aria-hidden className={`size-4 ${pending ? 'motion-safe:animate-spin' : ''}`} />
        {pending ? 'Syncing…' : 'Sync again'}
      </Button>
      <p role="status" className="w-full text-sm text-ink-muted">
        {state.message}
      </p>
      {state.error && (
        <p role="alert" className="w-full text-sm text-danger">
          {state.error}
        </p>
      )}
    </form>
  );
}
