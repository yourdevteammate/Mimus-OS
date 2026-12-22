import { getSessionUser } from '@/src/server/auth/getSessionUser';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { MimusLogo } from '@/components/brand/logo';
import { ProgressBar } from '@/components/ui/progress-bar';
import { ThemeToggle } from '@/components/theme-toggle';

const CONNECT =
  'rounded-md border border-line-muted px-4 py-2 text-center text-sm font-medium text-ink hover:bg-paper';

// Onboarding's last step, after the company is created. Each link starts the
// same OAuth flow as Settings → Connections, which is where it lands after.
export default function OnboardingConnectPage() {
  return (
    <main className="relative flex min-h-screen flex-col items-center justify-center gap-8 bg-paper px-4 py-12">
      <ThemeToggle className="absolute top-4 right-4" />
      <Link href="/" aria-label="Mimus home" className="text-ink">
        <MimusLogo className="h-[34px] w-auto" />
      </Link>
      <Suspense fallback={<p className="text-sm text-ink-muted">Loading…</p>}>
        <Connect />
      </Suspense>
    </main>
  );
}

async function Connect() {
  await connection();
  if (!(await getSessionUser())) {
    redirect('/sign-in?next=/onboarding/connect');
  }

  return (
    <div className="flex w-full max-w-md flex-col gap-4 rounded-card border border-line-muted bg-paper-raised p-6 shadow-sm">
      <div className="flex flex-col gap-1">
        <p className="text-xs text-ink-muted">Step 3 of 3</p>
        <ProgressBar value={3} max={3} />
      </div>
      <div>
        <h1 className="mb-1 text-2xl font-semibold text-ink">Connect your email and calendar</h1>
        <p className="text-sm text-ink-muted">
          Mimus reads them to write your briefs and fill in each department. You can connect more,
          like Slack and Stripe, from Settings later.
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <Link href="/api/connectors/google/start" className={CONNECT} prefetch={false}>
          Connect Google
        </Link>
        <Link href="/api/connectors/microsoft/start" className={CONNECT} prefetch={false}>
          Connect Microsoft
        </Link>
      </div>
      <Link href="/sky" className="text-center text-sm text-ink-muted hover:text-ink">
        Skip for now
      </Link>
    </div>
  );
}
