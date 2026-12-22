import { saveApiKeyConnection } from '@/src/server/connectors/apiKeyConnection';
import { firefliesQuery } from '@/src/server/connectors/fireflies/client';
import { openMcpSession, unreadable } from '@/src/server/connectors/mcpClient';
import { exchangeMcpCode } from '@/src/server/connectors/mcpOAuth';
import type { ConnectedAccountRow } from '@/src/server/connectors/types';
import { randomBytes } from 'node:crypto';

// A key pasted from Fireflies → Integrations → Fireflies API. Checked by
// reading its owner; the owner's user_id keys the row so a reconnect with a
// new key reuses it. Mimus generates the webhook signing secret the user
// pastes into Fireflies' webhook settings.
export async function completeFirefliesKeyConnection(params: {
  workspaceId: string;
  userId: string;
  apiKey: string;
}): Promise<ConnectedAccountRow[]> {
  const apiKey = params.apiKey.trim();
  if (!apiKey) throw new Error('Paste your Fireflies API key.');

  const { user } = await firefliesQuery<{
    user: { user_id: string; email: string | null; name: string | null } | null;
  }>(apiKey, 'query { user { user_id email name } }').catch(() => ({ user: null }));
  if (!user?.user_id) {
    throw new Error(
      'Fireflies didn’t accept that key. Copy it again from Fireflies → Integrations → Fireflies API.',
    );
  }

  const row = await saveApiKeyConnection({
    ...params,
    provider: 'fireflies',
    accountType: 'meetings',
    externalAccountId: user.user_id,
    name: user.email ?? user.name,
    apiKey,
    newWebhookSecret: () => randomBytes(32).toString('hex'),
  });
  return [row];
}

// An OAuth sign-in (mcpOAuth.ts). Keyed by the same Fireflies user_id as a
// key connection, so signing in to an account connected by key switches
// that connection in place: both read the same meeting ids.
export async function completeFirefliesOAuthConnection(params: {
  workspaceId: string;
  userId: string;
  code: string;
  codeVerifier: string;
}): Promise<ConnectedAccountRow[]> {
  const tokens = await exchangeMcpCode('fireflies', params.code, params.codeVerifier);
  const text = await openMcpSession('fireflies', tokens.accessToken).call('fireflies_get_user', {});
  const user = readUser(text);
  if (!user.id) throw unreadable('fireflies_get_user', text);

  const row = await saveApiKeyConnection({
    workspaceId: params.workspaceId,
    userId: params.userId,
    provider: 'fireflies',
    accountType: 'meetings',
    externalAccountId: user.id,
    name: user.email,
    apiKey: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    scopes: tokens.scopes,
    newWebhookSecret: () => randomBytes(32).toString('hex'),
  });
  return [row];
}

// fireflies_get_user's reply: JSON, or "label: value" lines.
function readUser(text: string): { id: string | null; email: string | null } {
  try {
    const value = JSON.parse(text) as Record<string, unknown> & { user?: Record<string, unknown> };
    const user = value.user ?? value;
    const id = user.user_id ?? user.id;
    return {
      id: typeof id === 'string' ? id : null,
      email: typeof user.email === 'string' ? user.email : null,
    };
  } catch {
    return {
      id: /\buser[_ ]?id\W{0,3}\s*[:=]\s*"?([\w-]+)/i.exec(text)?.[1] ?? null,
      email: /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.exec(text)?.[0] ?? null,
    };
  }
}
