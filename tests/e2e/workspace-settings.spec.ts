import { expect, test } from '@playwright/test';
import { addWorkspaceMember, signIn } from './helpers';

test('owner renames the workspace and a department, and the names show up in the app', async ({
  page,
}) => {
  const ownerEmail = `e2e-ws-rename-${Date.now()}@example.com`;
  await signIn(page, ownerEmail);
  await page.goto('/settings/workspace');

  await expect(page.getByRole('heading', { name: 'Workspace' })).toBeVisible();
  await page.getByLabel('Workspace name').fill('Renamed HQ');
  await page.getByLabel('Sales').fill('Revenue');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved')).toBeVisible();

  // Reload: the names came back from the database, not client state.
  await page.reload();
  await expect(page.getByLabel('Workspace name')).toHaveValue('Renamed HQ');
  await expect(page.getByLabel('Revenue')).toHaveValue('Revenue');

  await page.getByRole('button', { name: /account menu/i }).click();
  await expect(page.getByRole('navigation', { name: 'Workspaces' })).toContainText('Renamed HQ');

  await page.goto('/canopy/sales');
  await expect(page.getByRole('link', { name: 'Revenue', exact: true })).toBeVisible();
  await expect(page.getByText('Perching on Revenue')).toBeVisible();
});

test('owner adds a custom department and renames it', async ({ page }) => {
  await signIn(page, `e2e-ws-custom-dept-${Date.now()}@example.com`);
  await page.goto('/settings/workspace');

  await page.getByLabel('New department').fill('Legal');
  await page.getByRole('button', { name: 'Add department' }).click();
  await expect(page.getByLabel('Legal', { exact: true })).toHaveValue('Legal');
  await page.reload();
  await expect(page.getByLabel('Legal', { exact: true })).toHaveValue('Legal');

  // The same name again, whatever its case, is refused.
  await page.getByLabel('New department').fill('legal');
  await page.getByRole('button', { name: 'Add department' }).click();
  await expect(page.getByText('You already have a department called Legal.')).toBeVisible();

  await page.goto('/canopy/sales');
  await page.getByRole('link', { name: 'Legal', exact: true }).click();
  await expect(page).toHaveURL(/\/canopy\/custom-[0-9a-f]{8}$/);
  await expect(page.getByText('Perching on Legal')).toBeVisible();
  await expect(page.getByText('Nothing feeds Legal yet')).toBeVisible();
  const legalUrl = page.url();

  await page.goto('/settings/workspace');
  await page.getByLabel('Legal', { exact: true }).fill('Law');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved')).toBeVisible();
  await page.goto(legalUrl);
  await expect(page.getByText('Perching on Law')).toBeVisible();

  // Blank goes back to the name it was added with.
  await page.goto('/settings/workspace');
  await page.getByLabel('Law', { exact: true }).fill('');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Legal', { exact: true })).toHaveValue('Legal');
});

test('a member sees an owner-only message instead of the form', async ({ page }) => {
  const ownerEmail = `e2e-ws-rename-owner-${Date.now()}@example.com`;
  const memberEmail = `e2e-ws-rename-member-${Date.now()}@example.com`;
  await signIn(page, ownerEmail);
  await addWorkspaceMember(ownerEmail, { email: memberEmail, role: 'member' });

  await page.context().clearCookies();
  await signIn(page, memberEmail);
  await page.goto('/settings/workspace');

  await expect(page.getByText('Only workspace owners can rename the workspace.')).toBeVisible();
  await expect(page.getByLabel('Workspace name')).toHaveCount(0);
  await expect(page.getByLabel('New department')).toHaveCount(0);
});
