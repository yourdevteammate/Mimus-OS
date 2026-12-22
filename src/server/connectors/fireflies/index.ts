import { deleteConnectedAccount } from '@/src/server/connectors/deleteConnectedAccount';
import { completeFirefliesOAuthConnection } from '@/src/server/connectors/fireflies/connect';
import {
  syncFirefliesAccountMcp,
  syncFirefliesChangesMcp,
} from '@/src/server/connectors/fireflies/mcpSync';
import { syncFirefliesAccount, syncFirefliesChanges } from '@/src/server/connectors/fireflies/sync';
import { handleFirefliesWebhook } from '@/src/server/connectors/fireflies/webhook';
import { readMeetingAccount } from '@/src/server/connectors/meetingNotes';
import { getMcpAuthUrl, refreshMcpTokens, revokeMcpGrant } from '@/src/server/connectors/mcpOAuth';
import { registerConnector } from '@/src/server/connectors/registry';
import type { Connector } from '@/src/server/connectors/types';

// Connected by OAuth (read through MCP) or by a pasted key (GraphQL API).
const viaOAuth = async (connectedAccountId: string) =>
  (await readMeetingAccount(connectedAccountId)).scopes !== null;

export const firefliesConnector: Connector = {
  provider: 'fireflies',
  capabilities: ['meetings'],
  async getAuthUrl(state, options) {
    if (!options?.codeVerifier) throw new Error('Fireflies sign-in needs a PKCE code verifier');
    return getMcpAuthUrl('fireflies', state, options.codeVerifier);
  },
  async handleOAuthCallback({ workspaceId, userId, code, codeVerifier }) {
    if (!codeVerifier) throw new Error('Fireflies sign-in needs a PKCE code verifier');
    return completeFirefliesOAuthConnection({ workspaceId, userId, code, codeVerifier });
  },
  async backfill(connectedAccountId) {
    await ((await viaOAuth(connectedAccountId)) ? syncFirefliesAccountMcp : syncFirefliesAccount)(
      connectedAccountId,
    );
  },
  handleWebhook: handleFirefliesWebhook,
  async poll(connectedAccountId) {
    await ((await viaOAuth(connectedAccountId)) ? syncFirefliesChangesMcp : syncFirefliesChanges)(
      connectedAccountId,
    );
  },
  // A pasted key doesn't expire; OAuth tokens are refreshed as they're used.
  async refreshToken(connectedAccountId) {
    if (await viaOAuth(connectedAccountId)) await refreshMcpTokens('fireflies', connectedAccountId);
  },
  // A pasted key has no revoke call: the connections page tells the owner
  // to delete the key and webhook in Fireflies too.
  async disconnect(connectedAccountId) {
    if (await viaOAuth(connectedAccountId)) {
      await revokeMcpGrant('fireflies', connectedAccountId).catch((err) =>
        console.error(`Fireflies revoke failed for ${connectedAccountId}`, err),
      );
    }
    await deleteConnectedAccount(connectedAccountId);
  },
};

registerConnector(firefliesConnector);
