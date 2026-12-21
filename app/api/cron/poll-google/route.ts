import { pollDueAccounts } from '@/src/server/connectors/pollDueAccounts';
import { cronAuthError } from '@/src/server/http/cronAuth';
import { type NextRequest } from 'next/server';

// The Vercel Hobby limit. Accounts a run doesn't reach are first in line next run.
export const maxDuration = 300;

// The daily Google catch-up: mail a push missed, and calendar changes. Needs
// `Authorization: Bearer $CRON_SECRET`.
async function run(request: NextRequest) {
  const denied = cronAuthError(request);
  if (denied) return denied;
  // Each Google connection is two accounts (mail and calendar), and a
  // catch-up is usually a few calls, so more fit than the default 10.
  return Response.json(await pollDueAccounts('google', { limit: 50 }));
}

export const GET = run;
export const POST = run;
