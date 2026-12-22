import {
  McpError,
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
import type { NormalizedPerson } from '@/src/server/shared/normalize';

// Granola connections made by OAuth read through its MCP server:
// list_meetings for a date range (marked deprecated in favour of
// search_meetings, but still served, and the one that lists a range), get_meetings for the summaries (in
// batches), get_meeting_transcript per meeting. Granola's free plan has no
// transcripts and keeps 30 days; Mimus imports whatever the plan returns.
const DAY_MS = 24 * 60 * 60 * 1000;
// get_meetings is limited per hour on the free plan, so ask for several at once.
const BATCH_SIZE = 10;
// No "updated since" filter: a poll re-reads the last two days.
const POLL_OVERLAP_MS = 2 * DAY_MS;

interface ListedMeeting {
  id: string;
  title: string | null;
  date: string | null;
  url: string | null;
  organizer?: NormalizedPerson;
  attendees: NormalizedPerson[];
  summary: string | null;
}

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
  '&#39;': "'",
};
const decode = (text: string) =>
  text.replace(/&(?:amp|lt|gt|quot|apos|#39);/g, (entity) => ENTITIES[entity]);

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;

// "Ceo (note creator) from Acme (ceo@acme.com), Jane Buyer (jane@buyer.com)",
// or bare addresses; angle brackets are read too.
function parseParticipants(text: string, organizerEmail?: string) {
  let organizer: NormalizedPerson | undefined;
  const attendees: NormalizedPerson[] = [];
  for (const part of text.split(/,(?![^(<]*[)>])/)) {
    const email = EMAIL.exec(part)?.[0];
    const displayName = part
      .replace(/[(<][^)>]*[)>]/g, '')
      .replace(EMAIL, '')
      .replace(/\sfrom\s.*$/, '')
      .trim();
    if (!email && !displayName) continue;
    const person = { email, displayName: displayName || undefined };
    if (/\(note creator\)/.test(part) || (email && email === organizerEmail)) organizer = person;
    attendees.push(person);
  }
  if (!organizer && organizerEmail) organizer = { email: organizerEmail, displayName: undefined };
  return { organizer, attendees };
}

function fromTags(text: string): ListedMeeting[] {
  return [...text.matchAll(/<meeting\b([^>]*)>([\s\S]*?)<\/meeting>/g)].map(([, attrs, inner]) => {
    const attr = Object.fromEntries(
      [...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, decode(value)]),
    );
    const child = (tag: string) =>
      new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(inner)?.[1].trim() ?? null;
    const summary = child('summary') ?? child('enhanced_notes');
    return {
      id: attr.id,
      title: attr.title ?? null,
      date: attr.meeting_at ?? attr.date ?? null,
      url: attr.url?.startsWith('https://') ? attr.url : null,
      ...parseParticipants(
        decode(child('known_participants') ?? child('participants') ?? ''),
        EMAIL.exec(attr.organizer ?? '')?.[0],
      ),
      summary: summary === null ? null : decode(summary),
    };
  });
}

type JsonMeeting = {
  id?: unknown;
  title?: string | null;
  date?: string;
  meeting_at?: string;
  url?: unknown;
  start_time?: string;
  created_at?: string;
  summary?: string | null;
  summary_markdown?: string | null;
  attendees?: (string | { name?: string; email?: string })[];
  participants?: (string | { name?: string; email?: string })[];
};

function fromJson(value: unknown): ListedMeeting[] | null {
  const record = value as { meetings?: unknown; notes?: unknown } | null;
  const list = Array.isArray(value) ? value : (record?.meetings ?? record?.notes);
  if (!Array.isArray(list)) return null;
  return (list as JsonMeeting[]).map((m) => ({
    id: m.id as string,
    title: m.title ?? null,
    date: m.meeting_at ?? m.date ?? m.start_time ?? m.created_at ?? null,
    url: typeof m.url === 'string' && m.url.startsWith('https://') ? m.url : null,
    attendees: (m.attendees ?? m.participants ?? []).map((p) =>
      typeof p === 'string'
        ? p.includes('@')
          ? { email: p }
          : { displayName: p }
        : { email: p.email, displayName: p.name },
    ),
    summary: m.summary_markdown ?? m.summary ?? null,
  }));
}

