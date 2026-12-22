import { deleteConnectedAccount } from '@/src/server/connectors/deleteConnectedAccount';
import { syncGhlAccount } from '@/src/server/connectors/gohighlevel/sync';
import { registerConnector } from '@/src/server/connectors/registry';
import type { Connector } from '@/src/server/connectors/types';

// Connected with a pasted Private Integration token only, for now. The
// Marketplace OAuth app and its webhooks come later; until then the daily
// poll reads each location's whole pipeline.
const noOAuth = async (): Promise<never> => {
  throw new Error('Go High Level connects with a Private Integration token, not OAuth');
};

export const goHighLevelConnector: Connector = {
  provider: 'gohighlevel',
  capabilities: ['crm'],
  getAuthUrl: noOAuth,
  handleOAuthCallback: noOAuth,
  backfill: syncGhlAccount,
  async handleWebhook() {
    return new Response('not found', { status: 404 });
  },
  poll: syncGhlAccount,
  // A pasted token doesn't expire; GHL refusing it marks needs_reauth.
  async refreshToken() {},
  // A token can't revoke itself: this deletes Mimus's copy (rows cascade),
  // and the connections page tells the owner to delete the token in GHL.
  async disconnect(connectedAccountId) {
    await deleteConnectedAccount(connectedAccountId);
  },
};

registerConnector(goHighLevelConnector);
