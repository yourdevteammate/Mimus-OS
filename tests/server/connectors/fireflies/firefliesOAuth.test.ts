import { readWebhookSecret } from '@/src/server/connectors/apiKeyConnection';
import { completeFirefliesKeyConnection } from '@/src/server/connectors/fireflies/connect';
import { firefliesConnector } from '@/src/server/connectors/fireflies';
import { handleFirefliesWebhook } from '@/src/server/connectors/fireflies/webhook';
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  makeFixtureFactory,
  mcpServer,
  mockHosts,
  stubVaultEnv,
  tokenEndpoint,
} from '../meetingNotes/fixtures';

// The layout fireflies_get_transcripts (format: json) replies in (seen
// 2026-12-22), with made-up content: camelCase, and no summary overview.
const meeting = (id: string, date: string) => ({
  id,
  title: `Call ${id}`,
  dateString: date,
  duration: 30,
  organizerEmail: 'ceo@acme.com',
  meetingLink: 'https://meet.google.com/abc-defg-hij',
  summary: {
    short_summary: 'Agreed on a pilot starting in January.',
    keywords: ['pilot'],
    action_items: 'Send the pilot contract by Friday',
  },
  meetingAttendees: [{ displayName: 'Jane Buyer', email: 'jane@buyer.com' }],
  meetingInfo: { fred_joined: true, silent_meeting: false, summary_status: 'processed' },
  participants: ['jane@buyer.com', 'ceo@acme.com'],
});

const TRANSCRIPT = [
  '[00:05 - 00:08] Jane Buyer: We want to start the pilot in January.',
  '[00:09 - 00:12] Ceo: Great, I will send the contract.',
].join('\n');

