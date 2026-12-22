import { completeGhlKeyConnection } from '@/src/server/connectors/gohighlevel/connect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LOCATION_ID,
  locationResponse,
  makeFixtureFactory,
  mockGhl,
  stubGhlEnv,
  TOKEN,
} from './fixtures';

describe('completeGhlKeyConnection', () => {
  const fx = makeFixtureFactory();
  let calls: { path: string; headers: Headers }[];
  beforeEach(() => {
    stubGhlEnv();
    calls = [];
    mockGhl((url, init) => {
      const headers = new Headers(init?.headers);
      calls.push({ path: url.pathname, headers });
      if (url.pathname === `/locations/${LOCATION_ID}`) {
        return headers.get('authorization') === `Bearer ${TOKEN}`
          ? locationResponse()
          : Response.json({ statusCode: 401, message: 'Invalid JWT' }, { status: 401 });
      }
    });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  it('stores a pasted token, encrypted, as a private CRM connection named after the location', async () => {
    const { workspaceId, userId } = await fx.makeWorkspaceUser();

    const [row] = await completeGhlKeyConnection({
      workspaceId,
      userId,
      apiKey: ` ${TOKEN} `,
      locationId: ` ${LOCATION_ID} `,
    });

    expect(row).toMatchObject({
      provider: 'gohighlevel',
      account_type: 'crm',
      visibility: 'private',
      external_account_id: LOCATION_ID,
      provider_team_name: 'Acme Dental',
      status: 'connected',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(calls[0].headers.get('version')).toBe('v3');
    const { data: secret } = await fx.supabase
      .from('connected_account_secrets')
      .select('encrypted_access_token, encrypted_refresh_token')
      .eq('connected_account_id', row.id)
      .single()
      .throwOnError();
    expect(secret!.encrypted_access_token).not.toContain(TOKEN);
    expect(secret!.encrypted_refresh_token).toBeNull();
  });

  it('rejects a token GHL refuses, and saves nothing', async () => {
    const { workspaceId, userId } = await fx.makeWorkspaceUser();

    await expect(
      completeGhlKeyConnection({
        workspaceId,
        userId,
        apiKey: 'pit-wrong',
        locationId: LOCATION_ID,
      }),
    ).rejects.toThrow(/locations\.readonly/);

    const { count } = await fx.supabase
      .from('connected_accounts')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId);
    expect(count).toBe(0);
  });

  it('rejects a malformed Location ID before calling GHL', async () => {
    const { workspaceId, userId } = await fx.makeWorkspaceUser();
    await expect(
      completeGhlKeyConnection({ workspaceId, userId, apiKey: TOKEN, locationId: 'not/an id' }),
    ).rejects.toThrow(/Location ID/);
    await expect(
      completeGhlKeyConnection({ workspaceId, userId, apiKey: ' ', locationId: LOCATION_ID }),
    ).rejects.toThrow(/token/);
    expect(calls).toHaveLength(0);
  });

  it('reconnecting the same location keeps its row and visibility', async () => {
    const { workspaceId, userId } = await fx.makeWorkspaceUser();
    const [first] = await completeGhlKeyConnection({
      workspaceId,
      userId,
      apiKey: TOKEN,
      locationId: LOCATION_ID,
    });
    await fx.supabase
      .from('connected_accounts')
      .update({ visibility: 'company', status: 'needs_reauth' })
      .eq('id', first.id)
      .throwOnError();

    const [second] = await completeGhlKeyConnection({
      workspaceId,
      userId,
      apiKey: TOKEN,
      locationId: LOCATION_ID,
    });

    expect(second.id).toBe(first.id);
    expect(second).toMatchObject({ visibility: 'company', status: 'connected' });
  });
});
