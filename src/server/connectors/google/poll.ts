import { createServiceClient } from '@/src/db/service';
import { backfillGoogleAccount } from '@/src/server/connectors/google/backfill';
import { normalizeCalendarEvent } from '@/src/server/connectors/google/calendar';
import { getAuthorizedClient } from '@/src/server/connectors/google/client';
import { withGoogleRateLimitRetry } from '@/src/server/connectors/google/retry';
import { syncGmailHistory } from '@/src/server/connectors/google/webhook';
import { upsertEvent } from '@/src/server/shared/normalize';
import { google, type calendar_v3 } from 'googleapis';

const DAY_MS = 24 * 60 * 60 * 1000;
const DAYS_AHEAD = 60;

interface StoredEvent {
  id: string;
  provider_event_id: string;
  calendar_id: string | null;
  etag: string | null;
}

// Catches an account up on demand: mail since the stored cursor, or the
// calendar from yesterday to 60 days out. Calendar has no push channel, so
// this is the only thing that notices a moved or cancelled meeting.
export async function pollGoogleAccount(
  connectedAccountId: string,
  now: Date = new Date(),
): Promise<void> {
  const supabase = createServiceClient();
  const { data: account } = await supabase
    .from('connected_accounts')
    .select('workspace_id, account_type, sync_cursor')
    .eq('id', connectedAccountId)
    .single()
    .throwOnError();
  const workspaceId = account!.workspace_id as string;

  if (account!.account_type === 'email') {
    await pollGmail(connectedAccountId, workspaceId, account!.sync_cursor as string | null);
  } else {
    await pollCalendar(connectedAccountId, workspaceId, now);
  }

  await supabase
    .from('connected_accounts')
    .update({ last_synced_at: now.toISOString() })
    .eq('id', connectedAccountId)
    .throwOnError();
}

async function pollGmail(connectedAccountId: string, workspaceId: string, cursor: string | null) {
  const gmail = google.gmail({
    version: 'v1',
    auth: await getAuthorizedClient(connectedAccountId),
  });
  // Read before any import, so mail arriving meanwhile is after the cursor.
  const { data } = await withGoogleRateLimitRetry(() => gmail.users.getProfile({ userId: 'me' }));
  if (!data.historyId) throw new Error('Gmail profile has no historyId');
  // Without a cursor there's nothing to diff from. The import skips threads
  // it already has, so rerunning it fills the gap since it last ran.
  if (!cursor) await backfillGoogleAccount(connectedAccountId);
  await syncGmailHistory(connectedAccountId, workspaceId, data.historyId);
}

async function pollCalendar(connectedAccountId: string, workspaceId: string, now: Date) {
  const supabase = createServiceClient();
  const calendar = google.calendar({
    version: 'v3',
    auth: await getAuthorizedClient(connectedAccountId),
  });
  const timeMin = new Date(now.getTime() - DAY_MS).toISOString();
  const timeMax = new Date(now.getTime() + DAYS_AHEAD * DAY_MS).toISOString();

  // Calendars the user owns. Ones merely shared with them would put other
  // people's meetings into their day.
  const { data: calendars } = await withGoogleRateLimitRetry(() =>
    calendar.calendarList.list({ minAccessRole: 'owner', maxResults: 250 }),
  );

  const fetched: { event: calendar_v3.Schema$Event; calendarId: string }[] = [];
  for (const entry of calendars.items ?? []) {
    if (!entry.id) continue;
    const calendarId = entry.primary ? 'primary' : entry.id;
    let pageToken: string | undefined;
    do {
      const { data } = await withGoogleRateLimitRetry(() =>
        calendar.events.list({
          calendarId,
          timeMin,
          timeMax,
          singleEvents: true,
          showDeleted: true,
          maxResults: 2500,
          pageToken,
        }),
      );
      for (const event of data.items ?? []) if (event.id) fetched.push({ event, calendarId });
      pageToken = data.nextPageToken ?? undefined;
    } while (pageToken);
  }

  const inWindow = await storedEvents(connectedAccountId, timeMin, timeMax);
  const seen = new Set(fetched.map(({ event }) => event.id!));

  // Stored inside the window but no longer listed there: moved out of it.
  for (const row of inWindow.values()) {
    if (seen.has(row.provider_event_id)) continue;
    const calendarId = row.calendar_id ?? 'primary';
    try {
      const { data } = await withGoogleRateLimitRetry(() =>
        calendar.events.get({ calendarId, eventId: row.provider_event_id }),
      );
      fetched.push({ event: { ...data, id: row.provider_event_id }, calendarId });
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status !== 404 && status !== 410) throw err;
      fetched.push({
        event: { id: row.provider_event_id, status: 'cancelled' },
        calendarId,
      });
    }
  }

  for (const { event, calendarId } of fetched) {
    if (event.status === 'cancelled') {
      // A tombstone may carry no times, so only the stored row's status changes.
      await supabase
        .from('events')
        .update({ status: 'cancelled', updated_at: new Date().toISOString() })
        .eq('connected_account_id', connectedAccountId)
        .eq('provider_event_id', event.id!)
        .throwOnError();
      continue;
    }
    if (event.etag && inWindow.get(event.id!)?.etag === event.etag) continue;
    await upsertEvent(workspaceId, connectedAccountId, normalizeCalendarEvent(event, calendarId));
  }
}

async function storedEvents(connectedAccountId: string, from: string, to: string) {
  const PAGE = 1000;
  const stored = new Map<string, StoredEvent>();
  for (let offset = 0; ; offset += PAGE) {
    const { data } = await createServiceClient()
      .from('events')
      .select('id, provider_event_id, calendar_id, etag:raw->>etag')
      .eq('connected_account_id', connectedAccountId)
      .or('status.is.null,status.neq.cancelled')
      .gt('ends_at', from)
      .lt('starts_at', to)
      .order('id')
      .range(offset, offset + PAGE - 1)
      .returns<StoredEvent[]>()
      .throwOnError();
    for (const row of data ?? []) stored.set(row.provider_event_id, row);
    if ((data ?? []).length < PAGE) return stored;
  }
}
