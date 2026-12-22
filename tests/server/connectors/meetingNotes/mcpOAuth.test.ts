import { McpError, openMcpSession } from '@/src/server/connectors/mcpClient';
import {
  exchangeMcpCode,
  getMcpAuthUrl,
  isMcpOAuthConfigured,
  McpTokenError,
} from '@/src/server/connectors/mcpOAuth';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mcpServer, mockHosts, tokenEndpoint } from './fixtures';

const REDIRECT = 'http://localhost:3000/api/connectors/fireflies/callback';

describe('Meeting-notes OAuth (secretless, PKCE)', () => {
  beforeEach(() => {
    vi.stubEnv('FIREFLIES_OAUTH_CLIENT_ID', 'ff-client');
    vi.stubEnv('FIREFLIES_OAUTH_REDIRECT_URI', REDIRECT);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('is configured only with both a client id and a redirect URI', () => {
    expect(isMcpOAuthConfigured('fireflies')).toBe(true);
    vi.stubEnv('GRANOLA_OAUTH_CLIENT_ID', '');
    expect(isMcpOAuthConfigured('granola')).toBe(false);
  });

  it('sends the user to sign in with PKCE, state, the MCP resource and read-only scopes', () => {
    const url = new URL(getMcpAuthUrl('fireflies', 'state-1', 'verifier-1'));
    expect(url.origin + url.pathname).toBe('https://api.fireflies.ai/authorize');
    const params = Object.fromEntries(url.searchParams);
    expect(params).toMatchObject({
      client_id: 'ff-client',
      redirect_uri: REDIRECT,
      response_type: 'code',
      state: 'state-1',
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update('verifier-1').digest('base64url'),
      resource: 'https://api.fireflies.ai/mcp',
      scope: 'profile email',
    });
    // Never the upload or Fred scopes Fireflies also offers.
    expect(params.scope).not.toMatch(/upload|askfred/);
  });

  it('exchanges the code with the verifier and no client secret', async () => {
    const token = tokenEndpoint();
    mockHosts({
      'api.fireflies.ai': (url, init) =>
        url.pathname === '/token' ? token.handle(url, init) : undefined,
    });

    const tokens = await exchangeMcpCode('fireflies', 'code-1', 'verifier-1');

    expect(tokens).toEqual({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      scopes: ['profile', 'email'],
    });
    expect(Object.fromEntries(token.requests[0])).toEqual({
      grant_type: 'authorization_code',
      code: 'code-1',
      code_verifier: 'verifier-1',
      redirect_uri: REDIRECT,
      client_id: 'ff-client',
      resource: 'https://api.fireflies.ai/mcp',
    });
  });

  it('a refused exchange carries the OAuth error code', async () => {
    const token = tokenEndpoint(() => Response.json({ error: 'invalid_grant' }, { status: 400 }));
    mockHosts({ 'api.fireflies.ai': token.handle });

    const err = await exchangeMcpCode('fireflies', 'code-1', 'v').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(McpTokenError);
    expect((err as McpTokenError).code).toBe('invalid_grant');
  });
});

describe('MCP client', () => {
  afterEach(() => vi.restoreAllMocks());

  for (const sse of [false, true]) {
    it(`initializes once, keeps the session, and returns a tool's text (${sse ? 'SSE' : 'JSON'})`, async () => {
      const server = mcpServer({ get_account_info: () => 'Email: ceo@acme.com' }, { sse });
      const spy = mockHosts({ 'mcp.granola.ai': server.handle });

      const session = openMcpSession('granola', 'token-1');
      expect(await session.call('get_account_info', {})).toBe('Email: ceo@acme.com');
      expect(await session.call('get_account_info', {})).toBe('Email: ceo@acme.com');

      const methods = spy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).method);
      expect(methods).toEqual([
        'initialize',
        'notifications/initialized',
        'tools/call',
        'tools/call',
      ]);
      expect(server.calls).toHaveLength(2);
    });
  }

  it('a tool error and a rate limit throw, with a code for the rate limit', async () => {
    const server = mcpServer({
      get_meeting_transcript: () => ({ error: 'Transcripts need a paid plan' }),
      get_meetings: () => new Response('slow down', { status: 429 }),
    });
    mockHosts({ 'mcp.granola.ai': server.handle });
    const session = openMcpSession('granola', 'token-1');

    await expect(session.call('get_meeting_transcript', { meeting_id: 'x' })).rejects.toThrow(
      McpError,
    );
    const limited = await session.call('get_meetings', { meeting_ids: ['x'] }).catch((e) => e);
    expect((limited as McpError).code).toBe('rate_limited');
  });
});
