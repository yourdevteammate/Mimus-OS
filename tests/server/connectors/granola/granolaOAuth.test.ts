import { ConnectionMethodConflictError } from '@/src/server/connectors/apiKeyConnection';
import { completeGranolaKeyConnection } from '@/src/server/connectors/granola/connect';
import { granolaConnector } from '@/src/server/connectors/granola';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  makeFixtureFactory,
  mcpServer,
  mockHosts,
  stubVaultEnv,
  tokenEndpoint,
  type ToolReply,
} from '../meetingNotes/fixtures';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `g${i + 1}`);

// The layout Granola's MCP server replies in (seen 2026-12-22), with made-up content.
const meetingTag = (id: string, extraAttrs = '', inner = '') =>
  `<meeting id="${id}" title="Acme &amp; ${id}" meeting_at="2026-12-10T15:00:00+00:00" organizer="ceo@acme.com"${extraAttrs}>
<known_participants>
Ceo Person (note creator) from Acme (ceo@acme.com), Jane Buyer from Buyer (jane@buyer.com)
</known_participants>${inner}
</meeting>`;

const list = (meetingIds: string[]) =>
  `<pagination has_more="false" total_count="${meetingIds.length}" />
<requested_range time_range="custom" start="2026-09-23T00:00:00+00:00" end="2026-12-23T00:00:00+00:00" />
<upcoming_meetings count="1" as_of="2026-12-22T10:00:00+00:00">
<upcoming_meeting id="up1" title="Next week" meeting_at="2026-12-29T15:00:00+00:00" organizer="ceo@acme.com">
<known_participants>
ceo@acme.com, jane@buyer.com
</known_participants>
</upcoming_meeting>
</upcoming_meetings>
<meetings_data connected_user_email="ceo@acme.com" from="Sep 23, 2026" to="Dec 22, 2026" count="${meetingIds.length}">
${meetingIds.map((id) => meetingTag(id)).join('\n')}
</meetings_data>`;

const details = (meetingIds: string[]) =>
  `<connected_user_email>ceo@acme.com</connected_user_email>
<meetings_data from="Dec 10, 2026" to="Dec 10, 2026" count="${meetingIds.length}">
${meetingIds
  .map((id) =>
    meetingTag(
      id,
      ` ends_at="2026-12-10T15:30:00+00:00" url="https://notes.granola.ai/d/${id}"`,
      `\n<folders />\n<private_notes status="empty" />\n<summary>\n### Decisions\n- Pilot for ${id} starts in January\n</summary>`,
    ),
  )
  .join('\n')}
