import {
  getMcpAccessToken,
  mcpServerUrl,
  type MeetingNotesProvider,
} from '@/src/server/connectors/mcpOAuth';

// A minimal MCP client (Streamable HTTP): initialize once per session, then
// tools/call. Only the read tools below can be named, so Mimus can't call
// the write tools (share, rename, upload…) these servers also expose.
export type McpReadTool =
  | 'fireflies_get_user'
  | 'fireflies_get_transcripts'
  | 'fireflies_get_transcript'
  | 'get_account_info'
  | 'list_meetings'
  | 'get_meetings'
  | 'get_meeting_transcript';

const PROTOCOL_VERSION = '2025-06-18';

export class McpError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'McpError';
  }
}

// What a reply looked like, never what it said: meeting text stays out of logs.
export function describeShape(text: string): string {
  try {
    const value: unknown = JSON.parse(text);
    if (Array.isArray(value)) return `a JSON list of ${value.length}`;
    if (value && typeof value === 'object') return `JSON with ${Object.keys(value).join(', ')}`;
  } catch {}
  const tags = [...new Set(text.match(/<([a-z_]+)[\s>]/gi) ?? [])].slice(0, 8);
  const keys = [...new Set(text.match(/^\s*[\w ]{1,30}(?=:)/gm) ?? [])].slice(0, 8);
  return `text of ${text.length} characters (tags: ${tags.join(' ') || 'none'}; labels: ${keys.join(', ') || 'none'})`;
}

export function unreadable(tool: string, text: string): McpError {
  return new McpError(
    `Mimus can’t read ${tool}’s reply: ${describeShape(text)}`,
    'unreadable_output',
  );
}

async function readMessage(response: Response, id: number) {
  const body = await response.text();
  const messages = response.headers.get('content-type')?.includes('text/event-stream')
    ? body
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
    : [body];
  for (const raw of messages) {
    const message = JSON.parse(raw) as {
      id?: number;
      result?: unknown;
      error?: { message?: string };
    };
    if (message.id !== id) continue;
    if (message.error) throw new McpError(`MCP error: ${message.error.message}`, 'rpc_error');
    return message.result;
  }
  throw new McpError('MCP server sent no reply', 'rpc_error');
}

export function openMcpSession(provider: MeetingNotesProvider, accessToken: string) {
  const url = mcpServerUrl(provider);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  let nextId = 1;
  let ready: Promise<void> | null = null;

  async function post(body: Record<string, unknown>) {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', ...body }),
    });
    if (!response.ok) {
      const code =
        response.status === 429
          ? 'rate_limited'
          : response.status === 401
            ? 'unauthorized'
            : `http_${response.status}`;
      throw new McpError(`${provider} MCP request failed: ${response.status}`, code);
    }
    return response;
  }

  async function request(method: string, params: unknown) {
    const id = nextId++;
    const response = await post({ id, method, params });
    return { response, result: await readMessage(response, id) };
  }

  async function initialize() {
    const { response, result } = await request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'Mimus', version: '1.0.0' },
    });
    const session = response.headers.get('mcp-session-id');
    if (session) headers['Mcp-Session-Id'] = session;
    headers['MCP-Protocol-Version'] =
      (result as { protocolVersion?: string }).protocolVersion ?? PROTOCOL_VERSION;
    await post({ method: 'notifications/initialized' });
  }

  return {
    async call(tool: McpReadTool, args: Record<string, unknown>): Promise<string> {
      ready ??= initialize();
      await ready;
      const { result } = await request('tools/call', { name: tool, arguments: args });
      const { content, structuredContent, isError } = result as {
        content?: { type: string; text?: string }[];
        structuredContent?: unknown;
        isError?: boolean;
      };
      const text = (content ?? [])
        .filter((part) => part.type === 'text')
        .map((part) => part.text ?? '')
        .join('\n');
      // Tool errors are the server's own words (plan limits, bad arguments).
      if (isError) throw new McpError(`${tool} failed: ${text.slice(0, 200)}`, 'tool_error');
      return structuredContent ? JSON.stringify(structuredContent) : text;
    },
  };
}

export type McpSession = ReturnType<typeof openMcpSession>;

export async function openMcpSessionForAccount(
  provider: MeetingNotesProvider,
  connectedAccountId: string,
): Promise<McpSession> {
  return openMcpSession(provider, await getMcpAccessToken(provider, connectedAccountId));
}
