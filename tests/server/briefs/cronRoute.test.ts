import { POST } from '@/app/api/cron/run-briefs/route';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const call = (token: string) =>
  POST(
    new NextRequest('http://localhost/api/cron/run-briefs', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    }),
  );

describe('POST /api/cron/run-briefs', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('has its own secret, and refuses everything else', async () => {
    vi.stubEnv('CRON_SECRET', 'the-other-crons');
    vi.stubEnv('BRIEFS_CRON_SECRET', 'briefs');
    expect((await call('the-other-crons')).status).toBe(401);
    vi.stubEnv('BRIEFS_CRON_SECRET', '');
    expect((await call('')).status).toBe(500);
  });
});
