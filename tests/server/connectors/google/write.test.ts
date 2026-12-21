import { createServiceClient } from '@/src/db/service';
import {
  createCalendarEvent,
  saveSundayBatch,
  sendReply,
  WriteAccessError,
} from '@/src/server/connectors/write';
import { upsertMessage } from '@/src/server/shared/normalize';
import { google } from 'googleapis';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/src/server/connectors/google/client', () => ({
  getAuthorizedClient: vi.fn(async () => new google.auth.OAuth2()),
}));

const auth = new google.auth.OAuth2();
const messagesApi = Object.getPrototypeOf(google.gmail({ version: 'v1', auth }).users.messages);
const eventsApi = Object.getPrototypeOf(google.calendar({ version: 'v3', auth }).events);

const READ = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/calendar.readonly',
];
const WRITE = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/calendar.events',
];

function decodeRaw(raw: string) {
  const mime = Buffer.from(raw, 'base64url').toString('utf8');
  const [head, body] = mime.split('\r\n\r\n');
  return { head, body: Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8') };
}

describe('Google sending and booking (real local Supabase, Google APIs mocked)', () => {
  const service = createServiceClient();
  const userId = randomUUID();
  let companyId: string;
  let workspaceId: string;
  let emailAccount: string;
  let calendarAccount: string;
  let readOnlyEmailAccount: string;
  let readOnlyCalendarAccount: string;
  let messageId: string;

  beforeAll(async () => {
    await service.auth.admin.createUser({
      id: userId,
      email: `${userId}@example.com`,
      email_confirm: true,
    });
    const { data: company } = await service
      .from('companies')
      .insert({ name: 'Write co' })
      .select('id')
      .single()
      .throwOnError();
    companyId = company!.id;
    const { data: workspace } = await service
      .from('workspaces')
      .insert({ company_id: companyId, name: 'Write ws' })
      .select('id')
      .single()
      .throwOnError();
    workspaceId = workspace!.id;
    await service
      .from('workspace_members')
      .insert({ workspace_id: workspaceId, user_id: userId, role: 'owner' })
      .throwOnError();

    const account = async (accountType: string, scopes: string[], email: string) => {
      const { data } = await service
        .from('connected_accounts')
        .insert({
          workspace_id: workspaceId,
          owner_user_id: userId,
          provider: 'google',
          account_type: accountType,
          external_account_id: email,
          scopes,
        })
        .select('id')
        .single()
        .throwOnError();
      return data!.id as string;
    };
    emailAccount = await account('email', [...READ, ...WRITE], 'founder@example.com');
    calendarAccount = await account('calendar', [...READ, ...WRITE], 'founder@example.com');
    readOnlyEmailAccount = await account('email', READ, 'other@example.com');
    readOnlyCalendarAccount = await account('calendar', READ, 'other@example.com');

    messageId = await upsertMessage(workspaceId, emailAccount, {
      providerMessageId: 'gmail-1',
      threadId: 'thread-1',
      subject: 'Can we meet next week?',
      direction: 'inbound',
      sentAt: '2026-10-12T10:00:00Z',
      raw: {
        payload: {
          headers: [
            { name: 'Message-Id', value: '<abc@mail.example.com>' },
            { name: 'References', value: '<root@mail.example.com>' },
          ],
        },
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await service.from('companies').delete().eq('id', companyId);
    await service.auth.admin.deleteUser(userId);
  });

  it('sends a threaded plain-text reply from the account that received the message', async () => {
    const send = vi
      .spyOn(messagesApi, 'send')
      .mockResolvedValue({ data: { id: 'sent-1' } } as never);

    const result = await sendReply(emailAccount, {
      sourceMessageId: messageId,
      to: ['sam@client.example'],
      subject: 'Re: Can we meet next week? — café',
      body: 'Hi Sam,\n\nTuesday works — 10:00?\n',
    });

    expect(result).toEqual({ providerMessageId: 'sent-1' });
    const request = send.mock.calls[0][0] as {
      userId: string;
      requestBody: { raw: string; threadId: string };
    };
    expect(request.userId).toBe('me');
    expect(request.requestBody.threadId).toBe('thread-1');
    const { head, body } = decodeRaw(request.requestBody.raw);
    expect(head).toContain('From: founder@example.com');
    expect(head).toContain('To: sam@client.example');
    expect(head).toContain('In-Reply-To: <abc@mail.example.com>');
    expect(head).toContain('References: <root@mail.example.com> <abc@mail.example.com>');
    expect(head).toContain(
      `Subject: =?UTF-8?B?${Buffer.from('Re: Can we meet next week? — café').toString('base64')}?=`,
    );
    expect(head).toContain('Content-Type: text/plain; charset="UTF-8"');
    expect(body).toBe('Hi Sam,\n\nTuesday works — 10:00?\n');
  });

  it('refuses to send header injection through the recipient list', async () => {
    const send = vi.spyOn(messagesApi, 'send');
    await expect(
      sendReply(emailAccount, {
        sourceMessageId: messageId,
        to: ['sam@client.example\r\nBcc: everyone@example.com'],
        subject: 'Re: hi',
        body: 'x',
      }),
    ).rejects.toThrow(/recipient/i);
    expect(send).not.toHaveBeenCalled();
  });

  it('creates an event that invites the attendee, with a Meet link, and stores it as busy time', async () => {
    const insert = vi.spyOn(eventsApi, 'insert').mockResolvedValue({
      data: {
        id: 'gcal-new-1',
        summary: 'Founder <> Sam',
        start: { dateTime: '2026-10-20T10:00:00Z' },
        end: { dateTime: '2026-10-20T10:30:00Z' },
        status: 'confirmed',
        attendees: [{ email: 'sam@client.example', responseStatus: 'needsAction' }],
      },
    } as never);

    const result = await createCalendarEvent(calendarAccount, {
      title: 'Founder <> Sam',
      description: 'Booked by Mimus',
      start: '2026-10-20T10:00:00.000Z',
      end: '2026-10-20T10:30:00.000Z',
      attendees: ['sam@client.example'],
      videoLink: true,
    });

    expect(result).toEqual({ providerEventId: 'gcal-new-1' });
    const request = insert.mock.calls[0][0] as Record<string, unknown> & {
      requestBody: Record<string, unknown>;
    };
    expect(request).toMatchObject({
      calendarId: 'primary',
      sendUpdates: 'all',
      conferenceDataVersion: 1,
    });
    expect(request.requestBody).toMatchObject({
      summary: 'Founder <> Sam',
      start: { dateTime: '2026-10-20T10:00:00.000Z' },
      end: { dateTime: '2026-10-20T10:30:00.000Z' },
      attendees: [{ email: 'sam@client.example' }],
      conferenceData: { createRequest: { conferenceSolutionKey: { type: 'hangoutsMeet' } } },
    });

    const { data: stored } = await service
      .from('events')
      .select('title, starts_at')
      .eq('connected_account_id', calendarAccount)
      .eq('provider_event_id', 'gcal-new-1')
      .single()
      .throwOnError();
    expect(stored!.title).toBe('Founder <> Sam');
  });

  it('refuses when the account never allowed sending and booking', async () => {
    const send = vi.spyOn(messagesApi, 'send');
    await expect(
      sendReply(readOnlyEmailAccount, {
        sourceMessageId: messageId,
        to: ['a@b.example'],
        subject: 'x',
        body: 'y',
      }),
    ).rejects.toBeInstanceOf(WriteAccessError);
    expect(send).not.toHaveBeenCalled();
  });

  describe('the Sunday batch event', () => {
    const batch = (lines: string[]) => ({
      sunday: '2026-12-27',
      timeZone: 'America/New_York',
      lines,
    });
    const notFound = Object.assign(new Error('Not Found'), { code: 404, status: 404 });
    const existing = (description: string | null, extra = {}) =>
      vi.spyOn(eventsApi, 'get').mockResolvedValue({
        data: { id: 'x', etag: '"1"', status: 'confirmed', description, ...extra },
      } as never);
    const inserted = () => vi.spyOn(eventsApi, 'insert').mockResolvedValue({ data: {} } as never);
    const patched = () => vi.spyOn(eventsApi, 'patch').mockResolvedValue({ data: {} } as never);
    const descriptionOf = (spy: ReturnType<typeof patched>) =>
      (spy.mock.lastCall![0] as { requestBody: { description: string } }).requestBody.description;

    it('is created once, Sunday 9:30 to 11:00 local, with nobody invited or notified', async () => {
      const get = vi.spyOn(eventsApi, 'get').mockRejectedValue(notFound);
      const insert = inserted();
      const patch = patched();
      await saveSundayBatch(calendarAccount, batch(['IRS: reply <b>now</b>']));

      const request = insert.mock.calls[0][0] as { requestBody: Record<string, unknown> };
      expect(request).toMatchObject({ calendarId: 'primary', sendUpdates: 'none' });
      expect(request.requestBody).toMatchObject({
        summary: 'Sunday batch',
        // A shared calendar must not show colleagues the list.
        visibility: 'private',
        start: { dateTime: '2026-12-27T09:30:00', timeZone: 'America/New_York' },
        end: { dateTime: '2026-12-27T11:00:00', timeZone: 'America/New_York' },
      });
      expect(request.requestBody.attendees).toBeUndefined();
      expect(request.requestBody.description).toContain('IRS: reply &lt;b&gt;now&lt;/b&gt;');
      // Looked up by the id Mimus gave it, never by title.
      const id = request.requestBody.id as string;
      expect(id).toMatch(/^[a-v0-9]{5,1024}$/);
      expect(get.mock.calls[0][0]).toMatchObject({ eventId: id });
      expect(patch).not.toHaveBeenCalled();
    });

    it('rewrites only its own list, so notes around it survive', async () => {
      vi.spyOn(eventsApi, 'get').mockRejectedValue(notFound);
      const insert = inserted();
      await saveSundayBatch(calendarAccount, batch(['Old item']));
      const first = (insert.mock.calls[0][0] as { requestBody: { description: string } })
        .requestBody.description;

      existing(`Call mum<br>${first}<br>Bring receipts`);
      const patch = patched();
      await saveSundayBatch(calendarAccount, batch(['New item']));
      const next = descriptionOf(patch);
      expect(next).toMatch(/^Call mum<br>.*New item.*<br>Bring receipts$/);
      expect(next).not.toContain('Old item');
      expect(patch.mock.calls[0][0]).toMatchObject({ sendUpdates: 'none' });
      // The time is the owner's to move.
      expect(Object.keys((patch.mock.calls[0][0] as { requestBody: object }).requestBody)).toEqual([
        'description',
      ]);
    });

    it('adds the list below the notes when its markers were deleted', async () => {
      existing('Only my notes');
      const patch = patched();
      await saveSundayBatch(calendarAccount, batch(['Item']));
      expect(descriptionOf(patch)).toMatch(/^Only my notes.*Item/);
    });

    it('leaves an event the owner deleted alone, and an unchanged one too', async () => {
      const insert = inserted();
      const patch = patched();
      existing(null, { status: 'cancelled' });
      await saveSundayBatch(calendarAccount, batch(['Item']));
      expect(patch).not.toHaveBeenCalled();

      existing('');
      await saveSundayBatch(calendarAccount, batch(['Item']));
      existing(descriptionOf(patch));
      await saveSundayBatch(calendarAccount, batch(['Item']));
      expect(patch).toHaveBeenCalledTimes(1);
      expect(insert).not.toHaveBeenCalled();
    });

    it('creates nothing for an empty list, but clears an existing one', async () => {
      const get = vi.spyOn(eventsApi, 'get').mockRejectedValue(notFound);
      const insert = inserted();
      await saveSundayBatch(calendarAccount, batch([]));
      expect(insert).not.toHaveBeenCalled();
      get.mockRestore();
      existing('');
      const patch = patched();
      await saveSundayBatch(calendarAccount, batch([]));
      expect(descriptionOf(patch)).toContain('Nothing waiting');
    });

    it('stays inside Google’s 8,192 characters and says what it left out', async () => {
      const notes = 'n'.repeat(3000);
      existing(notes);
      const patch = patched();
      await saveSundayBatch(
        calendarAccount,
        batch(Array.from({ length: 100 }, (_, n) => `${n} ${'x'.repeat(200)}`)),
      );
      const next = descriptionOf(patch);
      expect(next.length).toBeLessThanOrEqual(8192);
      expect(next).toContain(notes);
      expect(next).toMatch(/and \d+ more in Mimus/);
    });

    it('is refused without permission to book', async () => {
      const get = vi.spyOn(eventsApi, 'get');
      await expect(saveSundayBatch(readOnlyCalendarAccount, batch(['x']))).rejects.toBeInstanceOf(
        WriteAccessError,
      );
      expect(get).not.toHaveBeenCalled();
    });
  });
});
