import { rateLimitWaitMs } from '@/src/server/connectors/gohighlevel/client';
import { describe, expect, it } from 'vitest';

// GHL sends no Retry-After: the X-RateLimit-* headers say which limit was hit.
describe('rateLimitWaitMs', () => {
  it('waits out the 10-second burst window', () => {
    expect(rateLimitWaitMs(new Headers({ 'X-RateLimit-Remaining': '0' }))).toBe(10_000);
    expect(rateLimitWaitMs(new Headers())).toBe(10_000);
  });

  it('gives up when the daily limit is spent, instead of waiting for hours', () => {
    expect(
      rateLimitWaitMs(
        new Headers({ 'X-RateLimit-Daily-Remaining': '0', 'X-RateLimit-Daily-Reset': '3600000' }),
      ),
    ).toBeNull();
  });
});
