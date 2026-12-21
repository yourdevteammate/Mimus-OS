import { createServiceClient } from '@/src/db/service';
import { normalizeCalendarEvent } from '@/src/server/connectors/google/calendar';
import { getAuthorizedClient } from '@/src/server/connectors/google/client';
import type {
  NewCalendarEvent,
  ReplyDraft,
  SendResult,
  SundayBatch,
} from '@/src/server/connectors/types';
import { upsertEvent } from '@/src/server/shared/normalize';
import { google } from 'googleapis';
import { createHash, randomUUID } from 'node:crypto';

interface GmailHeader {
  name?: string;
  value?: string;
}

function header(raw: unknown, name: string): string | undefined {
  const headers = (raw as { payload?: { headers?: GmailHeader[] } } | null)?.payload?.headers;
  return headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value;
}

// RFC 2047 encoded-word, so a subject with non-ASCII characters survives.
function encodeHeader(value: string): string {
  return /^[\x20-\x7e]*$/.test(value)
    ? value
    : `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

function assertSafeHeader(value: string, what: string) {
  if (/[\r\n]/.test(value)) throw new Error(`Invalid ${what}: line breaks are not allowed`);
}

// A plain-text reply in the same Gmail thread, with In-Reply-To and
// References taken from the stored original so mail clients thread it.
export async function sendGoogleReply(
  emailAccountId: string,
  draft: ReplyDraft,
): Promise<SendResult> {
  for (const to of draft.to) assertSafeHeader(to, 'recipient');
  assertSafeHeader(draft.subject, 'subject');

  const supabase = createServiceClient();
  const [{ data: account }, { data: message }] = await Promise.all([
    supabase
      .from('connected_accounts')
      .select('external_account_id')
      .eq('id', emailAccountId)
      .single()
      .throwOnError(),
    supabase
      .from('messages')
      .select('thread_id, raw')
      .eq('id', draft.sourceMessageId)
      .eq('connected_account_id', emailAccountId)
      .single()
      .throwOnError(),
  ]);

  const messageId = header(message!.raw, 'Message-ID');
  const references = [header(message!.raw, 'References'), messageId].filter(Boolean).join(' ');
  const body = Buffer.from(draft.body, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  const mime = [
    `From: ${account!.external_account_id}`,
    `To: ${draft.to.join(', ')}`,
    `Subject: ${encodeHeader(draft.subject)}`,
    ...(messageId ? [`In-Reply-To: ${messageId}`, `References: ${references}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    body,
  ].join('\r\n');

  const gmail = google.gmail({ version: 'v1', auth: await getAuthorizedClient(emailAccountId) });
  const response = await gmail.users.messages.send({
    userId: 'me',
    requestBody: {
      raw: Buffer.from(mime, 'utf8').toString('base64url'),
      threadId: message!.thread_id ?? undefined,
    },
  });
  return { providerMessageId: response.data.id! };
}

// Creates the event on the primary calendar; sendUpdates 'all' makes
// Google email each attendee an invitation. Stored right away so the new
// meeting counts as busy time before the next sync.
export async function createGoogleEvent(
  calendarAccountId: string,
  event: NewCalendarEvent,
): Promise<{ providerEventId: string }> {
  const supabase = createServiceClient();
  const { data: account } = await supabase
    .from('connected_accounts')
    .select('workspace_id')
    .eq('id', calendarAccountId)
    .single()
    .throwOnError();

  const calendar = google.calendar({
    version: 'v3',
    auth: await getAuthorizedClient(calendarAccountId),
  });
  const response = await calendar.events.insert({
    calendarId: 'primary',
    sendUpdates: 'all',
    conferenceDataVersion: event.videoLink ? 1 : 0,
    requestBody: {
      summary: event.title,
      description: event.description,
      start: { dateTime: event.start },
      end: { dateTime: event.end },
      attendees: event.attendees.map((email) => ({ email })),
      ...(event.videoLink
        ? {
            conferenceData: {
              createRequest: {
                requestId: randomUUID(),
                conferenceSolutionKey: { type: 'hangoutsMeet' },
              },
            },
          }
        : {}),
    },
  });

  await upsertEvent(
    account!.workspace_id,
    calendarAccountId,
    normalizeCalendarEvent(response.data, 'primary'),
  );
  return { providerEventId: response.data.id! };
}

const LIST_START = '--- List kept by Mimus ---';
const LIST_END = '--- End of the Mimus list. Notes outside it are kept ---';
// Google's limit on an event description.
const MAX_DESCRIPTION = 8192;

// Google shows descriptions as HTML, and item text comes from email.
const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// As many lines as fit in `room` characters, saying how many didn't.
function sundayList(lines: string[], room: number): string {
  const items = lines.map((line) => `• ${escapeHtml(line)}`);
  for (let shown = items.length; shown >= 0; shown--) {
    const more = items.length - shown;
    const list = [
      LIST_START,
      ...(items.length ? items.slice(0, shown) : ['Nothing waiting.']),
      ...(more ? [`…and ${more} more in Mimus`] : []),
      LIST_END,
    ].join('<br>');
    if (list.length <= room) return list;
  }
  throw new Error('The Sunday batch event has no room left for the list');
}

// Only the text between the markers is Mimus's to rewrite.
function withSundayList(description: string, lines: string[]): string {
  const end = description.lastIndexOf(LIST_END);
  const start = end < 0 ? -1 : description.lastIndexOf(LIST_START, end);
  const before = start < 0 ? description && `${description}<br><br>` : description.slice(0, start);
  const after = start < 0 ? '' : description.slice(end + LIST_END.length);
  return before + sundayList(lines, MAX_DESCRIPTION - before.length - after.length) + after;
}

// The event's id is worked out from the account and the date, so Mimus can
// only ever find an event it made, and two runs can't make two of them.
export async function saveGoogleSundayBatch(
  calendarAccountId: string,
  { sunday, timeZone, lines }: SundayBatch,
): Promise<void> {
  const { events } = google.calendar({
    version: 'v3',
    auth: await getAuthorizedClient(calendarAccountId),
  });
  const target = {
    calendarId: 'primary',
    eventId: `mimus${createHash('sha256').update(`${calendarAccountId}:${sunday}`).digest('hex')}`,
  };
  const existing = await events.get(target).then(
    (response) => response.data,
    (err) => {
      if (Number(err?.code) === 404) return null;
      throw err;
    },
  );

  if (!existing) {
    if (!lines.length) return;
    await events.insert({
      calendarId: target.calendarId,
      sendUpdates: 'none',
      requestBody: {
        id: target.eventId,
        summary: 'Sunday batch',
        // It quotes private mail, and calendars are often shared with a team.
        visibility: 'private',
        description: withSundayList('', lines),
        start: { dateTime: `${sunday}T09:30:00`, timeZone },
        end: { dateTime: `${sunday}T11:00:00`, timeZone },
      },
    });
    return;
  }
  // The owner deleted it: don't bring it back.
  if (existing.status === 'cancelled') return;
  const current = existing.description ?? '';
  const description = withSundayList(current, lines);
  if (description === current) return;
  await events.patch(
    { ...target, sendUpdates: 'none', requestBody: { description } },
    // Fails rather than overwrite a note added since the read above.
    { headers: { 'If-Match': existing.etag ?? '*' } },
  );
}
