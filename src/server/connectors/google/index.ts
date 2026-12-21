import { backfillGoogleAccount } from '@/src/server/connectors/google/backfill';
import { completeGoogleConnection } from '@/src/server/connectors/google/connect';
import { disconnectGoogleAccount } from '@/src/server/connectors/google/disconnect';
import { getAuthUrl, refreshAndStoreTokens } from '@/src/server/connectors/google/oauth';
import { pollGoogleAccount } from '@/src/server/connectors/google/poll';
import { handleGooglePubSubPush } from '@/src/server/connectors/google/webhook';
import { getGoogleBusy } from '@/src/server/connectors/google/freeBusy';
import {
  createGoogleEvent,
  saveGoogleSundayBatch,
  sendGoogleReply,
} from '@/src/server/connectors/google/write';
import { registerConnector } from '@/src/server/connectors/registry';
import type { Connector } from '@/src/server/connectors/types';

export const googleConnector: Connector = {
  provider: 'google',
  capabilities: ['email', 'calendar'],
  getAuthUrl,
  async handleOAuthCallback(params) {
    return completeGoogleConnection({
      workspaceId: params.workspaceId,
      userId: params.userId,
      code: params.code,
    });
  },
  async backfill(connectedAccountId) {
    await backfillGoogleAccount(connectedAccountId);
  },
  async handleWebhook(req) {
    return handleGooglePubSubPush(req);
  },
  async poll(connectedAccountId) {
    await pollGoogleAccount(connectedAccountId);
  },
  getBusy: getGoogleBusy,
  sendReply: sendGoogleReply,
  createEvent: createGoogleEvent,
  saveSundayBatch: saveGoogleSundayBatch,
  async refreshToken(connectedAccountId) {
    await refreshAndStoreTokens(connectedAccountId);
  },
  async disconnect(connectedAccountId) {
    await disconnectGoogleAccount(connectedAccountId);
  },
};

registerConnector(googleConnector);