describe('Fireflies over OAuth (MCP)', () => {
  const fx = makeFixtureFactory();
  let listOutput: string;
  let token: ReturnType<typeof tokenEndpoint>;
  let server: ReturnType<typeof mcpServer>;
  let revoked: URLSearchParams[];

  beforeEach(() => {
    stubVaultEnv();
    vi.stubEnv('FIREFLIES_OAUTH_CLIENT_ID', 'ff-client');
    vi.stubEnv(
      'FIREFLIES_OAUTH_REDIRECT_URI',
      'http://localhost:3000/api/connectors/fireflies/callback',
    );
    listOutput = JSON.stringify({
      transcripts: [
        meeting('m1', '2026-12-10T15:00:00.000Z'),
        meeting('m2', '2026-12-11T15:00:00.000Z'),
      ],
    });
    revoked = [];
    token = tokenEndpoint();
    server = mcpServer({
      fireflies_get_user: () =>
        JSON.stringify({ user_id: 'ff-user-1', email: 'ceo@acme.com', name: 'Ceo' }),
      fireflies_get_transcripts: () => listOutput,
      fireflies_get_transcript: () => TRANSCRIPT,
    });
    mockHosts({
      'api.fireflies.ai': (url, init) => {
        if (url.pathname === '/token') return token.handle(url, init);
        if (url.pathname === '/revoke') {
          revoked.push(new URLSearchParams(String(init?.body)));
          return new Response(null, { status: 200 });
        }
        if (url.pathname === '/mcp') return server.handle(url, init);
        if (url.pathname === '/graphql') {
          return Response.json({
            data: { user: { user_id: 'ff-user-1', email: 'ceo@acme.com', name: 'Ceo' } },
          });
        }
      },
    });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  async function connect() {
    const { workspaceId, userId } = await fx.makeWorkspaceUser();
    const [row] = await firefliesConnector.handleOAuthCallback({
      workspaceId,
      userId,
      code: 'code-1',
      state: 'state-1',
      codeVerifier: 'verifier-1',
    });
    return { row, workspaceId, userId };
  }

  it('signing in creates a private meetings connection for the Fireflies user', async () => {
    const { row } = await connect();
    expect(row).toMatchObject({
      provider: 'fireflies',
      account_type: 'meetings',
      visibility: 'private',
      external_account_id: 'ff-user-1',
      scopes: ['profile', 'email'],
      status: 'connected',
    });
    expect((await fx.account(row.id)).provider_team_name).toBe('ceo@acme.com');
    // Instant import (the Fireflies webhook) works for OAuth connections too.
    expect(await readWebhookSecret(row.id)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('signing in to an account connected by key switches that connection in place', async () => {
    const { workspaceId, userId } = await fx.makeWorkspaceUser();
    const [byKey] = await completeFirefliesKeyConnection({ workspaceId, userId, apiKey: 'key-1' });
    const [byOAuth] = await firefliesConnector.handleOAuthCallback({
      workspaceId,
      userId,
      code: 'code-1',
      state: 's',
      codeVerifier: 'v',
    });
    expect(byOAuth.id).toBe(byKey.id);
    expect(byOAuth.scopes).toEqual(['profile', 'email']);
  });

  it('imports each meeting with its summary and transcript, and a rerun adds nothing', async () => {
    const { row } = await connect();
    await firefliesConnector.backfill(row.id);

    const messages = await fx.messagesOf(row.id);
    expect(messages.map((m) => m.subject)).toEqual(['Call m1', 'Call m2']);
    expect(messages[0].body_text).toContain('Agreed on a pilot starting in January.');
    expect(messages[0].body_text).toContain('Jane Buyer: We want to start the pilot in January.');
    expect(messages[0].body_text).not.toContain('00:05');
    expect(messages[0].body_text).toContain('Send the pilot contract by Friday');
    expect((messages[0].from_person as unknown as { email: string }).email).toBe('ceo@acme.com');
    // meetingLink is the video call, not the notes: no link is stored.
    expect(messages[0].raw).toEqual({});
    expect(server.calls.find((c) => c.tool === 'fireflies_get_transcripts')?.args).toMatchObject({
      mine: true,
      format: 'json',
      limit: 50,
    });
    expect((await fx.account(row.id)).backfill_completed_at).not.toBeNull();

    const transcriptReads = server.calls.filter(
      (c) => c.tool === 'fireflies_get_transcript',
    ).length;
    await firefliesConnector.backfill(row.id);
    expect(await fx.messagesOf(row.id)).toHaveLength(2);
    // Meetings already stored aren't read again, so a cut-off import moves on.
    expect(server.calls.filter((c) => c.tool === 'fireflies_get_transcript')).toHaveLength(
      transcriptReads,
    );
  });

  it('output Mimus cannot read fails the import and saves nothing', async () => {
    const { row } = await connect();
    listOutput = '<html>Something changed</html>';
    await expect(firefliesConnector.backfill(row.id)).rejects.toThrow(/can’t read/);
    expect(await fx.messagesOf(row.id)).toHaveLength(0);
    expect((await fx.account(row.id)).backfill_completed_at).toBeNull();
  });

  it('refreshes an old access token, and a refused refresh marks the account for reconnecting', async () => {
    const { row } = await connect();
    const old = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    await fx.supabase
      .from('connected_account_secrets')
      .update({ updated_at: old })
      .eq('connected_account_id', row.id)
      .throwOnError();

    await firefliesConnector.poll(row.id);
    expect(token.requests.at(-1)?.get('grant_type')).toBe('refresh_token');
    expect(token.requests.at(-1)?.get('refresh_token')).toBe('refresh-1');

    await fx.supabase
      .from('connected_account_secrets')
      .update({ updated_at: old })
      .eq('connected_account_id', row.id)
      .throwOnError();
    token = tokenEndpoint(() => Response.json({ error: 'invalid_grant' }, { status: 400 }));
    await expect(firefliesConnector.poll(row.id)).rejects.toThrow();
    expect((await fx.account(row.id)).status).toBe('needs_reauth');
  });

  it('a signed webhook imports that one meeting through MCP', async () => {
    const { row } = await connect();
    const secret = (await readWebhookSecret(row.id))!;
    const body = JSON.stringify({ event: 'meeting.transcribed', meeting_id: 'm2' });
    const response = await handleFirefliesWebhook(
      new Request(`https://getmimus.io/api/webhooks/fireflies?account=${row.id}`, {
        method: 'POST',
        headers: {
          'x-hub-signature': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
        },
        body,
      }),
    );
    expect(response.status).toBe(200);
    expect((await fx.messagesOf(row.id)).map((m) => m.subject)).toEqual(['Call m2']);
  });

  it('disconnecting revokes the grant and deletes the imported meetings', async () => {
    const { row } = await connect();
    await firefliesConnector.backfill(row.id);
    await firefliesConnector.disconnect(row.id);
    expect(revoked[0]?.get('token')).toBe('refresh-1');
    expect(await fx.messagesOf(row.id)).toHaveLength(0);
  });
});