</meetings_data>`;

describe('Granola over OAuth (MCP)', () => {
  const fx = makeFixtureFactory();
  let meetingIds: string[];
  let transcript: () => ToolReply;
  let getMeetings: (args: Record<string, unknown>) => ToolReply;
  let server: ReturnType<typeof mcpServer>;
  let keyOwner: string;

  beforeEach(() => {
    stubVaultEnv();
    vi.stubEnv('GRANOLA_OAUTH_CLIENT_ID', 'gr-client');
    vi.stubEnv(
      'GRANOLA_OAUTH_REDIRECT_URI',
      'http://localhost:3000/api/connectors/granola/callback',
    );
    meetingIds = ['g1', 'g2'];
    keyOwner = 'ceo@acme.com';
    transcript = () => 'Jane Buyer: Can we start in January?\nCeo: Yes, January works.';
    getMeetings = (args) => details(args.meeting_ids as string[]);
    server = mcpServer({
      get_account_info: () => 'Email: ceo@acme.com\nActive workspace: Acme',
      list_meetings: () => list(meetingIds),
      get_meetings: (args) => getMeetings(args),
      get_meeting_transcript: () => transcript(),
    });
    const token = tokenEndpoint(() =>
      Response.json({
        access_token: 'access-1',
        refresh_token: 'refresh-1',
        scope: 'openid email profile offline_access',
      }),
    );
    mockHosts({
      'mcp-auth.granola.ai': (url, init) =>
        url.pathname === '/oauth2/token' ? token.handle(url, init) : undefined,
      'mcp.granola.ai': server.handle,
      'public-api.granola.ai': () =>
        Response.json({ notes: [{ owner: { email: keyOwner } }], hasMore: false }),
    });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  async function signIn(workspaceId: string, userId: string) {
    const [row] = await granolaConnector.handleOAuthCallback({
      workspaceId,
      userId,
      code: 'code-1',
      state: 's',
      codeVerifier: 'v',
    });
    return row;
  }

  it('signing in creates a private meetings connection named by the Granola email', async () => {
    const { workspaceId, userId } = await fx.makeWorkspaceUser();
    const row = await signIn(workspaceId, userId);
    expect(row).toMatchObject({
      provider: 'granola',
      account_type: 'meetings',
      visibility: 'private',
      external_account_id: 'ceo@acme.com',
      status: 'connected',
    });
    expect(row.scopes).toContain('offline_access');
  });

  it('imports each meeting with summary, attendees and transcript', async () => {
    const { workspaceId, userId } = await fx.makeWorkspaceUser();
    const row = await signIn(workspaceId, userId);
    await granolaConnector.backfill(row.id);

    const messages = await fx.messagesOf(row.id);
    expect(messages.map((m) => m.subject).sort()).toEqual(['Acme & g1', 'Acme & g2']);
    const first = messages.find((m) => m.subject === 'Acme & g1')!;
    expect(first.body_text).toContain('Pilot for g1 starts in January');
    expect(first.body_text).toContain('Jane Buyer: Can we start in January?');
    expect(new Date(first.sent_at!).toISOString()).toBe('2026-12-10T15:00:00.000Z');
    expect(first.raw).toEqual({ url: 'https://notes.granola.ai/d/g1' });
    expect((first.from_person as unknown as { email: string }).email).toBe('ceo@acme.com');
    const emails = first.message_participants.map(
      (p) => (p.people as unknown as { email: string }).email,
    );
    expect(emails).toEqual(expect.arrayContaining(['ceo@acme.com', 'jane@buyer.com']));
    expect((await fx.account(row.id)).backfill_completed_at).not.toBeNull();
  });

  it('a free plan without transcripts still imports the summaries', async () => {
    const { workspaceId, userId } = await fx.makeWorkspaceUser();
    const row = await signIn(workspaceId, userId);
    transcript = () => ({ error: 'Transcripts are available on paid plans.' });
    await granolaConnector.backfill(row.id);

    const messages = await fx.messagesOf(row.id);
    expect(messages).toHaveLength(2);
    expect(messages.find((m) => m.subject === 'Acme & g1')!.body_text).toContain(
      'Pilot for g1 starts in January',
    );
    expect(messages.find((m) => m.subject === 'Acme & g1')!.body_text).not.toContain('Transcript');
  });

  it('a rate limit stops the import, and the next run carries on from there', async () => {
    const { workspaceId, userId } = await fx.makeWorkspaceUser();
    const row = await signIn(workspaceId, userId);
    meetingIds = ids(12);
    let batches = 0;
    getMeetings = (args) =>
      ++batches === 2
        ? new Response('rate limited', { status: 429 })
        : details(args.meeting_ids as string[]);

    await expect(granolaConnector.backfill(row.id)).rejects.toThrow();
    expect(await fx.messagesOf(row.id)).toHaveLength(10);
    expect((await fx.account(row.id)).backfill_completed_at).toBeNull();

    await granolaConnector.backfill(row.id);
    expect(await fx.messagesOf(row.id)).toHaveLength(12);
    const lastBatch = server.calls.filter((c) => c.tool === 'get_meetings').at(-1);
    expect(lastBatch?.args.meeting_ids).toEqual(['g11', 'g12']);
  });

  it('refuses to switch a Granola account between key and sign-in, both ways', async () => {
    const first = await fx.makeWorkspaceUser();
    await completeGranolaKeyConnection({ ...first, apiKey: 'grn_key' });
    await expect(signIn(first.workspaceId, first.userId)).rejects.toThrow(
      ConnectionMethodConflictError,
    );

    const second = await fx.makeWorkspaceUser();
    await signIn(second.workspaceId, second.userId);
    await expect(completeGranolaKeyConnection({ ...second, apiKey: 'grn_key' })).rejects.toThrow(
      ConnectionMethodConflictError,
    );
  });
});