export function parseMeetings(tool: string, text: string): ListedMeeting[] {
  let meetings: ListedMeeting[] | null = null;
  try {
    meetings = fromJson(JSON.parse(text));
  } catch {
    meetings = fromTags(text);
  }
  if (!meetings || meetings.some((m) => typeof m.id !== 'string' || !m.id)) {
    throw unreadable(tool, text);
  }
  // Nothing parsed is fine only when the reply says there's nothing.
  if (
    meetings.length === 0 &&
    text.trim() &&
    !/count="0"|no meetings|^\s*\[\s*\]\s*$/i.test(text)
  ) {
    throw unreadable(tool, text);
  }
  return meetings;
}

function parseTranscript(text: string): MeetingNote['transcript'] {
  try {
    const value = JSON.parse(text) as {
      transcript?: string | { speaker?: string | { name?: string }; text: string }[];
    };
    if (typeof value.transcript === 'string') return parseTranscriptLines(value.transcript);
    if (Array.isArray(value.transcript)) {
      return value.transcript.map((line) => ({
        speaker: typeof line.speaker === 'string' ? line.speaker : (line.speaker?.name ?? null),
        text: line.text,
      }));
    }
  } catch {}
  return parseTranscriptLines(text);
}

async function readTranscript(session: McpSession, meetingId: string) {
  try {
    return parseTranscript(await session.call('get_meeting_transcript', { meeting_id: meetingId }));
  } catch (err) {
    // The free plan refuses transcripts: keep the summary. Rate limits and
    // outages still stop the import.
    if (err instanceof McpError && err.code === 'tool_error') return [];
    throw err;
  }
}

function startedAt(date: string | null): string | null {
  const time = date ? Date.parse(date) : NaN;
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

async function importRange(connectedAccountId: string, from: Date, backfill: boolean) {
  const now = new Date();
  const account = await readMeetingAccount(connectedAccountId);
  const session = await openMcpSessionForAccount('granola', connectedAccountId);
  const day = (date: Date) => date.toISOString().slice(0, 10);
  const listed = parseMeetings(
    'list_meetings',
    await session.call('list_meetings', {
      time_range: 'custom',
      custom_start: day(from),
      custom_end: day(new Date(now.getTime() + DAY_MS)),
    }),
  );
  const skip = backfill ? await storedMeetingIds(connectedAccountId) : new Set<string>();
  const todo = [...new Set(listed.map((m) => m.id))].filter((id) => !skip.has(id));

  for (let i = 0; i < todo.length; i += BATCH_SIZE) {
    const batch = todo.slice(i, i + BATCH_SIZE);
    const details = parseMeetings(
      'get_meetings',
      await session.call('get_meetings', { meeting_ids: batch }),
    );
    for (const meeting of details) {
      await saveMeetingNote(account.workspace_id, connectedAccountId, {
        id: meeting.id,
        title: meeting.title,
        startedAt: startedAt(meeting.date),
        shortSummary: meeting.summary?.slice(0, 500) ?? null,
        summary: meeting.summary,
        transcript: await readTranscript(session, meeting.id),
        organizer: meeting.organizer,
        attendees: meeting.attendees,
        url: meeting.url,
      });
    }
  }
  await markMeetingsSynced(connectedAccountId, now, backfill);
}

export async function syncGranolaAccountMcp(connectedAccountId: string) {
  await importRange(connectedAccountId, new Date(Date.now() - BACKFILL_DAYS * DAY_MS), true);
}

export async function syncGranolaChangesMcp(connectedAccountId: string) {
  const { last_synced_at } = await readMeetingAccount(connectedAccountId);
  const since = last_synced_at ? Date.parse(last_synced_at) : Date.now();
  await importRange(connectedAccountId, new Date(since - POLL_OVERLAP_MS), false);
}
