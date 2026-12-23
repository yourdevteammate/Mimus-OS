# Mimus

An AI chief of staff for founder-led businesses. It connects a founder's email, calendars, and Slack, surfaces what needs attention, answers questions within strict permission boundaries, and handles email-to-calendar scheduling with approval.

This is **V1, first stage: web app only**. See [`PLAN.md`](./PLAN.md) for the full build plan and milestone status, and [`AGENTS.md`](./AGENTS.md) for the development practices this repo follows.

## Tech stack

- **Framework:** Next.js 16 (App Router, Turbopack, Cache Components) + TypeScript, React 19
- **Styling:** Tailwind CSS v4 (CSS-first config)
- **Database/Auth:** Supabase (Postgres, Row-Level Security, email + password Auth) — the permission boundary lives in RLS policies, not application code
- **Billing:** Stripe (checkout + webhooks)
- **Email:** Resend
- **AI:** OpenAI Responses API (`openai`) behind a swappable `AiProvider` interface — GPT-6 Luna / GPT-6.1 Sol / GPT-5.6 Sol tiers
- **Testing:** Vitest (unit/integration), pgTAP (RLS/SQL), Playwright (e2e)
- **Tooling:** ESLint, Prettier, Husky + lint-staged + commitlint
- **CI/Hosting:** GitHub Actions (required on every PR) · Supabase Cloud · Vercel (deployed from the CLI)

## Prerequisites

- Node.js (version pinned in [`.nvmrc`](./.nvmrc))
- Docker (for the local Supabase stack)
- A Supabase CLI — invoked via `npx supabase`, no global install needed

## Setup

```bash
npm install

# Start the local Supabase stack (Postgres, Auth, Mailpit, Studio)
npx supabase start

# Copy the printed PUBLISHABLE_KEY/SECRET_KEY from the output above into .env.local
cp .env.example .env.local
```

`npx supabase status` reprints those values any time. `NEXT_PUBLIC_SUPABASE_URL` is `http://127.0.0.1:54321` for local dev.

## Environment variables

Copy `.env.example` to `.env.local` and fill these in — all are server-only except the two `NEXT_PUBLIC_*` ones:

