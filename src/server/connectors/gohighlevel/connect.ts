import { saveApiKeyConnection } from '@/src/server/connectors/apiKeyConnection';
import { ghlGet } from '@/src/server/connectors/gohighlevel/client';
import type { ConnectedAccountRow } from '@/src/server/connectors/types';

// One GHL sub-account (Location) = one connected_accounts row, keyed by the
// Location ID, from a Private Integration Token the user pastes. Private by
// default like every connection; reconnecting keeps the row and its data.
export async function completeGhlKeyConnection(params: {
  workspaceId: string;
  userId: string;
  apiKey: string;
  locationId: string;
}): Promise<ConnectedAccountRow[]> {
  const token = params.apiKey.trim();
  const locationId = params.locationId.trim();
  if (!token) throw new Error('Paste your Go High Level Private Integration token.');
  if (!/^[A-Za-z0-9]{8,64}$/.test(locationId)) {
    throw new Error(
      'That doesn’t look like a Location ID. Copy it from Settings → Business Profile in your GHL sub-account.',
    );
  }

  // Reading the location checks the token, its scope and the ID in one call.
  const location = await ghlGet<{ location?: { name?: string } }>(
    token,
    `/locations/${locationId}`,
  ).catch(() => {
    throw new Error(
      'Go High Level didn’t accept that token for this Location ID. Check both, and that the token has the locations.readonly, opportunities.readonly and contacts.readonly scopes.',
    );
  });

  const row = await saveApiKeyConnection({
    workspaceId: params.workspaceId,
    userId: params.userId,
    provider: 'gohighlevel',
    accountType: 'crm',
    externalAccountId: locationId,
    name: location.location?.name ?? locationId,
    apiKey: token,
  });
  return [row];
}
