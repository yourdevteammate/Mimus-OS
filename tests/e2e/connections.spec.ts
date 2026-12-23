import { createServiceClient } from '@/src/db/service';
import { expect, test, type Page } from '@playwright/test';
import { addWorkspaceMember, seedConnectedAccount, signIn } from './helpers';

// Google's OAuth client is app-level config set once per deployment: a dev
// machine usually has it in .env.local, CI never does. The page must
// handle both, so these tests assert whichever state applies.
const googleConfigured = Boolean(
  process.env.GOOGLE_OAUTH_CLIENT_ID &&
  process.env.GOOGLE_OAUTH_CLIENT_SECRET &&
  process.env.GOOGLE_OAUTH_REDIRECT_URI,
);
const meetingNotesConfigured = {
  fireflies: Boolean(
    process.env.FIREFLIES_OAUTH_CLIENT_ID && process.env.FIREFLIES_OAUTH_REDIRECT_URI,
  ),
  granola: Boolean(process.env.GRANOLA_OAUTH_CLIENT_ID && process.env.GRANOLA_OAUTH_REDIRECT_URI),
};
const slackConfigured = Boolean(
  process.env.SLACK_CLIENT_ID &&
  process.env.SLACK_CLIENT_SECRET &&
  process.env.SLACK_OAUTH_REDIRECT_URI,
);

const tile = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

// Accounts and their controls sit behind Manage on each tile.
async function openManage(page: Page, name = 'Gmail & Google Calendar') {
  await tile(page, name).getByText('Manage', { exact: true }).click();
}

test('changing a connected account visibility and disconnecting persists through RLS', async ({
  page,
}) => {
  const email = `e2e-connections-${Date.now()}@example.com`;
  await signIn(page, email);
  await seedConnectedAccount(email);

  await page.goto('/settings/connections');
  await openManage(page);

  const row = page.getByRole('listitem').filter({ hasText: 'Google Gmail' });
  await expect(row).toBeVisible();
  await expect(page.getByRole('group', { name: email })).toBeVisible();
  await expect(row.getByRole('combobox', { name: 'Visibility' })).toHaveValue('private');

  await row.getByRole('combobox', { name: 'Visibility' }).selectOption('team');
  await expect(row.getByRole('combobox', { name: 'Visibility' })).toHaveValue('team');

  // Reload to prove the change was persisted through the real RLS-respecting
  // write path (this page uses the signed-in user's own session, not a
  // service-role bypass), not just held in client-side state. The select's
  // onChange fires the update as an unawaited Server Action call, so retry
  // the reload+check instead of assuming it has already landed.
  let rowAfterReload = page.getByRole('listitem').filter({ hasText: 'Google Gmail' });
  await expect(async () => {
    await page.reload();
    await openManage(page);
    rowAfterReload = page.getByRole('listitem').filter({ hasText: 'Google Gmail' });
    await expect(rowAfterReload.getByRole('combobox', { name: 'Visibility' })).toHaveValue('team');
  }).toPass({ timeout: 10_000 });

  await rowAfterReload.getByRole('button', { name: /disconnect/i }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'Google Gmail' })).toHaveCount(0);
});

test('several Google accounts each show as Google Gmail and Google Calendar under their address', async ({
  page,
}) => {
  const email = `e2e-connections-multi-${Date.now()}@example.com`;
  const work = `work-${Date.now()}@example.com`;
  const personal = `personal-${Date.now()}@example.com`;
  await signIn(page, email);
  for (const externalAccountId of [work, personal]) {
    await seedConnectedAccount(email, { accountType: 'email', externalAccountId });
    await seedConnectedAccount(email, { accountType: 'calendar', externalAccountId });
  }

  await page.goto('/settings/connections');
  await openManage(page);

  for (const address of [work, personal]) {
    const group = page.getByRole('group', { name: address });
    await expect(group.getByRole('listitem').filter({ hasText: 'Google Gmail' })).toHaveCount(1);
    await expect(group.getByRole('listitem').filter({ hasText: 'Google Calendar' })).toHaveCount(1);
  }

  if (googleConfigured) {
    await expect(page.getByRole('link', { name: /add another google account/i })).toHaveAttribute(
      'href',
      '/api/connectors/google/start',
    );
  }
});

