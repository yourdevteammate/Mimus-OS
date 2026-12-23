import { createServiceClient } from '@/src/db/service';
import { expect, type Page } from '@playwright/test';

const MAILPIT_URL = 'http://127.0.0.1:54324';

export async function clearMailbox(): Promise<void> {
  await fetch(`${MAILPIT_URL}/api/v1/messages`, { method: 'DELETE' });
}

// Sign-up and password-reset emails carry a 6-digit code. Matched by
// subject as well as address, since a reset follows a sign-up to the same
// inbox and Mailpit lists newest first.
export async function latestEmailCode(toAddress: string, subject: RegExp): Promise<string> {
  let messageId: string | undefined;

  await expect
    .poll(
      async () => {
        const res = await fetch(`${MAILPIT_URL}/api/v1/messages`);
        const data = await res.json();
        const match = data.messages?.find(
          (m: { To: { Address: string }[]; Subject: string }) =>
            m.To.some((to) => to.Address === toAddress) && subject.test(m.Subject),
        );
        messageId = match?.ID;
        return Boolean(messageId);
      },
      { timeout: 15_000 },
    )
    .toBe(true);

  const message = await (await fetch(`${MAILPIT_URL}/api/v1/message/${messageId}`)).json();
  const code = /\b\d{6}\b/.exec(message.Text ?? message.HTML ?? '')?.[0];
  if (!code) throw new Error(`No 6-digit code in email to ${toAddress}`);
  return code;
}

export const TEST_PASSWORD = 'e2e-correct-horse-42';

// Fills the code step (which submits itself on the sixth digit).
export async function enterCode(page: Page, code: string): Promise<void> {
  await page.getByLabel('6-digit code').fill(code);
}

// Invite emails go through Resend, not Supabase Auth's SMTP, so they never
// land in local Mailpit the way auth codes do -- and no environment here
// (local or CI) has a real Resend key configured yet. Read the token
// straight from the DB instead, the same way vitest fixtures already use
// the service client for setup that doesn't need to go through RLS.
export async function latestInviteToken(email: string): Promise<string> {
  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from('invites')
    .select('token')
    .eq('email', email)
    .eq('status', 'pending')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  if (!data) throw new Error(`No pending invite found for ${email}`);
  return data.token as string;
}

// Seeds a connected_accounts row directly via the service client, standing
// in for a real Google OAuth round-trip -- no environment here (local or
// CI) has a real Google Cloud project configured yet, so e2e coverage of
// the connections page's visibility-toggle/disconnect flows seeds data
// this way rather than driving the actual OAuth consent screen. Must run
// after the user has signed in at least once, since the workspace doesn't
// exist until auto-provisioning runs on their first sign-in.
export async function seedConnectedAccount(
  email: string,
  {
    provider = 'google',
    accountType = provider === 'slack'
      ? 'slack'
      : provider === 'quickbooks'
        ? 'accounting'
        : provider === 'stripe'
          ? 'payments'
          : 'email',
    externalAccountId = email,
    providerTeamId = null,
    providerTeamName = null,
    providerTeamDomain = null,
    scopes = null,
    status = 'connected',
    visibility = 'private',
  }: {
    provider?: 'google' | 'microsoft' | 'slack' | 'quickbooks' | 'stripe';
    accountType?: 'email' | 'calendar' | 'slack' | 'accounting' | 'payments';
    scopes?: string[] | null;
    status?: 'connected' | 'needs_reauth';
    visibility?: 'private' | 'team' | 'company';
    externalAccountId?: string;
    providerTeamId?: string | null;
    providerTeamName?: string | null;
    providerTeamDomain?: string | null;
  } = {},
): Promise<string> {
  const supabase = createServiceClient();
  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('id')
    .eq('email', email)
    .single();
  if (profileError) throw profileError;

  const { data: membership, error: membershipError } = await supabase
    .from('workspace_members')
    .select('workspace_id')
    .eq('user_id', profile!.id)
    .single();
  if (membershipError) throw membershipError;

  const { data: account, error: accountError } = await supabase
    .from('connected_accounts')
    .insert({
      workspace_id: membership!.workspace_id,
      owner_user_id: profile!.id,
      provider,
      account_type: accountType,
      external_account_id: externalAccountId,
      provider_team_id: providerTeamId,
      provider_team_name: providerTeamName,
      provider_team_domain: providerTeamDomain,
      scopes,
      status,
      visibility,
    })
    .select('id')
    .single();
  if (accountError) throw accountError;

  return account!.id as string;
}

