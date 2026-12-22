import { createServiceClient } from '@/src/db/service';
import { getValidAccessToken } from '@/src/server/connectors/accessToken';
import {
  bufferToPgBytea,
  decryptToken,
  encryptToken,
  pgByteaToBuffer,
} from '@/src/server/crypto/tokenVault';
import { createHash, randomBytes } from 'node:crypto';

// OAuth for the meeting note-takers. Neither Fireflies' nor Granola's
// regular API takes OAuth; their MCP servers do, so an OAuth connection
// reads meetings through MCP (mcpClient.ts). Mimus is a secretless client
// (PKCE only), registered once per environment through each server's
// dynamic client registration: Fireflies' client secrets expire after a
// day, which would break every refresh.
export type MeetingNotesProvider = 'fireflies' | 'granola';

const SERVERS = {
  fireflies: {
    issuer: 'https://api.fireflies.ai/',
    authorize: 'https://api.fireflies.ai/authorize',
    token: 'https://api.fireflies.ai/token',
    revoke: 'https://api.fireflies.ai/revoke',
    resource: 'https://api.fireflies.ai/mcp',
    // Reading is allowed by default; never the upload or Fred scopes.
    scope: 'profile email',
    env: 'FIREFLIES',
  },
  granola: {
    issuer: 'https://mcp-auth.granola.ai',
    authorize: 'https://mcp-auth.granola.ai/oauth2/authorize',
    token: 'https://mcp-auth.granola.ai/oauth2/token',
    revoke: 'https://mcp-auth.granola.ai/oauth2/revoke',
    resource: 'https://mcp.granola.ai/mcp',
    scope: 'openid email profile offline_access',
    env: 'GRANOLA',
  },
} as const;

export const mcpServerUrl = (provider: MeetingNotesProvider) => SERVERS[provider].resource;
export const mcpIssuer = (provider: MeetingNotesProvider) => SERVERS[provider].issuer;

function config(provider: MeetingNotesProvider) {
  const clientId = process.env[`${SERVERS[provider].env}_OAUTH_CLIENT_ID`];
  const redirectUri = process.env[`${SERVERS[provider].env}_OAUTH_REDIRECT_URI`];
  return clientId && redirectUri ? { clientId, redirectUri } : null;
}

export function isMcpOAuthConfigured(provider: MeetingNotesProvider): boolean {
  return config(provider) !== null;
}

function requireConfig(provider: MeetingNotesProvider) {
  const found = config(provider);
  if (!found) {
    const env = SERVERS[provider].env;
    throw new Error(
      `${provider} OAuth is not configured (missing ${env}_OAUTH_CLIENT_ID/${env}_OAUTH_REDIRECT_URI)`,
    );
  }
  return found;
}

export const newCodeVerifier = () => randomBytes(32).toString('base64url');

export function getMcpAuthUrl(
  provider: MeetingNotesProvider,
  state: string,
  codeVerifier: string,
): string {
  const { clientId, redirectUri } = requireConfig(provider);
  const server = SERVERS[provider];
  const url = new URL(server.authorize);
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: server.scope,
    state,
    resource: server.resource,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(codeVerifier).digest('base64url'),
  }).toString();
  return url.toString();
}

// Carries the OAuth error code, so authErrors.ts can tell a revoked grant
// (invalid_grant: reconnect) from an outage.
export class McpTokenError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'McpTokenError';
  }
}

export interface McpTokens {
  accessToken: string;
  refreshToken: string | null;
  scopes: string[];
}

async function requestToken(
  provider: MeetingNotesProvider,
  body: Record<string, string>,
): Promise<McpTokens> {
  const { clientId } = requireConfig(provider);
  const server = SERVERS[provider];
  const response = await fetch(server.token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ ...body, client_id: clientId, resource: server.resource }),
  });
  const data = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    scope?: string;
    error?: string;
  };
  if (!response.ok || !data.access_token) {
    const code = data.error ?? String(response.status);
    throw new McpTokenError(code, `${provider} token request failed: ${code}`);
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    scopes: (data.scope ?? server.scope).split(' ').filter(Boolean),
  };
}

export async function exchangeMcpCode(
  provider: MeetingNotesProvider,
  code: string,
  codeVerifier: string,
): Promise<McpTokens> {
  const { redirectUri } = requireConfig(provider);
  return requestToken(provider, {
    grant_type: 'authorization_code',
    code,
    code_verifier: codeVerifier,
    redirect_uri: redirectUri,
  });
}

async function readRefreshToken(connectedAccountId: string): Promise<string | null> {
  const { data } = await createServiceClient()
    .from('connected_account_secrets')
    .select('encrypted_refresh_token, key_version')
    .eq('connected_account_id', connectedAccountId)
    .single()
    .throwOnError();
  if (!data?.encrypted_refresh_token || data.key_version == null) return null;
  return decryptToken(pgByteaToBuffer(data.encrypted_refresh_token as string), data.key_version);
}

// Keeps the old refresh token when the server doesn't rotate it.
export async function refreshMcpTokens(
  provider: MeetingNotesProvider,
  connectedAccountId: string,
): Promise<void> {
  const refreshToken = await readRefreshToken(connectedAccountId);
  if (!refreshToken) {
    throw new McpTokenError('invalid_grant', `${provider} gave no refresh token; reconnect`);
  }
  const tokens = await requestToken(provider, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
  const { ciphertext: access, keyVersion } = await encryptToken(tokens.accessToken);
  const { ciphertext: refresh } = await encryptToken(tokens.refreshToken ?? refreshToken);
  await createServiceClient()
    .from('connected_account_secrets')
    .update({
      encrypted_access_token: bufferToPgBytea(access),
      encrypted_refresh_token: bufferToPgBytea(refresh),
      key_version: keyVersion,
      updated_at: new Date().toISOString(),
    })
    .eq('connected_account_id', connectedAccountId)
    .throwOnError();
}

// shortcut: neither server documents its access-token lifetime, so tokens
// are refreshed once they're 10 minutes old; lengthen it once a real
// sign-in shows the expires_in.
const REFRESH_AFTER_MS = 10 * 60 * 1000;

export function getMcpAccessToken(
  provider: MeetingNotesProvider,
  connectedAccountId: string,
): Promise<string> {
  return getValidAccessToken(connectedAccountId, {
    refreshAfterMs: REFRESH_AFTER_MS,
    refresh: (id) => refreshMcpTokens(provider, id),
  });
}

// Revoking the refresh token ends the grant. Best effort for callers:
// disconnecting deletes Mimus's copy regardless.
export async function revokeMcpGrant(
  provider: MeetingNotesProvider,
  connectedAccountId: string,
): Promise<void> {
  const refreshToken = await readRefreshToken(connectedAccountId);
  if (!refreshToken) return;
  const { clientId } = requireConfig(provider);
  const response = await fetch(SERVERS[provider].revoke, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      token: refreshToken,
      token_type_hint: 'refresh_token',
      client_id: clientId,
    }),
  });
  if (!response.ok) throw new Error(`${provider} revoke failed: ${response.status}`);
}
