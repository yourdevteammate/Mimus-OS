// The standard interface every provider connector implements, per the
// architecture doc -- a swappable boundary so Slack/Calendly (M3) and the
// AI tool layer (M4) never need to know which provider they're talking to.

export type Provider =
  'google' | 'microsoft' | 'slack' | 'calendly' | 'quickbooks' | 'stripe' | 'fireflies' | 'granola';
export type AccountType =
  'email' | 'calendar' | 'slack' | 'scheduling' | 'accounting' | 'payments' | 'meetings';
export type ConnectedAccountStatus = 'connected' | 'needs_reauth' | 'error' | 'disconnected';

export interface ConnectedAccountRow {
  id: string;
  workspace_id: string;
  owner_user_id: string;
  provider: Provider;
  account_type: AccountType;
  visibility: 'private' | 'team' | 'company';
  external_account_id: string | null;
  scopes: string[] | null;
  backfill_completed_at?: string | null;
  // Which provider-side workspace/tenant this account belongs to, distinct
  // from external_account_id (which identifies the person, not the
  // workspace). Slack populates it to find every member connected to the
  // same Slack workspace an Events API notification came from; Calendly
  // populates it with the organization URI its webhook-subscription
  // creation call requires. See
  // supabase/migrations/0015_connected_accounts_provider_team_id.sql.
  provider_team_id: string | null;
  status: ConnectedAccountStatus;
}

export interface OAuthCallbackParams {
  workspaceId: string;
  userId: string;
  code: string;
  state: string;
  // QuickBooks names the company the user picked on Intuit's consent screen.
  realmId?: string;
  // True when the user is granting the extra send-and-book permissions
  // (see writeScopes.ts), not making a first, read-only connection.
  write?: boolean;
}

export interface AuthUrlOptions {
  // Ask for the send-and-book permissions on top of the read ones.
  write?: boolean;
  // Preselect the account, so the extra permissions go to the right one.
  loginHint?: string;
}

// A reply to a message Mimus stored, sent from the account it arrived in.
export interface ReplyDraft {
  sourceMessageId: string;
  to: string[];
  subject: string;
  body: string;
}

export interface NewCalendarEvent {
  title: string;
  description?: string;
  start: string;
  end: string;
  attendees: string[];
  videoLink: boolean;
}

export interface SendResult {
  providerMessageId: string;
}

// A busy block on a calendar, as ISO 8601 instants.
export interface BusyInterval {
  start: string;
  end: string;
}

// What the briefs put on the owner's calendar for one Sunday.
export interface SundayBatch {
  // YYYY-MM-DD
  sunday: string;
  timeZone: string;
  // Plain text, one per open item.
  lines: string[];
}

export interface Connector {
  provider: Provider;
  capabilities: AccountType[];
  // Async because Microsoft's MSAL client has to look up the authority's
  // endpoint metadata before it can build the URL -- Google's doesn't.
  getAuthUrl(state: string, options?: AuthUrlOptions): Promise<string>;
  handleOAuthCallback(params: OAuthCallbackParams): Promise<ConnectedAccountRow[]>;
  backfill(connectedAccountId: string): Promise<void>;
  handleWebhook(req: Request): Promise<Response>;
  poll(connectedAccountId: string): Promise<void>;
  refreshToken(connectedAccountId: string): Promise<void>;
  // Sending and booking, for providers Mimus can do them through. Callers
  // go through connectors/write.ts, which checks the account was granted
  // the write permissions first.
  sendReply?(emailAccountId: string, draft: ReplyDraft): Promise<SendResult>;
  createEvent?(
    calendarAccountId: string,
    event: NewCalendarEvent,
  ): Promise<{ providerEventId: string }>;
  // Creates or updates the one Sunday batch event; never touches any other.
  saveSundayBatch?(calendarAccountId: string, batch: SundayBatch): Promise<void>;
  // Live busy time on a calendar account, straight from the provider, so
  // scheduling doesn't depend on how fresh the stored events are. Only
  // providers with a calendar implement it.
  getBusy?(connectedAccountId: string, from: Date, to: Date): Promise<BusyInterval[]>;
  // Per-account webhook subscription setup, for providers where that's a
  // one-time registration call rather than Google/Microsoft's
  // renewal-cron-driven watch() (which treats a brand-new account's null
  // watch_expires_at as already "due" and registers it on the next run)
  // or Slack's single static app-wide subscription (no per-account call
  // at all). Optional because those three providers have no use for it.
  registerWebhook?(connectedAccountId: string): Promise<void>;
  disconnect(connectedAccountId: string): Promise<void>;
}