// Gets a user signed in through the real form. A new address signs up and
// confirms with the emailed code; an address that already exists (e.g. made
// by addWorkspaceMember) gets TEST_PASSWORD set and signs in with it.
export async function signIn(
  page: Page,
  email: string,
  { acceptTerms = true, onboard = true }: { acceptTerms?: boolean; onboard?: boolean } = {},
): Promise<void> {
  const supabase = createServiceClient();
  const { data: existing } = await supabase
    .from('profiles')
    .select('id')
    .eq('email', email)
    .maybeSingle();

  if (existing) {
    await supabase.auth.admin.updateUserById(existing.id as string, { password: TEST_PASSWORD });
    await page.goto('/sign-in');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(TEST_PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  } else {
    await page.goto('/sign-in?mode=sign-up');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(TEST_PASSWORD);
    await page.getByRole('button', { name: 'Create account' }).click();
    await enterCode(page, await latestEmailCode(email, /confirm/i));
  }
  await page.waitForURL((url) => url.pathname !== '/sign-in' && url.pathname !== '/');

  // First sign-in stops at the clickwrap (tests/e2e/terms.spec.ts covers it
  // on its own); most specs just need to get past it.
  if (acceptTerms && new URL(page.url()).pathname === '/accept-terms') {
    await acceptTermsOnPage(page);
  }

  // A new user with no workspace names their company next
  // (tests/e2e/onboarding.spec.ts covers it on its own).
  if (onboard && new URL(page.url()).pathname === '/onboarding') {
    await completeOnboardingOnPage(page, `Company of ${email}`);
  }
}

// "Next" is client-side: a click before hydration does nothing, so retry.
export async function nextOnboardingStep(page: Page): Promise<void> {
  await expect(async () => {
    await page.getByRole('button', { name: 'Next', exact: true }).click({ timeout: 2000 });
    await expect(page.getByRole('button', { name: 'Create company' })).toBeVisible({
      timeout: 2000,
    });
  }).toPass();
}

// Company, then departments (all five, as given), then skips connecting.
export async function completeOnboardingOnPage(page: Page, companyName: string): Promise<void> {
  await page.getByLabel('Company name').fill(companyName);
  await nextOnboardingStep(page);
  await page.getByRole('button', { name: 'Create company' }).click();
  await page.waitForURL((url) => url.pathname === '/onboarding/connect');
  await page.getByRole('link', { name: 'Skip for now' }).click();
  await page.waitForURL((url) => url.pathname === '/sky');
}

export async function acceptTermsOnPage(page: Page): Promise<void> {
  await page.getByLabel(/i agree to the terms of service/i).check();
  await page.getByLabel(/i am 18 or older/i).check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL((url) => url.pathname !== '/' && url.pathname !== '/accept-terms');
}

// An incoming email in one of the user's own connected accounts, for
// pages that act on a stored message.
export async function seedInboundMessage(
  connectedAccountId: string,
  { subject, fromEmail, fromName }: { subject: string; fromEmail: string; fromName: string },
): Promise<string> {
  const { upsertMessage } = await import('@/src/server/shared/normalize');
  const supabase = createServiceClient();
  const { data: account, error } = await supabase
    .from('connected_accounts')
    .select('workspace_id')
    .eq('id', connectedAccountId)
    .single();
  if (error) throw error;
  return upsertMessage(account.workspace_id, connectedAccountId, {
    providerMessageId: `e2e-${Date.now()}-${Math.random()}`,
    threadId: `e2e-thread-${Date.now()}`,
    subject,
    bodyText: 'Could we find 30 minutes next week?',
    direction: 'inbound',
    sentAt: new Date().toISOString(),
    from: { email: fromEmail, displayName: fromName },
  });
}

// Adds a teammate straight into the signed-in owner's workspace (an auth
// user, their profile and an active membership), skipping the invite round
// trip for specs that only need someone to already be on the team.
export async function addWorkspaceMember(
  ownerEmail: string,
  { email, role }: { email: string; role: 'manager' | 'member' },
): Promise<{ userId: string; membershipId: string }> {
  const supabase = createServiceClient();
  const { data: owner, error: ownerError } = await supabase
    .from('profiles')
    .select('id')
    .eq('email', ownerEmail)
    .single();
  if (ownerError) throw ownerError;
  const { data: ownerMembership, error: membershipError } = await supabase
    .from('workspace_members')
    .select('workspace_id')
    .eq('user_id', owner.id)
    .single();
  if (membershipError) throw membershipError;

  const { data: created, error: createError } = await supabase.auth.admin.createUser({
    email,
    email_confirm: true,
  });
  if (createError) throw createError;
  const userId = created.user.id;

  // The profile itself comes from the auth.users trigger (migration 0026).
  const { data: membership } = await supabase
    .from('workspace_members')
    .insert({ workspace_id: ownerMembership.workspace_id, user_id: userId, role })
    .select('id')
    .single()
    .throwOnError();
  return { userId, membershipId: membership!.id as string };
}

// Stands in for POST /api/agent/ask (no AI key in CI) and writes what that
// route persists -- the thread and both messages of each turn -- so /ask
// pages render it back. The route's own persistence is covered in vitest
// (tests/server/agent/threads.test.ts).
export async function workspaceOf(email: string): Promise<{ userId: string; workspaceId: string }> {
  const service = createServiceClient();
  const { data: profile } = await service
    .from('profiles')
    .select('id')
    .eq('email', email)
    .single()
    .throwOnError();
  const { data: membership } = await service
    .from('workspace_members')
    .select('workspace_id')
    .eq('user_id', profile!.id)
    .single()
    .throwOnError();
  return { userId: profile!.id as string, workspaceId: membership!.workspace_id as string };
}

export function stubAsk(page: Page, owner: { userId: string; workspaceId: string }) {
  const service = createServiceClient();
  const requests: { question: string; threadId?: string }[] = [];
  return {
    requests,
    route: page.route('**/api/agent/ask', async (route) => {
      const body = route.request().postDataJSON() as { question: string; threadId?: string };
      requests.push(body);
      let threadId = body.threadId;
      if (!threadId) {
        const { data } = await service
          .from('ai_threads')
          .insert({ workspace_id: owner.workspaceId, user_id: owner.userId, title: body.question })
          .select('id')
          .single()
          .throwOnError();
        threadId = data!.id as string;
      }
      const answer = `Answer to: ${body.question}`;
      const row = { thread_id: threadId, workspace_id: owner.workspaceId, user_id: owner.userId };
      await service
        .from('ai_thread_messages')
        .insert({ ...row, role: 'user', content: body.question })
        .throwOnError();
      await service
        .from('ai_thread_messages')
        .insert({ ...row, role: 'assistant', content: answer })
        .throwOnError();
      const events = [
        { type: 'thread', threadId },
        { type: 'status', text: 'Searching email…' },
        { type: 'delta', text: 'Answer to: ' },
        {
          type: 'done',
          result: {
            status: 'ok',
            answer,
            sources: [],
            module: 'lookup',
            tier: 'fast',
            logId: 'x',
            threadId,
          },
        },
      ];
      await route.fulfill({
        contentType: 'application/x-ndjson',
        body: events.map((event) => JSON.stringify(event)).join('\n') + '\n',
      });
    }),
  };
}
