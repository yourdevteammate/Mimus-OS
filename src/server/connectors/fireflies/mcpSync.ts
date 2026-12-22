import {
  POLL_OVERLAP_MS,
  toMeetingNote,
  type Transcript,
} from '@/src/server/connectors/fireflies/sync';
import {
  openMcpSessionForAccount,
  unreadable,
  type McpSession,
} from '@/src/server/connectors/mcpClient';
import {
  BACKFILL_DAYS,
  markMeetingsSynced,
  parseTranscriptLines,
  readMeetingAccount,
  saveMeetingNote,
  storedMeetingIds,
  type MeetingNote,
} from '@/src/server/connectors/meetingNotes';

// Fireflies connections made by OAuth read through its MCP server, whose
// fireflies_get_transcripts (format: json) carries the same fields as the
// GraphQL API, so the notes come out identical to a key connection's.
const PAGE_SIZE = 50; // the tool's maximum
const DAY_MS = 24 * 60 * 60 * 1000;
// A webhook's meeting is looked for this far back; older ones wait for the poll.
const WEBHOOK_LOOKBACK_MS = 14 * DAY_MS;

// The MCP reply spells some GraphQL fields in camelCase, and its summary
// has no overview: the short summary stands in for it.
type Item = Partial<Omit<Transcript, 'summary'>> & {
  date?: number | string | null;
  organizerEmail?: string | null;
  meetingAttendees?: Transcript['meeting_attendees'];
  participants?: string[] | null;
  summary?: Partial<NonNullable<Transcript['summary']>> | string | null;
};

function isoDate(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

export function parseTranscripts(text: string): Transcript[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw unreadable('fireflies_get_transcripts', text);
  }
  const record = value as { transcripts?: unknown; data?: { transcripts?: unknown } } | null;
  const list = Array.isArray(value) ? value : (record?.transcripts ?? record?.data?.transcripts);
  if (!Array.isArray(list)) throw unreadable('fireflies_get_transcripts', text);

  return (list as Item[]).map((item) => {
    const date = isoDate(item.dateString) ?? isoDate(item.date);
    if (typeof item.id !== 'string' || !date) throw unreadable('fireflies_get_transcripts', text);
    return {
      id: item.id,
      title: item.title ?? null,
      dateString: date,
      organizer_email: item.organizer_email ?? item.organizerEmail ?? null,
      transcript_url: item.transcript_url ?? null,
      meeting_attendees:
        item.meeting_attendees ??
        item.meetingAttendees ??
        (item.participants ?? []).map((email) => ({ displayName: null, email, name: null })),
      summary:
        typeof item.summary === 'string'
          ? { overview: item.summary, short_summary: null, action_items: null }
          : item.summary
            ? {
                overview: item.summary.overview ?? item.summary.short_summary ?? null,
                short_summary: item.summary.short_summary ?? null,
                action_items: item.summary.action_items ?? null,
              }
            : null,
      sentences: null,
    };
  });
}

async function readTranscript(
  session: McpSession,
  meetingId: string,
): Promise<MeetingNote['transcript']> {
  const text = await session.call('fireflies_get_transcript', { transcriptId: meetingId });
  try {
    const value = JSON.parse(text) as { sentences?: { speaker_name?: string; text: string }[] };
    if (Array.isArray(value.sentences)) {
      return value.sentences.map((s) => ({ speaker: s.speaker_name ?? null, text: s.text }));
    }
  } catch {}
  return parseTranscriptLines(text);
}

async function saveWithTranscript(
  session: McpSession,
  workspaceId: string,
  connectedAccountId: string,
  transcript: Transcript,
) {
  const note = toMeetingNote(transcript);
  note.transcript = await readTranscript(session, transcript.id);
  await saveMeetingNote(workspaceId, connectedAccountId, note);
}

async function* listSince(session: McpSession, from: Date) {
  for (let skip = 0; ; skip += PAGE_SIZE) {
    const page = parseTranscripts(
      await session.call('fireflies_get_transcripts', {
        fromDate: from.toISOString().slice(0, 10),
        limit: PAGE_SIZE,
        skip,
        // Only meetings the signed-in user hosted or joined, never teammates'.
        mine: true,
        format: 'json',
      }),
    );
    yield page;
    if (page.length < PAGE_SIZE) return;
  }
}

async function importSince(connectedAccountId: string, from: Date, backfill: boolean) {
  const now = new Date();
  const account = await readMeetingAccount(connectedAccountId);
  const session = await openMcpSessionForAccount('fireflies', connectedAccountId);
  const skip = backfill ? await storedMeetingIds(connectedAccountId) : new Set<string>();
  for await (const page of listSince(session, from)) {
    for (const transcript of page) {
      if (skip.has(transcript.id)) continue;
      await saveWithTranscript(session, account.workspace_id, connectedAccountId, transcript);
    }
  }
  await markMeetingsSynced(connectedAccountId, now, backfill);
}

export async function syncFirefliesAccountMcp(connectedAccountId: string) {
  await importSince(connectedAccountId, new Date(Date.now() - BACKFILL_DAYS * DAY_MS), true);
}

export async function syncFirefliesChangesMcp(connectedAccountId: string) {
  const { last_synced_at } = await readMeetingAccount(connectedAccountId);
  const since = last_synced_at ? Date.parse(last_synced_at) : Date.now();
  await importSince(connectedAccountId, new Date(since - POLL_OVERLAP_MS), false);
}

// MCP has no read-one-meeting-with-metadata tool, so the webhook's meeting
// is found in the recent list.
export async function syncFirefliesMeetingMcp(connectedAccountId: string, meetingId: string) {
  const account = await readMeetingAccount(connectedAccountId);
  const session = await openMcpSessionForAccount('fireflies', connectedAccountId);
  for await (const page of listSince(session, new Date(Date.now() - WEBHOOK_LOOKBACK_MS))) {
    const found = page.find((transcript) => transcript.id === meetingId);
    if (found) {
      await saveWithTranscript(session, account.workspace_id, connectedAccountId, found);
      return;
    }
  }
}
