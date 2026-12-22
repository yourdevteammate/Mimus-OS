import { createServiceClient } from '@/src/db/service';
import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';

export function stubVaultEnv() {
  vi.stubEnv('TOKEN_ENCRYPTION_KEY', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
}

type HostHandler = (
  url: URL,
  init?: RequestInit,
) => Response | undefined | Promise<Response | undefined>;

// One provider host is stubbed; everything else (local Supabase) is real.
export function mockHost(hostname: string, handler: HostHandler) {
  return mockHosts({ [hostname]: handler });
}

// Several provider hosts at once (an OAuth server and its MCP server).
export function mockHosts(handlers: Record<string, HostHandler>) {
  const realFetch = globalThis.fetch;
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const handler = handlers[url.hostname];
    if (handler) {
      const response = await handler(url, init);
      if (!response) throw new Error(`unexpected call: ${init?.method ?? 'GET'} ${url}`);
      return response;
    }
    return realFetch(input, init);
  });
}

export type ToolReply = string | { error: string } | Response;

// A stand-in MCP server: initialize hands out a session, tools/call runs
// the named handler. sse answers the way servers that stream do.
export function mcpServer(
  tools: Record<string, (args: Record<string, unknown>) => ToolReply | undefined>,
  { sse = false }: { sse?: boolean } = {},
) {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const reply = (id: unknown, result: unknown, headers: Record<string, string> = {}) => {
    const body = JSON.stringify({ jsonrpc: '2.0', id, result });
    return sse
      ? new Response(`event: message\ndata: ${body}\n\n`, {
          headers: { 'content-type': 'text/event-stream', ...headers },
        })
      : new Response(body, { headers: { 'content-type': 'application/json', ...headers } });
  };
  const handle = async (_url: URL, init?: RequestInit) => {
    const message = JSON.parse(String(init?.body)) as {
      id?: unknown;
      method: string;
      params?: { name: string; arguments: Record<string, unknown> };
    };
    const headers = new Headers(init?.headers);
    if (!headers.get('authorization')?.startsWith('Bearer ')) {
      return new Response('unauthorized', { status: 401 });
    }
    if (message.method === 'initialize') {
      return reply(
        message.id,
        {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'test' },
        },
        { 'mcp-session-id': 'session-1' },
      );
    }
    if (headers.get('mcp-session-id') !== 'session-1') {
      return new Response('no session', { status: 400 });
    }
    if (message.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (message.method !== 'tools/call' || !message.params) return undefined;
    const { name, arguments: args } = message.params;
    calls.push({ tool: name, args });
    const out = tools[name]?.(args);
    if (out === undefined || out instanceof Response) return out;
    return reply(
      message.id,
      typeof out === 'string'
        ? { content: [{ type: 'text', text: out }] }
        : { content: [{ type: 'text', text: out.error }], isError: true },
    );
  };
  return { calls, handle };
}

// The token endpoint of a secretless (PKCE) OAuth client.
export function tokenEndpoint(
  respond: (form: URLSearchParams) => Response = () =>
    Response.json({
      access_token: 'access-1',
      refresh_token: 'refresh-1',
      scope: 'profile email',
      expires_in: 3600,
    }),
) {
  const requests: URLSearchParams[] = [];
  const handle = (_url: URL, init?: RequestInit) => {
    const form = new URLSearchParams(String(init?.body));
    requests.push(form);
    return respond(form);
  };
  return { requests, handle };
}

export function makeFixtureFactory() {
  const supabase = createServiceClient();
  const createdUserIds: string[] = [];

  async function makeWorkspaceUser() {
    const { data: company } = await supabase
      .from('companies')
      .insert({ name: 'Meeting notes test co' })
      .select('id')
      .single()
      .throwOnError();
    const { data: workspace } = await supabase
      .from('workspaces')
      .insert({ company_id: company!.id, name: 'Meeting notes test ws' })
      .select('id')
      .single()
      .throwOnError();
    const userId = randomUUID();
    const { error } = await supabase.auth.admin.createUser({
      id: userId,
      email: `notes-${userId}@example.com`,
      email_confirm: true,
    });
    if (error) throw error;
    createdUserIds.push(userId);
    return { workspaceId: workspace!.id as string, userId };
  }

  async function messagesOf(connectedAccountId: string) {
    const { data } = await supabase
      .from('messages')
      .select(
        'id, provider_message_id, subject, snippet, body_text, sent_at, raw, from_person:people!messages_from_person_id_fkey(email, display_name), message_participants(role, people(email, display_name))',
      )
      .eq('connected_account_id', connectedAccountId)
      .order('sent_at')
      .throwOnError();
    return data ?? [];
  }

  async function account(id: string) {
    const { data } = await supabase
      .from('connected_accounts')
      .select('*')
      .eq('id', id)
      .single()
      .throwOnError();
    return data!;
  }

  async function cleanup() {
    await Promise.all(createdUserIds.map((id) => supabase.auth.admin.deleteUser(id)));
    createdUserIds.length = 0;
  }

  return { supabase, makeWorkspaceUser, messagesOf, account, cleanup };
}
