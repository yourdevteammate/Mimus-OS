import { createServiceClient } from '@/src/db/service';

// Error codes meaning the user revoked access or the grant expired: retrying
// can never succeed, only reconnecting can.
const REVOKED_CODES = new Set([
  'invalid_grant', // Google token endpoint, MSAL
  'interaction_required', // MSAL
  'token_revoked', // Slack
  'invalid_auth', // Slack
  'account_inactive', // Slack
  'auth_failed', // Fireflies: invalid or revoked API key
  'INVALID_API_KEY', // Granola
  'ghl_unauthorized', // Go High Level: token refused (GhlAuthError)
]);

export function isRevokedAuthError(err: unknown): boolean {
  const e = err as
    | {
        code?: unknown;
        errorCode?: string;
        data?: { error?: string };
        response?: { data?: { error?: string } };
      }
    | undefined;
  // code: our own token errors (CalendlyTokenError, QuickbooksTokenError).
  return [e?.code, e?.errorCode, e?.data?.error, e?.response?.data?.error].some(
    (code) => typeof code === 'string' && REVOKED_CODES.has(code),
  );
}

// Flags the account so Settings shows "Reconnect" and the crons skip it.
export async function markNeedsReauthIfRevoked(
  err: unknown,
  connectedAccountId: string,
): Promise<void> {
  if (!isRevokedAuthError(err)) return;
  await createServiceClient()
    .from('connected_accounts')
    .update({ status: 'needs_reauth' })
    .eq('id', connectedAccountId)
    .throwOnError();
}
