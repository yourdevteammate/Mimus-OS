import { createServiceClient } from '@/src/db/service';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

async function membership(email: string) {
  const supabase = createServiceClient();
  const { data: profile } = await supabase
    .from('profiles')
    .select('id')
    .eq('email', email)
    .single()
    .throwOnError();
  const { data } = await supabase
    .from('workspace_members')
    .select('workspace_id, user_id')
    .eq('user_id', profile!.id)
    .single()
    .throwOnError();
  return data as { workspace_id: string; user_id: string };
}

test('an owner turns the brief on, reads a report and ignores an item', async ({ page }) => {
  const email = `e2e-briefs-owner-${Date.now()}@example.com`;
  await signIn(page, email);

  await page.goto('/briefs');
  await expect(page.getByText('No reports yet')).toBeVisible();
  const mine = await membership(email);
  await createServiceClient()
    .from('connected_accounts')
    .insert({
      workspace_id: mine.workspace_id,
      owner_user_id: mine.user_id,
      provider: 'google',
      account_type: 'calendar',
    })
    .throwOnError();
  await page.getByRole('link', { name: 'Set up briefs' }).click();
  await page.getByRole('checkbox', { name: 'Morning brief', exact: true }).check();
  await page.getByLabel('Morning brief time').fill('06:30');
  await page.getByRole('checkbox', { name: 'Midday digest', exact: true }).check();
  await expect(page.getByLabel('Midday digest time')).toHaveValue('12:30');
  // Connected sources start on; the rest can't be ticked.
  const calendar = page.getByRole('checkbox', { name: 'Google Calendar in the EOD digest' });
  await expect(calendar).toBeChecked();
  await calendar.uncheck();
  await expect(page.getByRole('checkbox', { name: 'Slack in the Morning brief' })).toBeDisabled();
  const instructions = page.getByRole('textbox', { name: /^Instructions/ });
  await expect(instructions).toHaveValue(/^RULES FOR EVERY REPORT/);
  await instructions.fill('Only mail from clients.');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved');
  await page.reload();
  await expect(page.getByRole('checkbox', { name: 'Morning brief', exact: true })).toBeChecked();
  await expect(page.getByLabel('Morning brief time')).toHaveValue('06:30');
  await expect(page.getByRole('checkbox', { name: 'Midday digest', exact: true })).toBeChecked();
  await expect(calendar).not.toBeChecked();
  await expect(instructions).toHaveValue('Only mail from clients.');

  const supabase = createServiceClient();
  const item = {
    thread_key: 'email:e2e',
    tier: 'today',
    heading: 'Clients',
    counterparty: 'Sam at Client',
    status_line: 'Asked for the lease on Dec 20.',
    ball: 'me',
    action: 'Send the signed lease.',
  };
  const { data: saved } = await supabase
    .from('brief_items')
    .insert({ ...mine, ...item })
    .select('id')
    .single()
    .throwOnError();
  await supabase
    .from('brief_reports')
    .insert({
      ...mine,
      kind: 'morning',
      day: new Date().toISOString().slice(0, 10),
      status: 'ok',
      coverage: ['Slack: not read, needs reconnecting.'],
      content: {
        timeZone: 'UTC',
        items: [
          {
            ...item,
            id: saved!.id,
            due_on: null,
            critical: true,
            draft: 'reply',
            messageId: null,
          },
        ],
        meetings: [],
        moreCallItems: 0,
        stripePulse: null,
        mrr: null,
        ignored: 'Promos.',
      },
    })
    .throwOnError();

  await page.goto('/sky');
  await page.getByRole('link', { name: 'Open Morning brief' }).click();
  await expect(page.getByText('1. Sam at Client')).toBeVisible();
  await expect(page.getByText('Slack: not read, needs reconnecting.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Draft reply: Sam at Client' })).toHaveAttribute(
    'href',
    /^\/ask\?q=Draft%20a%20reply/,
  );

  await page.getByRole('button', { name: 'Ignore: Sam at Client' }).click();
  await expect(page.getByRole('button', { name: 'Undo: Sam at Client' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Undo: Sam at Client' })).toBeVisible();

  await page
    .getByRole('navigation', { name: 'Reports' })
    .getByRole('link', { name: 'Midday digest' })
    .click();
  await expect(page.getByRole('heading', { name: 'Midday digest' })).toBeVisible();
});

test('a member is told briefs are for owners', async ({ page, browser }) => {
  const ownerEmail = `e2e-briefs-owner2-${Date.now()}@example.com`;
  const memberEmail = `e2e-briefs-member-${Date.now()}@example.com`;
  await signIn(page, ownerEmail);
  const supabase = createServiceClient();
  const { data: created } = await supabase.auth.admin.createUser({
    email: memberEmail,
    email_confirm: true,
  });
  await supabase
    .from('workspace_members')
    .insert({
      workspace_id: (await membership(ownerEmail)).workspace_id,
      user_id: created!.user!.id,
      role: 'member',
    })
    .throwOnError();

  const memberContext = await browser.newContext();
  const memberPage = await memberContext.newPage();
  await signIn(memberPage, memberEmail);
  for (const path of ['/briefs', '/settings/briefs']) {
    await memberPage.goto(path);
    await expect(memberPage.getByText('Only workspace owners get briefs.')).toBeVisible();
  }
  await expect(memberPage.getByRole('checkbox')).toHaveCount(0);
  await memberContext.close();
});
