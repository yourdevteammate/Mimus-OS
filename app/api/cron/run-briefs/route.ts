import { claimDueBriefs, runBrief } from '@/src/server/briefs/run';
import { cronAuthError } from '@/src/server/http/cronAuth';
import { after, type NextRequest } from 'next/server';

// The Vercel Hobby limit. A run it cuts off is handed out once more.
export const maxDuration = 300;

// shortcut: three reports per five-minute tick; raise it once more owners
// than that share a time.
const REPORTS_PER_RUN = 3;

// Writes the Morning briefs, Midday digests and EOD digests that are due. Called every five
// minutes by Supabase pg_cron (migration 0040), which doesn't wait for the
// work. Needs `Authorization: Bearer $BRIEFS_CRON_SECRET`: its
// own secret, because a copy also lives in Supabase Vault.
export async function POST(request: NextRequest) {
  const denied = cronAuthError(request, 'BRIEFS_CRON_SECRET');
  if (denied) return denied;
  const runs = await claimDueBriefs(REPORTS_PER_RUN);
  after(() => Promise.all(runs.map((run) => runBrief(run))));
  return Response.json({ started: runs.length }, { status: 202 });
}
