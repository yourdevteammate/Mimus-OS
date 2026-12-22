// The one place every provider module is imported, so importing *this*
// file (not registry.ts directly) guarantees every connector has
// self-registered. Lives at the connectors root, not inside a provider
// subfolder, so app/** code (blocked from connectors/<provider>/** by the
// eslint import-boundary rule) can import it freely.
import '@/src/server/connectors/calendly';
import '@/src/server/connectors/fireflies';
import '@/src/server/connectors/gohighlevel';
import '@/src/server/connectors/granola';
import '@/src/server/connectors/google';
import '@/src/server/connectors/microsoft';
import '@/src/server/connectors/quickbooks';
import '@/src/server/connectors/slack';
import '@/src/server/connectors/stripe';

export { getConnector } from '@/src/server/connectors/registry';

// Whether this deployment has each provider's app-level OAuth client set
// up, so the connections page can show a Connect button only when it
// will work.
export { isGoogleConfigured } from '@/src/server/connectors/google/oauth';
export { isSlackConfigured } from '@/src/server/connectors/slack/oauth';
export { isQuickbooksConfigured } from '@/src/server/connectors/quickbooks/oauth';
export { isStripeConfigured } from '@/src/server/connectors/stripe/oauth';
// Fireflies and Granola sign in through their MCP servers' OAuth.
export { isMcpOAuthConfigured } from '@/src/server/connectors/mcpOAuth';
// The connections page's paste-a-key Stripe form needs no app-level config.
export { completeStripeKeyConnection } from '@/src/server/connectors/stripe/connect';
export { completeGhlKeyConnection } from '@/src/server/connectors/gohighlevel/connect';
// Meeting-notes connections are paste-a-key too; Granola's webhook is
// registered with the request's own origin.
export { completeFirefliesKeyConnection } from '@/src/server/connectors/fireflies/connect';
export { completeGranolaKeyConnection } from '@/src/server/connectors/granola/connect';
export { registerGranolaWebhook } from '@/src/server/connectors/granola/webhook';
export { readWebhookSecret } from '@/src/server/connectors/apiKeyConnection';
// The QuickBooks webhook route verifies and replies fast, then syncs in after().
export {
  parseQuickbooksWebhook,
  syncQuickbooksRealms,
} from '@/src/server/connectors/quickbooks/webhook';
