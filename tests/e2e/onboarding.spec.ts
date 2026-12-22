import { createServiceClient } from '@/src/db/service';
import { expect, test } from '@playwright/test';
import {
  acceptTermsOnPage,
  clearMailbox,
  completeOnboardingOnPage,
  enterCode,
  latestEmailCode,
  nextOnboardingStep,
  signIn,
  TEST_PASSWORD,
} from './helpers';

async function membershipsOf(email: string) {
  const supabase = createServiceClient();
  const { data: profile } = await supabase
    .from('profiles')
    .select('id')
    .eq('email', email)
    .single()
    .throwOnError();
  const { data } = await supabase
    .from('workspace_members')
    .select('workspace_id, role, workspaces(name, companies(name))')
    .eq('user_id', profile!.id)
    .throwOnError();
  return data!;
}

test('a new user names their company before reaching the app', async ({ page }) => {
  const email = `e2e-onboarding-${Date.now()}@example.com`;

  await signIn(page, email, { onboard: false });

  await expect(page).toHaveURL(/\/onboarding$/);
  // Signing up alone creates nothing.
  expect(await membershipsOf(email)).toHaveLength(0);

  // The app shell sends them back here until they finish.
  await page.goto('/sky');
  await expect(page).toHaveURL(/\/onboarding$/);

  // A blank name is rejected with a message, not a crash.
  await page.getByLabel('Company name').fill('   ');
  // Scoped to the form: Next's route announcer is also role=alert. Retried:
  // a click before hydration does nothing.
  await expect(async () => {
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.locator('form').getByRole('alert')).toHaveText('Company name is required', {
      timeout: 2000,
    });
  }).toPass();

  await page.getByLabel('Workspace name').fill('Leadership');
  await completeOnboardingOnPage(page, 'Northwind Traders');

  expect(await membershipsOf(email)).toEqual([
    expect.objectContaining({
      role: 'owner',
      workspaces: { name: 'Leadership', companies: { name: 'Northwind Traders' } },
    }),
  ]);

  // Done: the app no longer sends them back, and /onboarding now offers
  // another company (reached from the account menu's switcher).
  await page.goto('/sky');
  await expect(page).toHaveURL(/\/sky$/);
  await page.goto('/onboarding');
  await expect(page.getByRole('heading', { name: 'Create a new company' })).toBeVisible();
});

test('a new owner picks and renames departments, then can only add more', async ({ page }) => {
  const email = `e2e-onboarding-depts-${Date.now()}@example.com`;
  await signIn(page, email, { onboard: false });

  await page.getByLabel('Company name').fill('Fabrikam');
  await nextOnboardingStep(page);
  await page.getByRole('checkbox', { name: 'Finance' }).uncheck();
  await page.getByRole('checkbox', { name: 'Marketing' }).uncheck();
  await page.getByLabel('Name for People').fill('Team');
  await page.getByRole('button', { name: 'Create company' }).click();

  await expect(page).toHaveURL(/\/onboarding\/connect$/);
  await expect(page.getByRole('link', { name: 'Connect Google' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Connect Microsoft' })).toBeVisible();
  await page.getByRole('link', { name: 'Skip for now' }).click();
  await expect(page).toHaveURL(/\/sky$/);

  const [{ workspace_id: workspaceId }] = await membershipsOf(email);
  const { data } = await createServiceClient()
    .from('workspace_departments')
    .select('slug')
    .eq('workspace_id', workspaceId)
    .order('slug')
    .throwOnError();
  expect(data).toEqual([{ slug: 'operations' }, { slug: 'people' }, { slug: 'sales' }]);

  // A department it doesn't use opens the first one it does.
  await page.goto('/canopy/finance');
  await expect(page).toHaveURL(/\/canopy\/sales$/);
  await expect(page.getByRole('link', { name: 'Team', exact: true })).toBeVisible();

  await page.goto('/settings/workspace');
  await expect(page.getByRole('button', { name: /remove/i })).toHaveCount(0);
  await page.getByRole('button', { name: 'Add Finance' }).click();
  await expect(page.getByRole('button', { name: 'Add Finance' })).toHaveCount(0);
  await expect(page.getByLabel('Finance')).toHaveValue('Finance');
  await page.goto('/canopy/finance');
  await expect(page).toHaveURL(/\/canopy\/finance$/);
});

test('an invitee joins the inviting workspace without ever seeing onboarding', async ({ page }) => {
  const ownerEmail = `e2e-onboarding-owner-${Date.now()}@example.com`;
  const inviteeEmail = `e2e-onboarding-invitee-${Date.now()}@example.com`;
  await signIn(page, ownerEmail);
  const [{ workspace_id: workspaceId }] = await membershipsOf(ownerEmail);

  const supabase = createServiceClient();
  const token = `e2e-onboarding-${Date.now()}`;
  await supabase
    .from('invites')
    .insert({
      workspace_id: workspaceId,
      email: inviteeEmail,
      role: 'member',
      token,
      expires_at: new Date(Date.now() + 60 * 60_000).toISOString(),
    })
    .throwOnError();

  await page.context().clearCookies();
  await clearMailbox();
  await page.goto(`/invite/${token}`);
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: /create an account/i }).click();
  await expect(page.getByRole('heading', { name: /create your account/i })).toBeVisible();
  await page.getByLabel('Email').fill(inviteeEmail);
  await page.getByLabel('Password', { exact: true }).fill(TEST_PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await enterCode(page, await latestEmailCode(inviteeEmail, /confirm/i));

  await expect(page).toHaveURL(/\/accept-terms\?next=%2Finvite%2F/);
  await acceptTermsOnPage(page);
  await expect(page.getByText(/joined the workspace/i)).toBeVisible();

  expect(await membershipsOf(inviteeEmail)).toEqual([
    expect.objectContaining({ workspace_id: workspaceId, role: 'member' }),
  ]);
});
