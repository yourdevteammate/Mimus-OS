import { readWebhookSecret } from '@/src/server/connectors/apiKeyConnection';
import { syncFirefliesMeetingMcp } from '@/src/server/connectors/fireflies/mcpSync';
import { syncFirefliesMeeting } from '@/src/server/connectors/fireflies/sync';
import { readMeetingAccount } from '@/src/server/connectors/meetingNotes';
import { createHmac, timingSafeEqual } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function verifyFirefliesSignature(secret: string, header: string | null, rawBody: string) {
  if (!header) return false;
  const expected = Buffer.from(
    `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`,
  );
  const actual = Buffer.from(header);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// Fireflies' payload doesn't say whose meeting it is, so each account's URL
// carries ?account=<id>, and only that account's secret verifies it.
// Unsigned deliveries are refused: the secret is required, not optional.
export async function handleFirefliesWebhook(request: Request): Promise<Response> {
  const accountId = new URL(request.url).searchParams.get('account') ?? '';
  const rawBody = await request.text();
  const secret = UUID.test(accountId) ? await readWebhookSecret(accountId) : null;
  if (
    !secret ||
    !verifyFirefliesSignature(secret, request.headers.get('x-hub-signature'), rawBody)
  ) {
    return new Response('invalid signature', { status: 401 });
  }

  const payload = JSON.parse(rawBody) as { event?: string; meeting_id?: string };
  // meeting.bot_joined has no notes yet; the transcribed/summarized events do.
  if (!payload.meeting_id || payload.event === 'meeting.bot_joined') {
    return new Response(null, { status: 200 });
  }
  // A key that needs reconnecting would only fail again; the poll catches up after.
  const account = await readMeetingAccount(accountId);
  if (account.status !== 'connected') {
    return new Response(null, { status: 200 });
  }
  // Inline: one transcript read fits Fireflies' 30 s window. A failure
  // returns 500, so Fireflies retries.
  await (account.scopes ? syncFirefliesMeetingMcp : syncFirefliesMeeting)(
    accountId,
    payload.meeting_id,
  );
  return new Response(null, { status: 200 });
}
