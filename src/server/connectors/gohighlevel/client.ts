// Read-only HighLevel (Go High Level) API v3 calls with a sub-account
// Private Integration Token. Only GETs: Mimus never writes to GHL.
const BASE_URL = 'https://services.leadconnectorhq.com';
// The v3 endpoint pages ask for "v3"; older examples show 2021-07-28.
const API_VERSION = 'v3';
const MAX_RETRIES = 3;

// A token GHL refuses (revoked, rotated away, or missing a scope). The code
// is in authErrors' REVOKED_CODES, so the poll flags needs_reauth.
export class GhlAuthError extends Error {
  code = 'ghl_unauthorized';
  constructor(status: number) {
    super(`GHL refused the token (HTTP ${status})`);
    this.name = 'GhlAuthError';
  }
}

// GHL sends no Retry-After. Burst windows are 10 s; a spent daily limit
// resets hours later, so the caller gives up and the next poll carries on.
export function rateLimitWaitMs(headers: Headers): number | null {
  if (headers.get('X-RateLimit-Daily-Remaining') === '0') return null;
  return 10_000;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function ghlGet<T>(
  token: string,
  path: string,
  params: Record<string, string> = {},
): Promise<T> {
  const url = new URL(path, BASE_URL);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);

  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Version: API_VERSION,
        Accept: 'application/json',
      },
    });
    if (response.ok) return (await response.json()) as T;
    if (response.status === 401 || response.status === 403) throw new GhlAuthError(response.status);
    const wait = response.status === 429 ? rateLimitWaitMs(response.headers) : null;
    if (wait === null || attempt >= MAX_RETRIES) {
      throw new Error(`GHL ${url.pathname} failed with HTTP ${response.status}`);
    }
    await sleep(wait);
  }
}
