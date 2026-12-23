// The Fireflies and Granola OAuth start/callback route handlers, shared:
// the two differ only in provider. Same checks as Calendly's routes, plus
// PKCE (the verifier sits in the httpOnly cookie beside the nonce) and the
// iss parameter both servers send. Kept at the connectors root so the
// app/api/connectors/** route files can import it.
import { isWorkspaceReadOnly } from '@/src/server/billing/killSwitch';
import { ConnectionMethodConflictError } from '@/src/server/connectors/apiKeyConnection';
import { getConnector } from '@/src/server/connectors/bootstrap';
import { MEETING_NOTES_OAUTH_COOKIE } from '@/src/server/connectors/cookies';
import {
  isMcpOAuthConfigured,
  mcpIssuer,
  newCodeVerifier,
  type MeetingNotesProvider,
} from '@/src/server/connectors/mcpOAuth';
import { embedAfterImport } from '@/src/server/rag/embedPending';
import { getCurrentWorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { after } from 'next/server';
import { randomUUID } from 'node:crypto';

const back = (error: string) => `/settings/connections?error=${error}`;

export async function startMeetingNotesOAuth(provider: MeetingNotesProvider): Promise<never> {
  const context = await getCurrentWorkspaceContext();
  if (!context) redirect('/sign-in');
  // A lapsed workspace can't add accounts (each one starts an import).
  if (await isWorkspaceReadOnly(context.workspaceId)) redirect(back('read_only'));
  if (!isMcpOAuthConfigured(provider)) redirect(back(`${provider}_not_configured`));

  const nonce = randomUUID();
  const codeVerifier = newCodeVerifier();
  const state = Buffer.from(
    JSON.stringify({ workspaceId: context.workspaceId, userId: context.userId, nonce }),
  ).toString('base64url');
  (await cookies()).set(
    MEETING_NOTES_OAUTH_COOKIE[provider],
    JSON.stringify({ nonce, codeVerifier }),
    {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 600,
      path: '/',
    },
  );
  redirect(await getConnector(provider).getAuthUrl(state, { codeVerifier }));
}

function parse<T>(text: string | undefined, decodeBase64 = false): T | null {
  if (!text) return null;
  try {
    return JSON.parse(decodeBase64 ? Buffer.from(text, 'base64url').toString('utf8') : text) as T;
  } catch {
    return null;
  }
}

const sameIssuer = (a: string | null, b: string) => a?.replace(/\/$/, '') === b.replace(/\/$/, '');

export async function finishMeetingNotesOAuth(
  provider: MeetingNotesProvider,
  request: Request,
): Promise<never> {
  const params = new URL(request.url).searchParams;
  const code = params.get('code');
  const state = params.get('state');
  if (params.get('error') || !code || !state) redirect(back(`${provider}_denied`));

  const cookieStore = await cookies();
  const stored = parse<{ nonce: string; codeVerifier: string }>(
    cookieStore.get(MEETING_NOTES_OAUTH_COOKIE[provider])?.value,
  );
  cookieStore.delete(MEETING_NOTES_OAUTH_COOKIE[provider]);
  const decoded = parse<{ workspaceId: string; userId: string; nonce: string }>(state, true);
  const context = await getCurrentWorkspaceContext();

  if (
    !decoded ||
    !stored?.codeVerifier ||
    decoded.nonce !== stored.nonce ||
    // RFC 9207: both servers say they send iss, so a reply without the
    // right one may come from a different server.
    !sameIssuer(params.get('iss'), mcpIssuer(provider)) ||
    !context ||
    context.userId !== decoded.userId ||
    context.workspaceId !== decoded.workspaceId
  ) {
    redirect(back(`${provider}_invalid_state`));
  }

  let rows;
  try {
    rows = await getConnector(provider).handleOAuthCallback({
      workspaceId: decoded.workspaceId,
      userId: decoded.userId,
      code,
      state,
      codeVerifier: stored.codeVerifier,
    });
  } catch (err) {
    if (err instanceof ConnectionMethodConflictError)
      redirect(back(`${provider}_connected_by_key`));
    console.error(`${provider} OAuth callback failed`, err);
    redirect(back(`${provider}_connect_failed`));
  }

  // The first import runs after the redirect, like every other connector's.
  for (const row of rows) {
    after(() =>
      getConnector(provider)
        .backfill(row.id)
        .then(() => embedAfterImport(row.id))
        .catch((err) => console.error(`${provider} import failed for account ${row.id}`, err)),
    );
  }
  redirect(`/settings/connections?connected=${provider}`);
}