| Variable                               | Required for                                        | Where to get it                                                                                                                                                 |
| -------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_SUPABASE_URL`             | Everything                                          | `npx supabase status` (local) or your Supabase project's API settings (hosted)                                                                                  |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Everything                                          | Same as above                                                                                                                                                   |
| `SUPABASE_SECRET_KEY`                  | Server-side admin writes (service role)             | Same as above — never expose this one to the browser                                                                                                            |
| `BRIEFS_CRON_SECRET`                   | Morning brief and EOD digest                        | Any long random string; the same value goes in that Supabase project's Vault (see "Morning brief and EOD digest" below)                                         |
| `RESEND_API_KEY`                       | Teammate-invite emails only (**not** sign-in)       | [resend.com](https://resend.com) — a free account works; sandbox mode only delivers to your own account email until you verify a domain                         |
| `RESEND_FROM_EMAIL`                    | Required in production, pairs with `RESEND_API_KEY` | A verified sender on your Resend domain; omit locally to use Resend's sandbox sender                                                                            |
| `STRIPE_SECRET_KEY`                    | `/billing` checkout                                 | [dashboard.stripe.com](https://dashboard.stripe.com) test-mode API keys                                                                                         |
| `STRIPE_WEBHOOK_SECRET`                | Stripe webhook verification                         | Stripe CLI (`stripe listen`) locally, or the webhook's signing secret in the Stripe dashboard once deployed                                                     |
| `GOOGLE_OAUTH_CLIENT_ID`               | Connecting a Google account (Gmail+Calendar)        | [console.cloud.google.com](https://console.cloud.google.com) -> APIs & Services -> Credentials -> OAuth client ID (type "Web application")                      |
| `GOOGLE_OAUTH_CLIENT_SECRET`           | Same as above                                       | Same as above                                                                                                                                                   |
| `GOOGLE_OAUTH_REDIRECT_URI`            | Same as above                                       | Must exactly match an authorized redirect URI on the OAuth client, e.g. `http://127.0.0.1:3000/api/connectors/google/callback`                                  |
| `MICROSOFT_OAUTH_CLIENT_ID`            | Connecting a Microsoft account (Outlook+Calendar)   | [entra.microsoft.com](https://entra.microsoft.com) -> App registrations -> New registration (multi-tenant)                                                      |
| `MICROSOFT_OAUTH_CLIENT_SECRET`        | Same as above                                       | Same as above, under "Certificates & secrets"                                                                                                                   |
| `MICROSOFT_OAUTH_REDIRECT_URI`         | Same as above                                       | Must exactly match a redirect URI registered on the app, e.g. `http://127.0.0.1:3000/api/connectors/microsoft/callback`                                         |
| `MICROSOFT_OAUTH_AUTHORITY`            | Optional, defaults to the `common` authority        | Only needed if your app registration restricts sign-in to a single tenant or organizations-only                                                                 |
| `SLACK_CLIENT_ID`                      | Connecting a Slack account (channels + mentions)    | [api.slack.com/apps](https://api.slack.com/apps) -> Create New App -> OAuth & Permissions                                                                       |
| `SLACK_CLIENT_SECRET`                  | Same as above                                       | Same as above, under "Basic Information" -> App Credentials                                                                                                     |
| `SLACK_OAUTH_REDIRECT_URI`             | Same as above                                       | Must exactly match a redirect URL registered under "OAuth & Permissions", e.g. `http://127.0.0.1:3000/api/connectors/slack/callback`                            |
| `CALENDLY_CLIENT_ID`                   | Connecting a Calendly account (scheduled events)    | An OAuth app at [developer.calendly.com](https://developer.calendly.com) -> My Apps (not a personal access token)                                               |
| `CALENDLY_CLIENT_SECRET`               | Same as above                                       | Same as above                                                                                                                                                   |
| `CALENDLY_OAUTH_REDIRECT_URI`          | Same as above                                       | Must exactly match the app's registered redirect URI. Calendly allows plain HTTP only for `localhost`: `http://localhost:3000/api/connectors/calendly/callback` |
| `TOKEN_ENCRYPTION_KEY`                 | Encrypting connector OAuth tokens at rest           | Generate your own: `openssl rand -base64 32` -- not a third-party credential                                                                                    |
| `TOKEN_ENCRYPTION_KEY_VERSION`         | Optional, defaults to `1`                           | Only set when rotating to a new `TOKEN_ENCRYPTION_KEY_V{n}` (see below)                                                                                         |
| `GMAIL_BACKFILL_UNITS_PER_MINUTE`      | Optional, defaults to `3000`                        | Gmail quota units per minute the backfill may spend (see "Google connector")                                                                                    |
| `OPENAI_API_KEY`                       | Ask Mimus (the AI)                                  | [platform.openai.com](https://platform.openai.com) -> API keys                                                                                                  |
| `ANTHROPIC_API_KEY`                    | Ask Mimus fallback (Claude)                         | [platform.claude.com](https://platform.claude.com) -> API keys                                                                                                  |
| `AI_DISABLED_PROVIDERS`                | Optional                                            | Comma-separated providers to switch off, e.g. `openai`                                                                                                          |

**Use `http://127.0.0.1:3000`, not `localhost`, for local development** — both in the browser and in every OAuth redirect URI you register. Cookies are bound to the exact host, so starting a connect flow on `localhost` and returning to `127.0.0.1` (or the reverse) loses the session and fails with `?error=google_invalid_state`. **`TOKEN_ENCRYPTION_KEY` is required before connecting any provider**; without it the callback fails with `?error=google_connect_failed` (or the equivalent for that provider).

If you leave `RESEND_API_KEY` blank, invites still work locally — the invite link is logged to the server console instead of emailed. In production (`VERCEL_ENV=production`) a missing `RESEND_API_KEY` or `RESEND_FROM_EMAIL` makes the invite fail with an explicit error instead. If you leave the Stripe vars blank, `/billing` renders fine but the Subscribe button errors when clicked; you also need at least one `plans` row with a real `stripe_price_id` (`supabase/migrations/0007_plans_feature_switches.sql`) for a plan to be checkout-able at all — the table ships empty. If you leave the Google, Microsoft, or Slack OAuth vars blank, that provider's "Connect" flow redirects back with an error instead of throwing at import/build time -- everything else works without it.

### Google connector

Connecting a Google account creates **two** `connected_accounts` rows from one OAuth grant (`account_type` `email` and `calendar`), each independently visible (Private/Team/Company) and each backfilling 90 days of Gmail messages or Calendar events respectively.

For users this is click-and-connect: on `/settings/connections` they click **Connect Google account**, pick an account in Google's chooser (the auth URL uses `prompt=select_account consent`), approve read-only Gmail and Calendar access, and the page lists that address with a **Google Gmail** and a **Google Calendar** row. **Add another Google account** connects further addresses for the same user, each with its own pair of rows. Reconnecting an address that's already connected (e.g. one marked "Needs reconnect") refreshes its tokens in place instead of adding duplicates, keeping each row's visibility and synced content.

Users never handle keys. The `GOOGLE_OAUTH_*` variables are the app's own OAuth client, set **once per deployment** by whoever runs Mimus. Google has no dynamic client registration, so every app that reads Gmail needs one (MCP-style connectors work the same way). When they're missing, the connections page says Google isn't set up instead of showing a Connect button. To enable Google for users:

1. Create an OAuth client ("Web application") in Google Cloud → APIs & Services → Credentials, with the Gmail and Google Calendar APIs enabled.
2. Add authorised redirect URIs: `http://127.0.0.1:3000/api/connectors/google/callback` for dev and `https://<your-domain>/api/connectors/google/callback` for production.
3. Set `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` and `GOOGLE_OAUTH_REDIRECT_URI`, in `.env.local` locally and in the Vercel project's environment variables in production.
4. While the OAuth consent screen is in **Testing**, add each Google account that should connect as a test user. They'll see an "unverified app" warning, and their refresh tokens expire after 7 days.
5. To open it to anyone: set the consent screen to **In production** and complete Google's verification. `gmail.readonly` is a restricted scope, so this includes a CASA Tier 2 assessment, and there's a 100-user cap until it's verified.

The Gmail backfill is built around Gmail's per-user quota (6,000 units/min for Cloud projects created on/after 2026-05-01): it fetches whole threads (`threads.get`, 40 units for every message in the conversation) rather than one `messages.get` (20 units) per message; skips spam, trash, Promotions and Social; skips threads whose stored `historyId` shows they're already imported and unchanged, so re-running it after an interruption resumes cheaply; and paces every call through `QuotaPacer` (`src/server/connectors/google/pacer.ts`) at `GMAIL_BACKFILL_UNITS_PER_MINUTE` (default 3,000), halving the rate on any rate-limit hit before retrying with backoff. Tokens are encrypted at rest (AES-256-GCM, `TOKEN_ENCRYPTION_KEY`) in `connected_account_secrets`, a table with no RLS policies at all -- only server-side service-role code ever reads them.

To rotate `TOKEN_ENCRYPTION_KEY`: generate a new key, set it as `TOKEN_ENCRYPTION_KEY_V2` (keep the old `TOKEN_ENCRYPTION_KEY` around -- existing rows still need it to decrypt, tracked per-row via `key_version`), set `TOKEN_ENCRYPTION_KEY_VERSION=2` so new encryptions use it, and deploy both the app (Vercel env) and Supabase Edge Functions (`supabase secrets set`) -- separate stores, both need every active key version.

### Microsoft connector

Same two-sibling-rows shape as Google (one OAuth grant -> an `email` row and a `calendar` row, each independently visible). The stored secret isn't a raw access/refresh token pair, though: MSAL (`@azure/msal-node`) never exposes a refresh token through its public API, so what's encrypted in `connected_account_secrets` is MSAL's own serialized token cache instead, rehydrated on every call via a cache plugin.

Disconnecting a Microsoft account doesn't call a revoke endpoint the way Google's does -- Microsoft Graph has no per-app token revocation API. The closest thing, `POST /me/revokeSignInSessions`, invalidates the user's refresh tokens for _every_ app they've consented to, not just this one, so calling it would sign the user out of every other Microsoft app too. Disconnecting instead just deletes Mimus's own cached credentials and purges that account's content; the user's underlying Microsoft session is untouched until it naturally expires or they revoke it themselves.

### Slack connector

Settings → Connections has a **Slack** card. A member clicks **Connect Slack workspace**, picks a workspace with the switcher on Slack's consent page, approves, and lands back on the page with that workspace listed by name and domain. **Add another Slack workspace** repeats the flow, so one member can connect several Slack workspaces. Reconnecting a workspace that's already connected (e.g. after it needs reauth) refreshes the existing connection in place, keeping its visibility, instead of adding a duplicate.

Each connection is one `connected_accounts` row (account_type `slack`), requesting only `channels:history`/`channels:read`/`groups:history`/`groups:read` on the member's own **user** token -- no `im:*`/`mpim:*` scope is ever requested, so Slack never grants this token visibility into DMs or group-DMs at all, and no posting scope is requested either (Mimus never posts to Slack). The same click also installs the app's bot in that Slack workspace with only `channels:read`/`groups:read`, used solely to look up channel members during ingestion (below). Unlike Google/Microsoft, Slack's OAuth v2 user grant issues no refresh token and the access token doesn't expire by default, so there's nothing for `refreshToken()` to do (a documented no-op, see `src/server/connectors/slack/oauth.ts`).

Connecting backfills 90 days of history from every `public_channel`/`private_channel` the member is actually a member of (`users.conversations`, not `conversations.list` -- the latter would also surface public channels the member never joined).

Real-time ingestion (`src/server/connectors/slack/events.ts`, `POST /api/webhooks/slack/events`) covers everything after that: one Events API subscription for the whole Slack app installation delivers `message`/`app_mention` notifications team-wide, and ingestion resolves which of our own connected members can actually see the channel a notification came from via that Slack workspace's own bot token (`conversations.members`) before writing anything -- a message only ever lands in a connected member's own rows if that member's Slack user id came back in that channel's member list. `im`/`mpim` channel types are dropped unconditionally, same "no DMs" posture as the OAuth scopes. Unlike Gmail's `watch()` or Graph's `/subscriptions`, there's no per-account registration call to make here -- the subscription itself is configured once, statically, in the Slack app's own dashboard (Event Subscriptions -> Request URL), which needs this route's deployed HTTPS URL to exist first (same prerequisite as the push-notification section below).

Bot tokens are stored per Slack workspace in `slack_installations` (`src/server/connectors/slack/installations.ts`), encrypted with the same token vault as member tokens and readable only by the service role. They are captured automatically on connect, so there's no `SLACK_BOT_TOKEN` env var, and the one app works for any number of Slack workspaces. The stored token is dropped once the last Mimus member connected to that Slack workspace disconnects; it isn't revoked at Slack, since that would uninstall the app for everyone in that workspace. One limitation: Slack only lets a bot list the members of a **private** channel it has been added to, so private-channel events are ingested only after someone adds the Mimus app to that channel. Public channels need nothing extra.

**Enabling Slack for users (operator, once per deployment):**

1. Create the Slack app (api.slack.com/apps). Under OAuth & Permissions, add the user scopes `channels:history`, `channels:read`, `groups:history` and `groups:read`, the bot scopes `channels:read` and `groups:read`, and the redirect URLs for dev (`http://127.0.0.1:3000/api/connectors/slack/callback`) and production.
2. Set `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_OAUTH_REDIRECT_URI` and `SLACK_SIGNING_SECRET` locally and in Vercel. If an older `SLACK_BOT_TOKEN` is still set, remove it; it's no longer read.
3. Point Event Subscriptions at `<deployed-url>/api/webhooks/slack/events`, and under **Subscribe to events on behalf of users** add `message.channels` and `message.groups`. Those are covered by the user scopes above; bot events would need bot `*:history` scopes, which Mimus doesn't request.
4. Under **Manage Distribution**, activate public distribution so Slack workspaces other than the app's own can install it. Slack requires HTTPS redirect URLs for that, so connecting a second workspace needs the deployed URL (or an HTTPS tunnel).
5. Some Slack workspaces require an admin to approve new apps. That's the customer's setting, not ours.

Until a deployment has the Slack OAuth vars, the card shows a "not set up on this deployment" note instead of a Connect button.

`src/server/connectors/slack/tool.ts` (`listVisibleSlackMessages()`) is the narrow surface the AI's `slackSearch` tool calls instead of ever touching Slack's API or a stored token directly. It queries under the asker's own Supabase session (so RLS applies) and also re-checks every candidate connected account against the same `can_see_connected_account()` predicate RLS enforces, the same defense-in-depth pattern as the rest of `src/server/permissions/`.

### Calendly connector

Connecting Calendly grants one `connected_accounts` row per member (account_type `scheduling`), requesting only `scheduled_events:read`, `webhooks:write` and `users:read` (to store the member's public booking link in `connected_accounts.scheduling_url`, which a scheduling reply can offer) -- no scope that can create, reschedule, or cancel a booking is ever requested. `src/server/connectors/calendly/client.ts`'s `calendlyGet()` reinforces that structurally, not just by convention: it has no `method` parameter at all, so there is no way to construct a write call against `scheduled_events`/`invitees` through the module that reads booking content, independent of what any test happens to check. Unlike Slack, Calendly access tokens expire after 2 hours and refresh tokens rotate on every use (a new one is issued, and the old one revoked, on every refresh) -- `refreshAndStoreTokens()` always persists both the new access _and_ new refresh token, never falling back to the old one the way Google's refresh does. Every Calendly API call gets its token from `getValidAccessToken()` (`client.ts`), which refreshes a pair older than 90 minutes first. If two runs refresh at once, the one Calendly refuses uses the pair the other just stored. A refresh Calendly rejects with `invalid_grant` marks the account `needs_reauth`, and connecting the same Calendly user again updates that row in place (same id, visibility, events and webhook subscription) instead of adding a second one.

Connecting backfills every scheduled event from 90 days ago through a year out (`GET /scheduled_events?user=<their-uri>`, paginated), fetching each event's invitees separately (Calendly's own API shape -- an event's invitee list isn't embedded in the listing response) and normalizing both into the shared `events`/`people` tables.

Real-time updates (`src/server/connectors/calendly/webhook.ts`, `POST /api/webhooks/calendly`) re-sync just the one event an `invitee.created`/`invitee.canceled` notification refers to, the same "re-fetch via GET, don't trust the push payload's own content" posture as Microsoft Graph's webhook. Unlike Slack's one app-wide subscription, Calendly needs a subscription **per connected account** (`registerCalendlyWebhook()`) -- all of them pointed at the same deployed URL, disambiguated by a `?account=<connectedAccountId>` query parameter this function appends itself, since Calendly's webhook payload carries no caller-supplied context that would otherwise identify which subscription fired. Unlike Gmail's watch()/Graph's subscription (which expire and ride the renewal cron even for brand-new accounts), a Calendly subscription doesn't expire, so this is called once, automatically, right after connect (`app/api/connectors/calendly/callback/route.ts`) rather than needing the renewal cron at all. `poll.ts` exists for the Calendly plans that don't have webhooks at all (Free tier, per the "Platform limits flagged" note in `PLAN.md`) -- it's the exact same sync as backfill, just invoked on a schedule instead of once. `/api/cron/poll-calendly` runs it for every connected Calendly account without a webhook subscription, longest-waiting first (see "Deploying to Vercel" for its schedule).

### Go High Level connector

Reads each customer's own Go High Level sub-account (one Location), read-only: its pipelines and the opportunities (contacts) on them. One location = one `connected_accounts` row (provider `gohighlevel`, account_type `crm`, the Location ID in `external_account_id`). Synced into `crm_pipelines` / `crm_opportunities`; a trigger records every stage or status move in `crm_stage_changes`.

**Connecting (no deployment setup):** on Settings → Connections, paste a Private Integration token and the Location ID. In the GHL sub-account: Settings → Private Integrations → Create, tick only `opportunities.readonly`, `contacts.readonly` and `locations.readonly`; the Location ID is under Settings → Business Profile (or after `/location/` in the address bar). Only sub-account admins can create the token. GHL recommends rotating it every 90 days; a refused token marks the connection "Needs reconnect".

**Sync:** GHL's search has no changed-since filter, so every sync re-reads the whole location (pipelines, then every opportunity). It runs once a day (`/api/cron/poll-gohighlevel`, 08:15 UTC) and before each brief. GHL sends no currency; values are shown as dollars.

**Where it shows:** Canopy → Marketing (boards per pipeline), Ground (`/ground/opportunity/<id>`), Sky (pipeline tiles and stalled contacts), Universe, the morning/midday/end-of-day line, and Ask Mimus's `searchPipeline` tool.

**Not yet:** a GHL Marketplace OAuth app with webhooks for instant updates (needs a Client ID/Secret and webhook key from the GHL Marketplace).

### Stripe connector

Not Mimus's own billing (`src/server/billing/`): this reads each customer's **own** Stripe account, read-only, the way the QuickBooks connector reads their books. Customers connect by installing Mimus's Stripe App (`stripe-app/stripe-app.json`), which asks only for read permissions. (Connect OAuth would have to ask for `read_write`, since `read_only` is reserved for legacy extensions.) `src/server/connectors/stripe/client.ts` can only make GET calls on top of that.

One install = one `connected_accounts` row (provider `stripe`, account_type `payments`, the `acct_` id in `external_account_id`/`provider_team_id`). Access tokens last an hour and the refresh token rotates on every refresh, so `getValidAccessToken()` refreshes at 50 minutes and `invalid_grant` marks the account `needs_reauth`. Customers, charges, invoices, subscriptions and payouts from the last 24 months land in `accounting_records` under `Stripe…` entity names (kept apart from QuickBooks totals), and the balance in `accounting_report_snapshots` (`StripeBalance`). `/api/cron/poll-stripe` applies Stripe's event log daily; there are no webhooks, so figures can be up to a day old. Stripe Apps have no revoke API: Disconnect deletes Mimus's copy and tells the owner to uninstall the app in Stripe.

The figures show on Sky (owner money row), Canopy → Finance and through the AI's `searchFinance` tool (`summary.stripe`). Totals are summed in Postgres by `stripe_totals()` (SECURITY INVOKER, so RLS applies).

**Quickest way to connect (no setup):** on Settings → Connections, paste a restricted key from your Stripe Dashboard (Developers → API keys → Create restricted key, with Read access to Balance, Charges, Customers, Invoices, Subscriptions, Payouts and Events). It's checked against Stripe, stored encrypted like an OAuth token (with no refresh token, so it's used as is), and the import starts at once.

**Setting up the Stripe App instead (once per deployment):**

1. Install the [Stripe CLI](https://docs.stripe.com/stripe-cli) and its apps plugin (`stripe plugin install apps`), then `stripe login` to Mimus's Stripe account.
2. Add an app icon to `stripe-app/` (Stripe's listing requirements give the size) and reference it as `"icon"` in `stripe-app.json`; then run `stripe apps upload` from `stripe-app/`.
3. In the Dashboard, open the app → **External test** tab for a test install link and the OAuth client id (`ca_…`), or the **Settings** tab for live ones.
4. Set `STRIPE_APP_SECRET_KEY` (the secret key of the account the app was uploaded from, same mode as the link; separate from billing's `STRIPE_SECRET_KEY`), `STRIPE_APP_CLIENT_ID` and `STRIPE_APP_REDIRECT_URI` (one of the manifest's `allowed_redirect_uris`) on Vercel / in `.env.local`.
5. Until the app is published, also set `STRIPE_APP_INSTALL_URL` to the install link copied from the **External test** tab (sandbox links work only with sandbox accounts). For live customers, submit the app for Stripe's review; public install links don't work until it's published. Up to 25 external testers can use the test link before that.

### Meeting notes: Fireflies and Granola

Read-only. A user connects either one on Settings → Connections in one of two ways:

- **Sign in (OAuth).** **Connect Fireflies** / **Connect Granola** appear once the deployment has a client (below). Neither regular API takes OAuth, so these connections read through each app's MCP server (`https://api.fireflies.ai/mcp`, `https://mcp.granola.ai/mcp`) with only read tools (`src/server/connectors/mcpClient.ts`). Granola's free plan shares the last 30 days without transcripts; Mimus imports what the plan returns.
- **Paste an API key**, under "Use a Fireflies or Granola API key instead": **Fireflies** from Integrations → Fireflies API (any plan), **Granola** from Settings → Connect → API keys (Business or Enterprise only).

Either way the last 90 days import at once, the connection starts Private, and the credentials are stored encrypted. OAuth connections keep their granted scopes in `connected_accounts.scopes`; that's how the code tells them from key connections (null). A rejected key or refused refresh marks the account `needs_reauth`; connecting again fixes it. Signing in to a Fireflies account connected by key switches it in place. Granola refuses that switch (its MCP and API meeting ids may differ, which would import every note twice): disconnect first.

Each meeting becomes one `messages` row under a provider `fireflies`/`granola`, account_type `meetings` account (migration 0039), just as Slack messages do:

- `subject` holds the title.
- `snippet` holds the short summary.
- `body_text` holds the summary and action items, then the transcript as `Speaker: text` lines.
- Attendees are stored as participants.

Embedding, `semanticSearch`, the `searchMeetingNotes` agent tool and the messages RLS all apply unchanged.

How new meetings arrive:

- **Daily poll**, for every connection: `/api/cron/poll-fireflies` and `/api/cron/poll-granola`. OAuth connections have nothing faster except Fireflies' instant import below.
- **Granola key connections:** Mimus registers a personal-scope webhook through Granola's API on connect (HTTPS origins only, so not on localhost). It verifies deliveries with Standard Webhooks signatures. The endpoint id is kept in `provider_team_id`, and disconnecting deletes the endpoint.
- **Fireflies, either way:** Fireflies has no API for this. The person who connected it opens **Set up instant import** on the connection and pastes the shown URL and signing secret into Fireflies' webhook settings. The secret is generated per account, and unsigned deliveries are refused.

**Setting up sign-in for an environment.** Both servers register clients themselves (dynamic client registration). Mimus registers a **secretless** client (PKCE only): Fireflies' client secrets expire after a day. Run once per environment and provider, with that environment's callback:

```sh
curl -s -X POST https://api.fireflies.ai/register -H 'content-type: application/json' -d '{"client_name":"Mimus","redirect_uris":["https://getmimus.io/api/connectors/fireflies/callback"],"grant_types":["authorization_code","refresh_token"],"response_types":["code"],"token_endpoint_auth_method":"none","scope":"profile email"}'
curl -s -X POST https://mcp-auth.granola.ai/oauth2/register -H 'content-type: application/json' -d '{"client_name":"Mimus","redirect_uris":["https://getmimus.io/api/connectors/granola/callback"],"grant_types":["authorization_code","refresh_token"],"response_types":["code"],"token_endpoint_auth_method":"none","scope":"openid email profile offline_access"}'
```

Set the returned `client_id` as `FIREFLIES_OAUTH_CLIENT_ID` / `GRANOLA_OAUTH_CLIENT_ID`, and the callback URL as `FIREFLIES_OAUTH_REDIRECT_URI` / `GRANOLA_OAUTH_REDIRECT_URI`.

Limits of OAuth connections: MCP lists no deletions, so a meeting deleted in Fireflies or Granola stays until the account is disconnected; the daily poll re-reads only the last two days, so older edits are missed; and MCP replies are made for AI assistants and can change shape. A reply Mimus can't read fails the import (logged with the reply's shape, never its text) rather than saving blank notes.

### Scheduling and approvals (Milestone 5)

Connecting stays read-only. On `/settings/connections`, **Allow sending and booking** on one of your own Google or Microsoft accounts reruns OAuth with incremental consent for `gmail.send` + `calendar.events` (Google) or `Mail.Send` + `Calendars.ReadWrite` (Microsoft), updating that account's rows in place. `src/server/connectors/write.ts` is the only path to sending or booking, and refuses any account that wasn't granted every write scope (`writeScopes.ts`).

A proposal starts from **Propose meeting times** on an email in your own inbox (`/sources/message/<id>`) or from the Ask bar ("reply to Sam with some times"). `src/server/scheduling/proposals.ts` finds 2–3 free slots in the next 14 days across your own calendars (`freeBusy.ts`: live Google/Microsoft free/busy plus stored Calendly bookings; `findSlots.ts`: your working days, hours, time zone, notice and buffer from `/settings/scheduling`), or uses your Calendly link if you prefer it, and drafts the reply from a fixed template (`draftReply.ts`). What happens next is your **approval level** (`approval_settings`): 1 draft only, 2 approve every send and booking (default), 3 offers send automatically but bookings wait, 4 fully automatic. Decisions on `/approvals` go through `claim_scheduling_proposal()` (migration 0019/0020), which checks the caller and status atomically; booking creates the event with the other person invited, confirms on the thread and emits `meeting.booked`. Proposals are visible only to their own user, not even to workspace Owners.

### Mimus AI (Ask Mimus)

Type a question into the search box in the top nav. It goes to `POST /api/agent/ask` (the same endpoint future native apps will use), which runs `askMimus()` in `src/server/agent/ask.ts`:

1. **Who:** the asker's own Supabase session. Every tool queries with it, never the service role, so RLS decides what the AI can see. A test in `tests/server/agent/tools/tools.test.ts` points the AI at another Member's Private account with prompt-injection text and proves the database returns nothing.
2. **Router** (`src/server/agent/router/`): picks one of four skill modules (`src/server/agent/modules/`): `lookup`, `briefing`, `draft` or `schedule`. It uses a quick classification on the fast tier, then the module's default tier. Low classifier confidence bumps the tier up one. OpenAI answers first (fast = GPT-6 Luna, standard = GPT-6.1 Sol, deep = GPT-5.6 Sol). If OpenAI fails with an outage (rate limit, server error, timeout, a rejected key) before any answer text has streamed, the same request goes to Claude (fast = Haiku 5.5, standard = Sonnet 5.5, deep = Opus 5.5; `src/server/agent/providers/fallback.ts`). A provider is used only when its key is set, and `AI_DISABLED_PROVIDERS=openai` switches OpenAI off. `agent_logs.model_id` records the model that actually answered.
3. **Spend cap** (`src/server/billing/spendCaps.ts`): spend is summed per calendar month (UTC) against the workspace plan's `ai_spend_cap_usd`. At 80% of the cap answers drop one tier; at 100% they're blocked. No cap set means no limit.
4. **Tools** (`src/server/agent/tools/`): `semanticSearch` (email, Slack and calendar by meaning, over the embeddings in `content_chunks`, plus keywords), `searchMessages`, `searchEvents`, `slackSearch`, `draftEmail` (drafts only, never sends), `proposeMeetingTimes` (the asker's own calendars, within their scheduling rules) and `createSchedulingProposal` (drafts a scheduling reply that then follows the asker's approval level; see above). The model is offered, and can run, only the tools its module lists.
5. **Answer:** if an answer comes back empty or unfinished, it retries once, one tier up. Sources are returned with the answer; clicking one opens `/sources/message/<id>` or `/sources/event/<id>`, read under the viewer's own session, so anything they can't see is "not found".

Every request is logged to `agent_logs` (tokens and cost across all model calls, source ids, status) and added to `agent_spend_counters`. Without `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` the Ask bar shows "Mimus AI is not configured yet"; every test mocks the API, so none of them needs a key.

### Push notifications and renewal (code-complete, not live yet)

Both connectors have a push-notification path so new mail/events sync in near-real-time instead of waiting for the next poll, but neither can actually be registered against a real Gmail/Outlook account until a deployed HTTPS URL exists (see "Outstanding setup" below) -- until then, this is tested code with nothing driving it.

- **Google** (`src/server/connectors/google/webhook.ts`): `registerGmailWatch()` calls Gmail's `watch()` against a Cloud Pub/Sub topic (`GOOGLE_PUBSUB_TOPIC`), storing the returned `historyId` as the sync cursor. `POST /api/webhooks/google/pubsub` receives Pub/Sub's push envelope, verifies its OIDC bearer token (audience = `GOOGLE_PUBSUB_AUDIENCE`, and the verified email claim must equal the required `GOOGLE_PUBSUB_SERVICE_ACCOUNT_EMAIL`) against Google's public certs, then walks `history.list` forward from the stored cursor to pick up only what actually changed.
- **Microsoft** (`src/server/connectors/microsoft/webhook.ts`): `registerGraphSubscription()` creates a Graph change-notification subscription (`/me/messages` or `/me/events`) pointed at `MICROSOFT_GRAPH_NOTIFICATION_URL`, with `MICROSOFT_GRAPH_CLIENT_STATE` as the shared secret Graph echoes back on every notification -- Graph has no cryptographic request signature, so matching that echoed value is the entire authentication check. `POST /api/webhooks/microsoft/graph` answers Graph's validation handshake (`?validationToken=...`) and, for real notifications, re-syncs the matching account via a delta query (`/me/mailFolders('inbox')/messages/delta` or `/me/calendarView/delta`), storing the returned `@odata.deltaLink` as the next sync cursor.
- **Renewal** (`app/api/cron/renew-watches`): Gmail watches expire in <=7 days and Graph subscriptions in <=3 days (tracked per-row in `connected_accounts.watch_expires_at`, added by migration 0013). This route re-registers anything due, guarded by a `CRON_SECRET` bearer check. On Vercel, `vercel.json` schedules it daily (see "Deploying to Vercel" below); a Supabase `pg_cron`+`pg_net` job calling the same URL with the bearer header works too.

## Running

```bash
npm run dev          # dev server at http://127.0.0.1:3000
```

Supabase Studio is at `http://127.0.0.1:54323`.

### Auth email delivery

Sign-in is email + password. New accounts confirm their email, and password resets are done, with a 6-digit code that Supabase Auth's own mailer sends (templates in `supabase/templates/`; hosted projects get the same HTML via the Management API). This is **completely separate from Resend/`RESEND_API_KEY`**, which is only used for teammate-invite emails. Locally, every auth email (sign-up and reset codes) is intercepted by the Supabase CLI's built-in test mailer and never leaves your machine — check **Mailpit at `http://127.0.0.1:54324`**, not a real inbox, to find it.

If a sign-in email doesn't show up in Mailpit:

- Confirm the local stack is actually running: `npx supabase status`.
- Check the local rate limit — `supabase/config.toml`'s `auth.rate_limit.email_sent` caps you at 2 per hour by default, so repeated test sign-ins can silently throttle.
- Restart the stack if it was left in a stale state: `npx supabase stop && npx supabase start`.

For a real deployment, Supabase Cloud's default mailer is also rate-limited and meant for testing only — configure a custom SMTP provider under your Supabase project's Auth settings (`supabase/config.toml`'s commented-out `[auth.email.smtp]` block shows the shape) to have auth codes actually land in users' real inboxes in production.

## Environments

| Environment                  | Supabase                                   | Used by                                                                                           |
| ---------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Local (default)              | `npx supabase start` on your machine       | Day-to-day development and every test suite                                                       |
| Dev (`mimus-dev`)            | Supabase Cloud, ref `rgxkhtcepnutvmkvvosm` | Vercel **Preview** and **Development** environment variables, served at `https://dev.getmimus.io` |
| Production (`mimus-staging`) | Supabase Cloud, ref `kgaktvkwfdmrruejdodq` | Vercel **Production** only                                                                        |

The local stack stays the default for development. `mimus-dev` holds only the synthetic data from `supabase/seed.sql` and has its own `TOKEN_ENCRYPTION_KEY`, so preview deployments never touch real customer data. To run your local app against it instead of the local stack, `npx vercel env pull .env.local --environment=development` (back up your `.env.local` first).

Applying migrations to `mimus-dev`:

```bash
npx supabase link --project-ref rgxkhtcepnutvmkvvosm
npx supabase db push --linked            # add --include-seed only on a fresh dev project
```

**Never leave a developer machine linked to `mimus-staging`** (production). Link to it only for the deploy step below, and never run `db reset` or `--include-seed` against it. Dev Auth allows `http://127.0.0.1:3000/auth/callback`, `https://*-tech-2500.vercel.app/**` and `https://dev.getmimus.io/**` as redirect URLs.

**Deploying to dev.** `dev.getmimus.io` is a Preview domain (assigned to the `dev` branch in the Vercel project, so production deploys never move it). The project deploys from the CLI, so point it at each new preview by hand:

```bash
npx vercel deploy                                   # Preview build, mimus-dev env vars
npx vercel alias set <preview-url> dev.getmimus.io
```

Notes for dev:

- Calendly variables are set on **Preview only**, with `CALENDLY_OAUTH_REDIRECT_URI=https://dev.getmimus.io/api/connectors/calendly/callback` and `CALENDLY_WEBHOOK_URL=https://dev.getmimus.io/api/webhooks/calendly`. They are deliberately not on Development: `vercel env pull --environment=development` writes `.env.local`, and local Calendly needs the `localhost` redirect.
- Vercel runs cron jobs on Production only. To poll Calendly on dev, call the route yourself with the Preview `CRON_SECRET`: `curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://dev.getmimus.io/api/cron/poll-calendly`.
- Preview deployments, custom domains included, are behind Vercel Deployment Protection. A browser signed in to the Vercel team gets through. Calendly's webhook calls and the `curl` above need the `x-vercel-protection-bypass` header or query parameter (Settings → Deployment Protection → Protection Bypass for Automation), unless protection is turned off for previews.

## Deploying to Vercel

The app deploys to Vercel as a standard Next.js project against the `mimus-staging` Supabase project. Nothing in the code is tied to a host: every URL comes from env vars or the incoming request.

**What `vercel.json` schedules** (all need `CRON_SECRET`; Vercel sends it as `Authorization: Bearer ...` automatically):

| Job                          | Schedule    | What it does                                                                                                                                                       |
| ---------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/api/cron/renew-watches`    | daily 06:00 | Re-registers Gmail watches and Graph subscriptions before they expire.                                                                                             |
| `/api/cron/resume-backfills` | daily 06:30 | Restarts first imports that a function time limit cut off. The connect callbacks run the 90-day import with `maxDuration = 300`, and a busy inbox can take longer. |
| `/api/cron/embed-content`    | daily 06:45 | Embeds new and changed mail, Slack messages and events for Ask Mimus's semantic search. New connections are also embedded right after their import.                |
| `/api/cron/poll-google`      | daily 06:50 | Catches up Google accounts: mail a push missed, and calendar changes (Calendar has no push here), so moved and cancelled meetings update.                          |
| `/api/cron/poll-calendly`    | daily 07:00 | Re-syncs Calendly accounts without a webhook subscription (Calendly's Free plan has none), so new and cancelled bookings arrive.                                   |

**Morning brief and EOD digest** (`src/server/briefs/`) run from Supabase instead, because each owner picks their own local time. Migration 0040 schedules a `pg_cron` job that calls `POST /api/cron/run-briefs` every five minutes. It does nothing until both Vault secrets exist, so run this once per hosted project:

```sql
select vault.create_secret('https://getmimus.io/api/cron/run-briefs', 'briefs_cron_url');
select vault.create_secret('<that environment''s BRIEFS_CRON_SECRET>', 'briefs_cron_secret');
```

On dev, add `?x-vercel-protection-bypass=<secret>` to the URL. Each run refreshes the owner's accounts, gathers their data as that user (RLS applies), makes one model call that can only submit a report, and checks the result in code before saving it.

Each owner edits the instructions for both reports, and picks the sources for each, in **Settings → Briefs**. Owners who never edited them follow `src/server/briefs/defaultInstructions.ts`, which every customer can read, so keep real names out of it. The rules nobody can edit are in `prompt.ts`. "Change with AI" (`editInstructions.ts`) sees only that text and proposes find-and-replace edits; it saves nothing.

**Hobby vs Pro.** Hobby caps functions at 300 seconds and cron jobs at once a day, so on Hobby a large inbox finishes importing over a few days. On Hobby, Calendly bookings on a plan without webhooks also arrive only once a day. On Pro, change the `resume-backfills` and `poll-calendly` schedules to `*/15 * * * *` and raise `maxDuration` to 800 in their two `app/api/cron/*/route.ts` files and the four `app/api/connectors/*/callback/route.ts` files.

**Steps (repo owner):**

1. **Database.** Apply any new migrations to `mimus-staging`: `npx supabase link --project-ref kgaktvkwfdmrruejdodq`, then `npx supabase db push --linked --dry-run` and `npx supabase db push --linked`. Never run `db reset` or `--include-seed` against it. Relink to `mimus-dev` afterwards.
2. **Vercel project.** [vercel.com/new](https://vercel.com/new) → import `syedaliyanshahhh/Mimus`. Framework preset: Next.js (detected). Leave Fluid Compute on.
3. **Environment variables** (Production), set _before_ the first build, because `NEXT_PUBLIC_*` values are baked in at build time:
   - `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`: from the `mimus-staging` project's API settings.
   - `TOKEN_ENCRYPTION_KEY` (`openssl rand -base64 32`; keep it, because rows encrypted with it can't be read without it) and `CRON_SECRET` (`openssl rand -hex 32`).
   - `OPENAI_API_KEY`, and `ANTHROPIC_API_KEY` for the Claude fallback.
   - `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, and `GOOGLE_OAUTH_REDIRECT_URI=https://<your-app>.vercel.app/api/connectors/google/callback`.
   - Optional: `RESEND_API_KEY`/`RESEND_FROM_EMAIL` for invite emails, and the Microsoft, Slack and Calendly variables once those apps exist, each with its redirect URI on the same domain.
4. **Supabase Auth URLs** (dashboard → `mimus-staging` → Authentication → URL Configuration): set Site URL to `https://<your-app>.vercel.app` and add `https://<your-app>.vercel.app/auth/callback` to Redirect URLs. Supabase's built-in email sender is heavily rate-limited; for demos, add custom SMTP (e.g. Resend) under Authentication → Emails so auth codes aren't blocked.
5. **Google Cloud Console.** Add `https://<your-app>.vercel.app/api/connectors/google/callback` to the OAuth client's Authorized redirect URIs. Add every demo user under Audience → Test users until the app is verified.
6. **Redeploy** so the build picks up the variables, then smoke-test: sign in → Connect Google → Allow sending and booking → Ask → Propose meeting times → Approve. In Vercel's Settings → Cron Jobs, "Run" on each job should return 200.

**Preview deployments.** Magic links work on previews if Supabase's Redirect URLs also allow `https://*-<your-team>.vercel.app/**`. Connecting accounts only works on a fixed domain registered with each provider: the production domain, or `dev.getmimus.io` for providers whose dev redirect URI is registered there (Calendly).

**Still not live after deploying:** new mail streaming in. That needs the Pub/Sub topic and the push variables in "Outstanding setup" item 7–8. Until then, mail is imported once at connect.

## Outstanding setup (needs the repo owner)

Code-complete work the repo owner still needs to act on — nothing here blocks further development, but each is needed before the corresponding feature can be used end-to-end:

1. **OpenAI API key**, for live testing of Ask Mimus — set `OPENAI_API_KEY` in `.env.local`.
2. **AI spend-cap amounts** — set real `plans.ai_spend_cap_usd` values per plan (USD per calendar month). The enforcement is built; the numbers are still placeholders.
3. ✅ **Google Cloud OAuth client** — done for local development (live-tested 2026-10-09: Gmail + Calendar connected and backfilled). For a new environment: [console.cloud.google.com](https://console.cloud.google.com) → APIs & Services → Credentials → OAuth client ID ("Web application"). Provide `GOOGLE_OAUTH_CLIENT_ID`/`GOOGLE_OAUTH_CLIENT_SECRET` and register redirect URI `http://127.0.0.1:3000/api/connectors/google/callback` (or your deployed equivalent).
4. **Microsoft Entra app registration**, for live testing of the Microsoft connector — [entra.microsoft.com](https://entra.microsoft.com) → App registrations → New registration → multi-tenant ("Accounts in any organizational directory and personal Microsoft accounts"). Provide `MICROSOFT_OAUTH_CLIENT_ID`/`MICROSOFT_OAUTH_CLIENT_SECRET` and register redirect URI `http://127.0.0.1:3000/api/connectors/microsoft/callback`.
5. **Slack app**, for live testing of the Slack connector — see "Enabling Slack for users" under "Slack connector" above for the scopes, redirect URLs and distribution setting. Provide `SLACK_CLIENT_ID`/`SLACK_CLIENT_SECRET`, plus the Signing Secret from Basic Information for `SLACK_SIGNING_SECRET`. No bot token is needed: each Slack workspace's bot token is captured when someone connects it.
6. **Calendly OAuth app**, for live testing of the Calendly connector — [developer.calendly.com](https://developer.calendly.com) → My Apps → Create new app (Web). Provide `CALENDLY_CLIENT_ID`/`CALENDLY_CLIENT_SECRET` and register redirect URI `http://localhost:3000/api/connectors/calendly/callback` (Calendly refuses plain HTTP on any other host, `127.0.0.1` included). Open the app at `http://localhost:3000` to connect Calendly, so the sign-in cookie and the callback share a host. Dev uses `https://dev.getmimus.io/api/connectors/calendly/callback` (see "Deploying to dev"), and production needs its own Calendly app with the HTTPS callback.
7. **Google Cloud Pub/Sub topic**, for live Gmail push notifications (not needed for OAuth or backfill) — a topic plus a publish IAM binding for `gmail-api-push@system.gserviceaccount.com`. Set `GOOGLE_PUBSUB_TOPIC`.
8. **A deployed public HTTPS URL** — see "Deploying to Vercel" above for getting one; the cron jobs are already scheduled in `vercel.json`. Required before any provider's webhook subscription can be registered or configured at all (Gmail `watch()`, Graph `/subscriptions`, Slack's Event Subscriptions Request URL set once in the Slack app dashboard from item 5, and Calendly's per-account subscriptions registered automatically after connect), and before the renewal cron (`app/api/cron/renew-watches`) can actually be scheduled against anything. The webhook/renewal code itself is done (see "Push notifications and renewal" and the Calendly connector section above) — this is the one thing blocking all of it from running for real. Once it exists: set `GOOGLE_PUBSUB_AUDIENCE`, `GOOGLE_PUBSUB_SERVICE_ACCOUNT_EMAIL`, `MICROSOFT_GRAPH_NOTIFICATION_URL`, `MICROSOFT_GRAPH_CLIENT_STATE`, `CALENDLY_WEBHOOK_URL`, and `CALENDLY_WEBHOOK_SIGNING_KEY` and `CRON_SECRET`, point the Slack app's Event Subscriptions at `<your-url>/api/webhooks/slack/events`, and the daily `/api/cron/renew-watches` job in `vercel.json` keeps the watches alive (daily is enough margin for Gmail/Graph's renewal windows). Calendly's subscriptions don't expire, so they're registered once automatically right after connect (`app/api/connectors/calendly/callback/route.ts`) rather than needing this cron at all — see the note under "Calendly connector" above.

## Pages

Sign in to reach the app shell at these routes:

| Route                            | What it's for                                                                                                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/sky`                           | Morning-brief landing page -- greeting, KPI tiles, "needs you" items, department rows (mock data until M6)                                                    |
| `/canopy`, `/ground`             | Department kanban and per-deal detail views (mock data until M6)                                                                                              |
| Ask bar (top nav)                | Ask Mimus a question; answers come with clickable sources                                                                                                     |
| `/sources/{message\|event}/{id}` | Where a clicked source opens -- the email or calendar event, if you're allowed to see it                                                                      |
| `/members`                       | Invite teammates, change roles, remove members                                                                                                                |
| `/settings/connections`          | Connect one or more Google accounts (Gmail & Calendar) and Slack workspaces, plus Microsoft or Calendly; set each row's visibility; allow sending and booking |
| `/approvals`                     | Scheduling replies Mimus drafted: send the times, book a slot, send the Calendly link, or dismiss                                                             |
| `/settings/scheduling`           | Approval level (1–4) and scheduling rules: working hours, time zone, meeting length, buffer, notice, booking calendar                                         |
| `/billing`                       | Plans and current subscription, Stripe Checkout button, and (Owners) Manage or cancel subscription via the Stripe Billing Portal                              |
| `/feature-switches`              | Owner-only toggles for product areas (money/pipeline/projects/canopy/scheduling)                                                                              |
| `/audit-log`                     | Owner-only AI usage log: the latest 200 Ask Mimus requests with who asked, model, tokens, cost and status                                                     |

`/billing`'s checkout button calls real Stripe Checkout code but has no test-mode keys configured yet (`STRIPE_SECRET_KEY` is blank in `.env.example`) — it will error until those are added.

## Testing

```bash
npm run lint && npm run format && npm run typecheck
npm run test                      # vitest (unit + integration against local Supabase)
npx supabase test db --local      # pgTAP (schema/RLS)
npm run test:e2e                  # Playwright, against a local dev server
npm run build                     # also catches Cache Components static-shell errors
```

All of the above run on every PR via GitHub Actions (`.github/workflows/ci.yml`); `main` requires it green.

To smoke-test against the real staging Supabase project instead of local, see `npm run test:e2e:staging` (needs a `.env.staging` file, not committed).
