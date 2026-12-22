import { vi } from 'vitest';
import { makeFixtureFactory } from '../stripe/fixtures';

export { makeFixtureFactory };

export const LOCATION_ID = 've9EPM428h8vShlRW1KT';
export const TOKEN = 'pit-test-token';

export function stubGhlEnv() {
  vi.stubEnv('TOKEN_ENCRYPTION_KEY', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
}

// GHL's endpoints are stubbed; everything else (local Supabase) is real.
export function mockGhl(handler: (url: URL, init?: RequestInit) => Response | undefined) {
  const realFetch = globalThis.fetch;
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname === 'services.leadconnectorhq.com') {
      const response = handler(url, init);
      if (!response) throw new Error(`unexpected GHL call: ${url}`);
      return response;
    }
    return realFetch(input, init);
  });
}

// Shapes from GHL's API v3 docs: GET /locations/{id}, GET
// /opportunities/pipelines, GET /opportunities/search.
export const locationResponse = (name = 'Acme Dental') =>
  Response.json({ location: { id: LOCATION_ID, name, timezone: 'America/New_York' } });

export const pipelinesResponse = () =>
  Response.json({
    pipelines: [
      {
        id: 'pipe-1',
        name: 'New patients',
        stages: [
          { id: 'st-booked', name: 'Booked', position: 1 },
          { id: 'st-new', name: 'New lead', position: 0 },
          { id: 'st-won', name: 'Treatment started', position: 2 },
        ],
      },
    ],
  });

export function opportunity(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `Opportunity ${id}`,
    monetaryValue: 1200,
    pipelineId: 'pipe-1',
    pipelineStageId: 'st-new',
    status: 'open',
    assignedTo: 'user-1',
    source: 'Facebook ad',
    lastStageChangeAt: '2026-12-01T10:00:00.000Z',
    lastStatusChangeAt: '2026-12-01T10:00:00.000Z',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    contactId: `contact-${id}`,
    locationId: LOCATION_ID,
    contact: {
      id: `contact-${id}`,
      name: `Contact ${id}`,
      email: `${id}@example.com`,
      phone: '+15555550100',
      tags: ['lead'],
    },
    ...overrides,
  };
}

export const searchResponse = (
  opportunities: unknown[],
  last?: { startAfter: number; id: string },
) =>
  Response.json({
    opportunities,
    meta: {
      total: opportunities.length,
      ...(last ? { startAfter: last.startAfter, startAfterId: last.id } : {}),
    },
  });
