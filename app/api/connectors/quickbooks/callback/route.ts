import { getConnector } from '@/src/server/connectors/bootstrap';
import { QUICKBOOKS_OAUTH_NONCE_COOKIE } from '@/src/server/connectors/cookies';
import { getCurrentWorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { after, type NextRequest } from 'next/server';

// The first import runs in after() below, inside this function's time limit
// (300s on Vercel Hobby). One cut off is resumed by app/api/cron/resume-backfills.
export const maxDuration = 300;

// Kept thin and untested by vitest, like the other connectors' callbacks.
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get('code');
  const state = searchParams.get('state');
  // The QuickBooks company the user picked on Intuit's consent screen.
  const realmId = searchParams.get('realmId');

  if (searchParams.get('error') || !code || !state || !realmId) {
    redirect('/settings/connections?error=quickbooks_denied');
  }

  const cookieStore = await cookies();
  const nonceCookie = cookieStore.get(QUICKBOOKS_OAUTH_NONCE_COOKIE)?.value;
  cookieStore.delete(QUICKBOOKS_OAUTH_NONCE_COOKIE);

  let decoded: { workspaceId: string; userId: string; nonce: string } | null = null;
  try {
    decoded = JSON.parse(Buffer.from(state, 'base64url').toString('utf8'));
  } catch {
    decoded = null;
  }

  const context = await getCurrentWorkspaceContext();
  if (
    !decoded ||
    !nonceCookie ||
    decoded.nonce !== nonceCookie ||
    !context ||
    context.userId !== decoded.userId ||
    context.workspaceId !== decoded.workspaceId
  ) {
    redirect('/settings/connections?error=quickbooks_invalid_state');
  }

  let rows;
  try {
    rows = await getConnector('quickbooks').handleOAuthCallback({
      workspaceId: decoded.workspaceId,
      userId: decoded.userId,
      code,
      state,
      realmId,
    });
  } catch (err) {
    console.error('QuickBooks OAuth callback failed', err);
    redirect('/settings/connections?error=quickbooks_connect_failed');
  }

  // Too slow to block the redirect on; nothing is embedded (no message text).
  for (const row of rows) {
    after(() =>
      getConnector('quickbooks')
        .backfill(row.id)
        .catch((err) => console.error(`QuickBooks import failed for account ${row.id}`, err)),
    );
  }

  redirect('/settings/connections?connected=quickbooks');
}
