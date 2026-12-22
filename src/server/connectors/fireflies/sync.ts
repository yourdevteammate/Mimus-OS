import { firefliesQueryForAccount } from '@/src/server/connectors/fireflies/client';
import {
  BACKFILL_DAYS,
  markMeetingsSynced,
  readMeetingAccount,
  saveMeetingNote,
  type MeetingNote,
} from '@/src/server/connectors/meetingNotes';

const PAGE_SIZE = 50; // Fireflies' maximum
// Fireflies can't list by "updated since", so a poll re-reads the last two
// days: that catches summaries that finish after the meeting was first seen.
export const POLL_OVERLAP_MS = 2 * 24 * 60 * 60 * 1000;

const FIELDS = `
  id title dateString organizer_email transcript_url
  meeting_attendees { displayName email name }
  summary { overview short_summary action_items }
  sentences { speaker_name text }
`;

export interface Transcript {
  id: string;
  title: string | null;
  dateString: string | null;
  organizer_email: string | null;
  transcript_url: string | null;
  meeting_attendees:
    { displayName: string | null; email: string | null; name: string | null }[] | null;
  summary: {
    overview: string | null;
    short_summary: string | null;
    action_items: string | null;
  } | null;
  sentences: { speaker_name: string | null; text: string }[] | null;
}

export function toMeetingNote(t: Transcript): MeetingNote {
  const summary = [
    t.summary?.overview?.trim() && `Summary\n${t.summary.overview.trim()}`,
    t.summary?.action_items?.trim() && `Action items\n${t.summary.action_items.trim()}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  return {
    id: t.id,
    title: t.title,
    startedAt: t.dateString,
    shortSummary: t.summary?.short_summary ?? null,
    summary: summary || null,
    transcript: (t.sentences ?? []).map((s) => ({ speaker: s.speaker_name, text: s.text })),
    organizer: t.organizer_email ? { email: t.organizer_email } : undefined,
    attendees: (t.meeting_attendees ?? []).map((a) => ({
      email: a.email ?? undefined,
      displayName: a.displayName ?? a.name ?? undefined,
    })),
    url: t.transcript_url,
  };
}

async function importSince(connectedAccountId: string, from: Date, backfill: boolean) {
  const now = new Date();
  const account = await readMeetingAccount(connectedAccountId);
  for (let skip = 0; ; skip += PAGE_SIZE) {
    // mine: only meetings the key's owner hosted or joined, never teammates'.
    const { transcripts } = await firefliesQueryForAccount<{ transcripts: Transcript[] }>(
      connectedAccountId,
      `query Transcripts($fromDate: DateTime, $limit: Int, $skip: Int, $mine: Boolean) {
        transcripts(fromDate: $fromDate, limit: $limit, skip: $skip, mine: $mine) { ${FIELDS} }
      }`,
      { fromDate: from.toISOString(), limit: PAGE_SIZE, skip, mine: true },
    );
    for (const t of transcripts) {
      await saveMeetingNote(account.workspace_id, connectedAccountId, toMeetingNote(t));
    }
    if (transcripts.length < PAGE_SIZE) break;
  }
  await markMeetingsSynced(connectedAccountId, now, backfill);
}

// The first import: the last 90 days. Idempotent, so resume-backfills can rerun it.
export async function syncFirefliesAccount(connectedAccountId: string) {
  const from = new Date(Date.now() - BACKFILL_DAYS * 24 * 60 * 60 * 1000);
  await importSince(connectedAccountId, from, true);
}

export async function syncFirefliesChanges(connectedAccountId: string) {
  const { last_synced_at } = await readMeetingAccount(connectedAccountId);
  const since = last_synced_at ? Date.parse(last_synced_at) : Date.now();
  await importSince(connectedAccountId, new Date(since - POLL_OVERLAP_MS), false);
}

export async function syncFirefliesMeeting(connectedAccountId: string, meetingId: string) {
  const account = await readMeetingAccount(connectedAccountId);
  const { transcript } = await firefliesQueryForAccount<{ transcript: Transcript | null }>(
    connectedAccountId,
    `query Transcript($id: String!) { transcript(id: $id) { ${FIELDS} } }`,
    { id: meetingId },
  );
  if (transcript) {
    await saveMeetingNote(account.workspace_id, connectedAccountId, toMeetingNote(transcript));
  }
}
