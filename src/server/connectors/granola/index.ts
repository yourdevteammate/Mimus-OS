import { deleteConnectedAccount } from '@/src/server/connectors/deleteConnectedAccount';
import { completeGranolaOAuthConnection } from '@/src/server/connectors/granola/connect';
import {
  syncGranolaAccountMcp,
  syncGranolaChangesMcp,
} from '@/src/server/connectors/granola/mcpSync';
import { syncGranolaAccount, syncGranolaChanges } from '@/src/server/connectors/granola/sync';
import {
  deleteGranolaWebhook,
  handleGranolaWebhook,
} from '@/src/server/connectors/granola/webhook';
import { readMeetingAccount } from '@/src/server/connectors/meetingNotes';
import { getMcpAuthUrl, refreshMcpTokens, revokeMcpGrant } from '@/src/server/connectors/mcpOAuth';
import { registerConnector } from '@/src/server/connectors/registry';
import type { Connector } from '@/src/server/connectors/types';

// Connected by OAuth (read through MCP) or by a pasted key (REST API).
const viaOAuth = async (connectedAccountId: string) =>
  (await readMeetingAccount(connectedAccountId)).scopes !== null;

export const granolaConnector: Connector = {
  provider: 'granola',
  capabilities: ['meetings'],
  async getAuthUrl(state, options) {
    if (!options?.codeVerifier) throw new Error('Granola sign-in needs a PKCE code verifier');
    return getMcpAuthUrl('granola', state, options.codeVerifier);
  },
  async handleOAuthCallback({ workspaceId, userId, code, codeVerifier }) {
    if (!codeVerifier) throw new Error('Granola sign-in needs a PKCE code verifier');
    return completeGranolaOAuthConnection({ workspaceId, userId, code, codeVerifier });
  },
  async backfill(connectedAccountId) {
    await ((await viaOAuth(connectedAccountId)) ? syncGranolaAccountMcp : syncGranolaAccount)(
      connectedAccountId,
    );
  },
  handleWebhook: handleGranolaWebhook,
  async poll(connectedAccountId) {
    await ((await viaOAuth(connectedAccountId)) ? syncGranolaChangesMcp : syncGranolaChanges)(
      connectedAccountId,
    );
  },
  // A pasted key doesn't expire; OAuth tokens are refreshed as they're used.
  async refreshToken(connectedAccountId) {
    if (await viaOAuth(connectedAccountId)) await refreshMcpTokens('granola', connectedAccountId);
  },
  async disconnect(connectedAccountId) {
    // Best effort: a revoked key or grant can't clean up after itself, and
    // Granola disables an endpoint that keeps failing. Mimus's copy goes regardless.
    const cleanUp = (await viaOAuth(connectedAccountId))
      ? revokeMcpGrant('granola', connectedAccountId)
      : deleteGranolaWebhook(connectedAccountId);
    await cleanUp.catch((err) =>
      console.error(`Granola disconnect clean-up failed for ${connectedAccountId}`, err),
    );
    await deleteConnectedAccount(connectedAccountId);
  },
};

registerConnector(granolaConnector);
