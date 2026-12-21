import { createServiceClient } from '@/src/db/service';
import { pollGoogleAccount } from '@/src/server/connectors/google/poll';
import { bufferToPgBytea, encryptToken } from '@/src/server/crypto/tokenVault';
import { google } from 'googleapis';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const auth = new google.auth.OAuth2();
const calendar = google.calendar({ version: 'v3', auth });
const gmail = google.gmail({ version: 'v1', auth });
const eventsApi = Object.getPrototypeOf(calendar.events);
const calendarListApi = Object.getPrototypeOf(calendar.calendarList);
const usersApi = Object.getPrototypeOf(gmail.users);
const historyApi = Object.getPrototypeOf(gmail.users.history);
const messagesApi = Object.getPrototypeOf(gmail.users.messages);

const NOW = new Date('2026-12-21T15:00:00Z');

describe('pollGoogleAccount', () => {
  const supabase = createServiceClient();
  const createdUserIds: string[] = [];

  beforeEach(() => {
    vi.stubEnv('TOKEN_ENCRYPTION_KEY', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
    vi.stubEnv('GOOGLE_OAUTH_CLIENT_ID', 'test-client-id');
    vi.stubEnv('GOOGLE_OAUTH_CLIENT_SECRET', 'test-client-secret');
    vi.stubEnv('GOOGLE_OAUTH_REDIRECT_URI', 'http://localhost:3000/api/connectors/google/callback');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await Promise.all(createdUserIds.map((id) => supabase.auth.admin.deleteUser(id)));
    createdUserIds.length = 0;
  });

  async function makeAccount(accountType: 'email' | 'calendar', syncCursor: string | null = null) {
    const { data: company } = await supabase
      .from('companies')
      .insert({ name: 'Google poll co' })
      .select('id')
      .single()
      .throwOnError();
    const { data: workspace } = await supabase
      .from('workspaces')
      .insert({ company_id: company!.id, name: 'Google poll ws' })
      .select('id')
      .single()
      .throwOnError();
    const userId = randomUUID();
    const { error } = await supabase.auth.admin.createUser({
      id: userId,
      email: `google-poll-${userId}@example.com`,
      email_confirm: true,
    });
    if (error) throw error;
    createdUserIds.push(userId);
    const { data: account } = await supabase
      .from('connected_accounts')
      .insert({
        workspace_id: workspace!.id,
        owner_user_id: userId,
        provider: 'google',
        account_type: accountType,
        external_account_id: `poll-${userId}@example.com`,
        sync_cursor: syncCursor,
      })
      .select('id')
      .single()
      .throwOnError();
    const { ciphertext: access, keyVersion } = await encryptToken('access-123');
    const { ciphertext: refresh } = await encryptToken('refresh-123');
    await supabase
      .from('connected_account_secrets')
      .insert({
        connected_account_id: account!.id,
        encrypted_access_token: bufferToPgBytea(access),
        encrypted_refresh_token: bufferToPgBytea(refresh),
        key_version: keyVersion,
      })
      .throwOnError();
    return account!.id as string;
  }

  async function storedEvents(accountId: string) {
    const { data } = await supabase
      .from('events')
      .select('provider_event_id, title, starts_at, ends_at, status, calendar_id')
      .eq('connected_account_id', accountId)
      .order('provider_event_id')
      .throwOnError();
    return data!;
  }

  async function lastSynced(accountId: string) {
    const { data } = await supabase
      .from('connected_accounts')
      .select('last_synced_at, sync_cursor')
      .eq('id', accountId)
      .single()
      .throwOnError();
    return data!;
  }

  const event = (id: string, hour: number, extra = {}) => ({
    id,
    summary: `Meeting ${id}`,
    status: 'confirmed',
    start: { dateTime: `2026-12-22T${hour}:00:00Z` },
    end: { dateTime: `2026-12-22T${hour + 1}:00:00Z` },
    ...extra,
  });

  it('picks up moved and cancelled meetings on every calendar the user owns', async () => {
    const accountId = await makeAccount('calendar');
    const listCalendars = vi.spyOn(calendarListApi, 'list').mockResolvedValue({
      data: { items: [{ id: 'me@example.com', primary: true }, { id: 'health@group' }] },
    } as never);
    const list = vi.spyOn(eventsApi, 'list');
    list
      .mockResolvedValueOnce({ data: { items: [event('a', 10), event('b', 12)] } } as never)
      .mockResolvedValueOnce({ data: { items: [event('h', 14)] } } as never);
    await pollGoogleAccount(accountId, NOW);
    expect((await storedEvents(accountId)).map((e) => e.provider_event_id)).toEqual([
      'a',
      'b',
      'h',
    ]);

    // A deleted instance can come back as a bare tombstone: id and status only.
    list
      .mockResolvedValueOnce({
        data: { items: [event('a', 16), { id: 'b', status: 'cancelled' }] },
      } as never)
      .mockResolvedValueOnce({ data: { items: [event('h', 14)] } } as never);
    await pollGoogleAccount(accountId, NOW);

    const [a, b, h] = await storedEvents(accountId);
    expect(new Date(a.starts_at).toISOString()).toBe('2026-12-22T16:00:00.000Z');
    expect(b.status).toBe('cancelled');
    expect(h.calendar_id).toBe('health@group');
    expect(a.calendar_id).toBe('primary');
    // Only calendars the user owns: a colleague's shared calendar isn't their day.
    expect(listCalendars).toHaveBeenCalledWith(expect.objectContaining({ minAccessRole: 'owner' }));
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({
        showDeleted: true,
        singleEvents: true,
        timeMin: '2026-12-20T15:00:00.000Z',
        timeMax: '2027-02-19T15:00:00.000Z',
      }),
    );
    expect((await lastSynced(accountId)).last_synced_at).not.toBeNull();
  });

  it('follows a meeting moved beyond the window, and drops one that is gone', async () => {
    const accountId = await makeAccount('calendar');
    vi.spyOn(calendarListApi, 'list').mockResolvedValue({
      data: { items: [{ id: 'me@example.com', primary: true }] },
    } as never);
    const list = vi
      .spyOn(eventsApi, 'list')
      .mockResolvedValueOnce({ data: { items: [event('a', 10), event('b', 12)] } } as never);
    await pollGoogleAccount(accountId, NOW);

    list.mockResolvedValueOnce({ data: { items: [] } } as never);
    vi.spyOn(eventsApi, 'get').mockImplementation(async (params) => {
      if ((params as { eventId: string }).eventId === 'b')
        throw Object.assign(new Error('gone'), { status: 404 });
      return {
        data: event('a', 10, {
          start: { dateTime: '2027-06-01T10:00:00Z' },
          end: { dateTime: '2027-06-01T11:00:00Z' },
        }),
      };
    });
    await pollGoogleAccount(accountId, NOW);

    const [a, b] = await storedEvents(accountId);
    expect(new Date(a.starts_at).toISOString()).toBe('2027-06-01T10:00:00.000Z');
    expect(b.status).toBe('cancelled');
  });

  it('ignores a tombstone for an event it never stored', async () => {
    const accountId = await makeAccount('calendar');
    vi.spyOn(calendarListApi, 'list').mockResolvedValue({
      data: { items: [{ id: 'me@example.com', primary: true }] },
    } as never);
    vi.spyOn(eventsApi, 'list').mockResolvedValue({
      data: { items: [{ id: 'gone', status: 'cancelled' }] },
    } as never);
    await pollGoogleAccount(accountId, NOW);
    expect(await storedEvents(accountId)).toEqual([]);
  });

  it('fetches mail since the stored cursor, up to the mailbox’s current point', async () => {
    const accountId = await makeAccount('email', '100');
    vi.spyOn(usersApi, 'getProfile').mockResolvedValue({ data: { historyId: '200' } } as never);
    const history = vi.spyOn(historyApi, 'list').mockResolvedValue({
      data: { history: [{ messagesAdded: [{ message: { id: 'm1' } }] }] },
    } as never);
    vi.spyOn(messagesApi, 'get').mockResolvedValue({
      data: {
        id: 'm1',
        threadId: 't1',
        internalDate: '1766300000000',
        labelIds: ['SENT'],
        payload: { headers: [{ name: 'Subject', value: 'My reply' }] },
      },
    } as never);

    await pollGoogleAccount(accountId, NOW);

    expect(history).toHaveBeenCalledWith(expect.objectContaining({ startHistoryId: '100' }));
    const { data } = await supabase
      .from('messages')
      .select('subject, direction')
      .eq('connected_account_id', accountId)
      .throwOnError();
    expect(data).toEqual([{ subject: 'My reply', direction: 'outbound' }]);
    const account = await lastSynced(accountId);
    expect(account.sync_cursor).toBe('200');
    expect(account.last_synced_at).not.toBeNull();
  });

  it('imports recent mail when there is no cursor yet, instead of skipping it', async () => {
    const accountId = await makeAccount('email');
    vi.spyOn(usersApi, 'getProfile').mockResolvedValue({ data: { historyId: '200' } } as never);
    const threads = vi
      .spyOn(Object.getPrototypeOf(gmail.users.threads), 'list')
      .mockResolvedValue({ data: { threads: [] } } as never);

    await pollGoogleAccount(accountId, NOW);

    expect(threads).toHaveBeenCalled();
    expect((await lastSynced(accountId)).sync_cursor).toBe('200');
  });

  it('leaves last_synced_at alone when Google fails', async () => {
    const accountId = await makeAccount('calendar');
    vi.spyOn(calendarListApi, 'list').mockRejectedValue(new Error('boom'));
    await expect(pollGoogleAccount(accountId, NOW)).rejects.toThrow('boom');
    expect((await lastSynced(accountId)).last_synced_at).toBeNull();
  });
});