test('the Connect Google account link points at the OAuth start route when Google is configured', async ({
  page,
}) => {
  const email = `e2e-connections-link-${Date.now()}@example.com`;
  await signIn(page, email);

  await page.goto('/settings/connections');
  await expect(page.getByRole('heading', { name: 'Gmail & Google Calendar' })).toBeVisible();

  if (googleConfigured) {
    await expect(page.getByRole('link', { name: /connect google account/i })).toHaveAttribute(
      'href',
      '/api/connectors/google/start',
    );
  } else {
    await expect(page.getByText(/google connection isn't set up/i)).toBeVisible();
    await expect(page.getByRole('link', { name: /connect google account/i })).toHaveCount(0);
  }
});

test('several Slack workspaces each show as their own named connection', async ({ page }) => {
  const email = `e2e-connections-slack-${Date.now()}@example.com`;
  await signIn(page, email);
  const workspaces = [
    { id: `T_ACME_${Date.now()}`, name: 'Acme Corp', domain: 'acme.slack.com' },
    { id: `T_GLOBEX_${Date.now()}`, name: 'Globex', domain: 'globex.slack.com' },
  ];
  for (const workspace of workspaces) {
    await seedConnectedAccount(email, {
      provider: 'slack',
      externalAccountId: 'U_E2E',
      providerTeamId: workspace.id,
      providerTeamName: workspace.name,
      providerTeamDomain: workspace.domain,
    });
  }

  await page.goto('/settings/connections');
  await expect(page.getByRole('heading', { name: 'Slack', exact: true })).toBeVisible();
  await openManage(page, 'Slack');

  for (const workspace of workspaces) {
    const group = page.getByRole('group', { name: workspace.name });
    await expect(group.getByText(workspace.domain)).toBeVisible();
    await expect(group.getByRole('listitem').filter({ hasText: 'Slack' })).toHaveCount(1);
  }

  if (slackConfigured) {
    await expect(page.getByRole('link', { name: /add another slack workspace/i })).toHaveAttribute(
      'href',
      '/api/connectors/slack/start',
    );
  } else {
    await expect(page.getByRole('link', { name: /add another slack/i })).toHaveCount(0);
  }
});

test('the Connect Slack workspace link points at the OAuth start route when Slack is configured', async ({
  page,
}) => {
  const email = `e2e-connections-slack-link-${Date.now()}@example.com`;
  await signIn(page, email);

  await page.goto('/settings/connections');

  if (slackConfigured) {
    await expect(page.getByRole('link', { name: /connect slack workspace/i })).toHaveAttribute(
      'href',
      '/api/connectors/slack/start',
    );
  } else {
    await expect(page.getByText(/slack connection isn't set up/i)).toBeVisible();
    await expect(page.getByRole('link', { name: /connect slack/i })).toHaveCount(0);
  }
});

test('an own Google account offers “Allow sending and booking” until it has the write permissions', async ({
  page,
}) => {
  test.skip(!googleConfigured, 'The OAuth link only shows when Google is configured');
  const email = `e2e-connections-write-${Date.now()}@example.com`;
  const readOnly = `readonly-${Date.now()}@example.com`;
  const writable = `writable-${Date.now()}@example.com`;
  await signIn(page, email);
  const read = [
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/calendar.readonly',
  ];
  const write = [
    'https://www.googleapis.com/auth/gmail.send',
    'https://www.googleapis.com/auth/calendar.events',
  ];
  for (const accountType of ['email', 'calendar'] as const) {
    await seedConnectedAccount(email, { accountType, externalAccountId: readOnly, scopes: read });
    await seedConnectedAccount(email, {
      accountType,
      externalAccountId: writable,
      scopes: [...read, ...write],
    });
  }

  await page.goto('/settings/connections');
  await openManage(page);

  const allow = page
    .getByRole('group', { name: readOnly })
    .getByRole('link', { name: 'Allow sending and booking' });
  await expect(allow).toHaveAttribute(
    'href',
    `/api/connectors/google/start?access=write&account=${encodeURIComponent(readOnly)}`,
  );
  await expect(
    page.getByRole('group', { name: writable }).getByText('Can send and book'),
  ).toBeVisible();
});

test('a read-only workspace can still set an account back to Private and disconnect it', async ({
  page,
}) => {
  const email = `e2e-connections-readonly-${Date.now()}@example.com`;
  await signIn(page, email);
  const accountId = await seedConnectedAccount(email);

  const supabase = createServiceClient();
  const { data: account } = await supabase
    .from('connected_accounts')
    .update({ visibility: 'team' })
    .eq('id', accountId)
    .select('workspace_id')
    .single()
    .throwOnError();
  await supabase
    .from('workspace_subscriptions')
    .insert({ workspace_id: account!.workspace_id, status: 'past_due' })
    .throwOnError();

  await page.goto('/settings/connections');
  await openManage(page);
  const row = page.getByRole('listitem').filter({ hasText: 'Google Gmail' });
  await row.getByRole('combobox', { name: 'Visibility' }).selectOption('private');
  await expect(row.getByRole('alert')).toHaveCount(0);
  await expect(async () => {
    await page.reload();
    await openManage(page);
    await expect(
      page
        .getByRole('listitem')
        .filter({ hasText: 'Google Gmail' })
        .getByRole('combobox', { name: 'Visibility' }),
    ).toHaveValue('private');
  }).toPass({ timeout: 10_000 });

  await page
    .getByRole('listitem')
    .filter({ hasText: 'Google Gmail' })
    .getByRole('button', { name: /disconnect/i })
    .click();
  await expect(page.getByRole('listitem').filter({ hasText: 'Google Gmail' })).toHaveCount(0);
});

test('a Member is only offered Private for their own account', async ({ page }) => {
  const stamp = Date.now();
  const ownerEmail = `e2e-connections-owner-${stamp}@example.com`;
  const memberEmail = `e2e-connections-member-${stamp}@example.com`;
  await signIn(page, ownerEmail);
  await addWorkspaceMember(ownerEmail, { email: memberEmail, role: 'member' });

  await page.context().clearCookies();
  await signIn(page, memberEmail);
  await seedConnectedAccount(memberEmail);
  await page.goto('/settings/connections');
  await openManage(page);

  const select = page
    .getByRole('listitem')
    .filter({ hasText: 'Google Gmail' })
    .getByRole('combobox', { name: 'Visibility' });
  await expect(select).toHaveValue('private');
  await expect(select.locator('option[value="team"]')).toBeDisabled();
  await expect(select.locator('option[value="company"]')).toBeDisabled();
});

test('Connect Stripe explains when the Stripe App is not set up on this deployment', async ({
  page,
}) => {
  test.skip(
    Boolean(process.env.STRIPE_APP_CLIENT_ID),
    'The Stripe App is configured here, so the link goes to Stripe instead',
  );
  await signIn(page, `e2e-connections-stripe-${Date.now()}@example.com`);
  await page.goto('/settings/connections');

  await page.getByRole('link', { name: 'Connect Stripe' }).click();
  await page.waitForURL(/error=stripe_not_configured/);
  await expect(
    page.getByText("Stripe connection isn't set up on this deployment yet."),
  ).toBeVisible();
});

test('Fireflies and Granola connect with a pasted key, and a blank key is refused', async ({
  page,
}) => {
  await signIn(page, `e2e-connections-notes-${Date.now()}@example.com`);
  await page.goto('/settings/connections');

  // Each key form sits behind a link on its own tile.
  for (const name of ['Fireflies', 'Granola']) {
    await tile(page, name).getByText('Connect with an API key').click();
  }
  const fireflies = page.getByLabel('Connect Fireflies meeting notes');
  const granola = page.getByLabel('Connect Granola meeting notes');
  await expect(fireflies).toBeVisible();
  await expect(granola).toBeVisible();

  // Spaces pass the browser's required check; the server trims and refuses
  // them without calling Fireflies.
  await fireflies.fill('   ');
  await fireflies
    .locator('xpath=ancestor::form')
    .getByRole('button', { name: 'Connect with key' })
    .click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Paste your Fireflies API key.' }),
  ).toBeVisible();
});

test('Connect Fireflies and Connect Granola sign in through OAuth when it is set up here', async ({
  page,
}) => {
  await signIn(page, `e2e-connections-notes-oauth-${Date.now()}@example.com`);
  await page.goto('/settings/connections');

  for (const [provider, label] of [
    ['fireflies', 'Connect Fireflies'],
    ['granola', 'Connect Granola'],
  ] as const) {
    const link = page.getByRole('link', { name: label, exact: true });
    if (meetingNotesConfigured[provider]) {
      await expect(link).toHaveAttribute('href', `/api/connectors/${provider}/start`);
    } else {
      await expect(link).toHaveCount(0);
    }
  }
});

test('a cancelled Fireflies sign-in comes back with its message', async ({ page }) => {
  await signIn(page, `e2e-connections-notes-denied-${Date.now()}@example.com`);
  await page.goto('/api/connectors/fireflies/callback?error=access_denied');
  await page.waitForURL(/error=fireflies_denied/);
  await expect(
    page.getByRole('alert').filter({ hasText: 'Fireflies connection was cancelled.' }),
  ).toBeVisible();
});

test('a connected tile shows its status, a disabled Connect button and Sync again', async ({
  page,
}) => {
  const email = `e2e-connections-tile-${Date.now()}@example.com`;
  await signIn(page, email);
  await seedConnectedAccount(email, { provider: 'stripe', providerTeamName: 'Acme Payments' });
  await page.goto('/settings/connections');

  const stripe = tile(page, 'Stripe');
  await expect(stripe.getByRole('button', { name: 'Connected' })).toBeDisabled();
  await expect(stripe.getByRole('button', { name: 'Sync Stripe again' })).toBeEnabled();
  await expect(stripe.getByRole('link', { name: 'Connect Stripe' })).toHaveCount(0);
  await expect(stripe.getByRole('link', { name: 'Add another Stripe account' })).toBeHidden();
  await openManage(page, 'Stripe');
  await expect(stripe.getByRole('link', { name: 'Add another Stripe account' })).toBeVisible();

  const quickbooks = tile(page, 'QuickBooks');
  await expect(quickbooks.getByText('Not connected')).toBeVisible();
  await expect(quickbooks.getByRole('link', { name: 'Connect QuickBooks' })).toBeVisible();
  await expect(quickbooks.getByRole('button', { name: /sync/i })).toHaveCount(0);

  // Just seeded, so its first import counts as still running: no provider call.
  await stripe.getByRole('button', { name: 'Sync Stripe again' }).click();
  await expect(stripe.getByRole('status')).toContainText('Try again in a few minutes');
});

test('an account that needs reconnecting offers Reconnect instead of Connected', async ({
  page,
}) => {
  const email = `e2e-connections-reauth-${Date.now()}@example.com`;
  await signIn(page, email);
  await seedConnectedAccount(email, { provider: 'stripe', status: 'needs_reauth' });
  await page.goto('/settings/connections');

  const stripe = tile(page, 'Stripe');
  await expect(stripe.getByRole('link', { name: 'Reconnect Stripe' })).toHaveAttribute(
    'href',
    '/api/connectors/stripe/start',
  );
  await expect(stripe.getByRole('button', { name: /connected|sync/i })).toHaveCount(0);
});

test('a teammate’s shared account does not stop you connecting your own', async ({ page }) => {
  const stamp = Date.now();
  const ownerEmail = `e2e-connections-share-owner-${stamp}@example.com`;
  const memberEmail = `e2e-connections-share-member-${stamp}@example.com`;
  await signIn(page, ownerEmail);
  await addWorkspaceMember(ownerEmail, { email: memberEmail, role: 'member' });
  // The workspace owner can see a member's Company account.
  await seedConnectedAccount(memberEmail, { provider: 'stripe', visibility: 'company' });

  await page.goto('/settings/connections?connected=stripe');

  const stripe = tile(page, 'Stripe');
  await expect(stripe.getByText('Connected by a teammate')).toBeVisible();
  await expect(stripe.getByRole('link', { name: 'Connect Stripe' })).toBeVisible();
  await expect(stripe.getByRole('button', { name: /sync/i })).toHaveCount(0);
  await expect(page.getByText(/Stripe is connected/)).toHaveCount(0);
});

test('coming back from a successful sign-in confirms it, only when the account exists', async ({
  page,
}) => {
  const email = `e2e-connections-success-${Date.now()}@example.com`;
  await signIn(page, email);

  await page.goto('/settings/connections?connected=slack');
  await expect(tile(page, 'Slack')).toBeVisible();
  await expect(page.getByText(/Slack is connected/)).toHaveCount(0);

  await seedConnectedAccount(email, { provider: 'slack', providerTeamName: 'Acme Corp' });
  await page.reload();
  const message = page.getByRole('status').filter({ hasText: 'Slack is connected.' });
  await expect(message).toBeVisible();
  await message.getByRole('link', { name: 'Dismiss' }).click();
  await expect(message).toHaveCount(0);
});

test('onboarding shows what is already connected', async ({ page }) => {
  const email = `e2e-connections-onboarding-${Date.now()}@example.com`;
  await signIn(page, email);
  await seedConnectedAccount(email);
  await page.goto('/onboarding/connect');

  const google = tile(page, 'Gmail & Google Calendar');
  await expect(google.getByRole('button', { name: 'Connected' })).toBeDisabled();
  await expect(page.getByRole('link', { name: 'Connect Microsoft' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Continue' })).toHaveAttribute('href', '/sky');
});
