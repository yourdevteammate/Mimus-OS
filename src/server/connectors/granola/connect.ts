import { saveApiKeyConnection } from '@/src/server/connectors/apiKeyConnection';
import { granolaRequest } from '@/src/server/connectors/granola/client';
import { openMcpSession, unreadable } from '@/src/server/connectors/mcpClient';
import { exchangeMcpCode } from '@/src/server/connectors/mcpOAuth';
import type { ConnectedAccountRow } from '@/src/server/connectors/types';

// A personal API key from Granola → Settings → Connect → API keys (Business
// and Enterprise plans). Granola has no "who am I" call, so the owner of
// the first note names the account.
export async function completeGranolaKeyConnection(params: {
  workspaceId: string;
  userId: string;
  apiKey: string;
}): Promise<ConnectedAccountRow[]> {
  const apiKey = params.apiKey.trim();
  if (!apiKey) throw new Error('Paste your Granola API key.');

  const page = await granolaRequest<{ notes: { owner?: { email?: string } }[] }>(
    apiKey,
    '/v1/notes',
    { params: { page_size: '1' } },
  ).catch(() => null);
  if (!page) {
    throw new Error(
      'Granola didn’t accept that key. API keys need a Granola Business or Enterprise plan.',
    );
  }
  const email = page.notes[0]?.owner?.email ?? null;

  const row = await saveApiKeyConnection({
    ...params,
    provider: 'granola',
    accountType: 'meetings',
    // shortcut: a key with no notes yet can't be told apart from another;
    // read the owner from a later note if two empty keys ever collide.
    externalAccountId: email ?? 'granola-api-key',
    name: email,
    apiKey,
    refuseMethodSwitch: 'Granola',
  });
  return [row];
}

// An OAuth sign-in (mcpOAuth.ts), read through Granola's MCP server.
// Its meeting ids aren't known to match the API's note ids, so the same
// Granola account can't be connected by key and by sign-in at once.
export async function completeGranolaOAuthConnection(params: {
  workspaceId: string;
  userId: string;
  code: string;
  codeVerifier: string;
}): Promise<ConnectedAccountRow[]> {
  const tokens = await exchangeMcpCode('granola', params.code, params.codeVerifier);
  const text = await openMcpSession('granola', tokens.accessToken).call('get_account_info', {});
  const email = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.exec(text)?.[0];
  if (!email) throw unreadable('get_account_info', text);

  const row = await saveApiKeyConnection({
    workspaceId: params.workspaceId,
    userId: params.userId,
    provider: 'granola',
    accountType: 'meetings',
    externalAccountId: email,
    name: email,
    apiKey: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    scopes: tokens.scopes,
    refuseMethodSwitch: 'Granola',
  });
  return [row];
}
