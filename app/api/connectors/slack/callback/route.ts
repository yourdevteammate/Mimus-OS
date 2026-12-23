import { getConnector } from '@/src/server/connectors/bootstrap';
import { SLACK_OAUTH_NONCE_COOKIE } from '@/src/server/connectors/cookies';
import { embedAfterImport } from '@/src/server/rag/embedPending';
import { getCurrentWorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { after, type NextRequest } from 'next/server';

// The first import runs in after() below, inside this function's time
// limit: 300s is the Vercel Hobby maximum (800 on Pro). An import cut off
// here is picked up again by app/api/cron/resume-backfills.
export const maxDuration = 300;

// Kept thin and untested by vitest -- see the start route's comment.
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const oauthError = searchParams.get('error');
  const code = searchParams.get('code');
  const state = searchParams.get('state');

  if (oauthError || !code || !state) {
    redirect('/settings/connections?error=slack_denied');
  }

  const cookieStore = await cookies();
  const nonceCookie = cookieStore.get(SLACK_OAUTH_NONCE_COOKIE)?.value;
  cookieStore.delete(SLACK_OAUTH_NONCE_COOKIE);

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
    redirect('/settings/connections?error=slack_invalid_state');
  }

  let rows;
  try {
    rows = await getConnector('slack').handleOAuthCallback({
      workspaceId: decoded.workspaceId,
      userId: decoded.userId,
      code,
      state,
    });
  } catch (err) {
    console.error('Slack OAuth callback failed', err);
    redirect('/settings/connections?error=slack_connect_failed');
  }

  // Runs after the redirect response is sent -- a 90-day backfill across
  // every channel the member is in is too slow to block the OAuth
  // round-trip on.
  for (const row of rows) {
    after(() =>
      getConnector('slack')
        .backfill(row.id)
        .then(() => embedAfterImport(row.id))
        .catch((err) => console.error(`Slack backfill failed for account ${row.id}`, err)),
    );
  }

  redirect('/settings/connections?connected=slack');
}
