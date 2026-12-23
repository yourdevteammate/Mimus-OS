import { getSessionUser } from '@/src/server/auth/getSessionUser';
import { getCurrentWorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { ConnectorLogo } from '@/components/brand/connector-logo';
import { MimusLogo } from '@/components/brand/logo';
import { Button } from '@/components/ui/button';
import { ProgressBar } from '@/components/ui/progress-bar';
import { ThemeToggle } from '@/components/theme-toggle';

const CONNECT =
  'inline-flex min-h-11 items-center rounded-md border border-line-muted px-4 py-2 text-sm font-medium text-ink hover:bg-paper';

const TILES = [
  { provider: 'google', name: 'Gmail & Google Calendar', connect: 'Connect Google' },
  { provider: 'microsoft', name: 'Microsoft Outlook', connect: 'Connect Microsoft' },
] as const;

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
  const context = await getCurrentWorkspaceContext();
  if (!context) redirect('/onboarding');

  const { data } = await context.supabase
    .from('connected_accounts')
    .select('provider')
    .eq('workspace_id', context.workspaceId)
    .eq('owner_user_id', context.userId)
    .eq('status', 'connected');
  const connected = new Set((data ?? []).map((row) => row.provider as string));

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
      <div className="flex flex-col gap-3">
        {TILES.map(({ provider, name, connect }) => (
          <section
            key={provider}
            aria-labelledby={`connector-${provider}`}
            className="flex flex-wrap items-center gap-3 rounded-md border border-line-muted p-4"
          >
            <ConnectorLogo provider={provider} />
            <div className="flex min-w-0 flex-1 basis-40 flex-col">
              <h2 id={`connector-${provider}`} className="text-sm font-semibold text-ink">
                {name}
              </h2>
              <p className="text-xs text-ink-muted">
                {connected.has(provider) ? 'Connected' : 'Not connected'}
              </p>
            </div>
            {connected.has(provider) ? (
              <Button disabled variant="outline" className="min-h-11 cursor-not-allowed">
                Connected
              </Button>
            ) : (
              <Link href={`/api/connectors/${provider}/start`} className={CONNECT} prefetch={false}>
                {connect}
              </Link>
            )}
          </section>
        ))}
      </div>
      <Link href="/sky" className="text-center text-sm text-ink-muted hover:text-ink">
        {data?.length ? 'Continue' : 'Skip for now'}
      </Link>
    </div>
  );
}
