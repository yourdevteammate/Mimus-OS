-- Morning brief / EOD digest (0040): private to one owner each, and
-- claimed at most once per owner, kind and local day.
begin;
select plan(23);

insert into auth.users (id, email) values
  ('e1000000-0000-0000-0000-000000000001', 'br-owner@example.com'),
  ('e1000000-0000-0000-0000-000000000002', 'br-owner2@example.com'),
  ('e1000000-0000-0000-0000-000000000003', 'br-manager@example.com'),
  ('e1000000-0000-0000-0000-000000000004', 'br-member@example.com');
insert into companies (id, name) values ('e2000000-0000-0000-0000-000000000001', 'Brief Co');
insert into workspaces (id, company_id, name)
  values ('e3000000-0000-0000-0000-000000000001', 'e2000000-0000-0000-0000-000000000001', 'WS');
insert into connected_accounts (id, workspace_id, owner_user_id, provider, account_type, visibility) values
  ('e4000000-0000-0000-0000-000000000001', 'e3000000-0000-0000-0000-000000000001',
   'e1000000-0000-0000-0000-000000000001', 'google', 'calendar', 'private'),
  ('e4000000-0000-0000-0000-000000000002', 'e3000000-0000-0000-0000-000000000001',
   'e1000000-0000-0000-0000-000000000002', 'google', 'calendar', 'company');
insert into workspace_members (workspace_id, user_id, role) values
  ('e3000000-0000-0000-0000-000000000001', 'e1000000-0000-0000-0000-000000000001', 'owner'),
  ('e3000000-0000-0000-0000-000000000001', 'e1000000-0000-0000-0000-000000000002', 'owner'),
  ('e3000000-0000-0000-0000-000000000001', 'e1000000-0000-0000-0000-000000000003', 'manager'),
  ('e3000000-0000-0000-0000-000000000001', 'e1000000-0000-0000-0000-000000000004', 'member');

select is(
  (select count(*)::int from pg_class
    where oid in ('public.brief_settings'::regclass, 'public.brief_reports'::regclass,
                  'public.brief_items'::regclass) and relrowsecurity),
  3, 'RLS is enabled on all three tables');

set local role authenticated;
set local request.jwt.claims to '{"sub":"e1000000-0000-0000-0000-000000000001","role":"authenticated"}';
select lives_ok(
  $$ insert into brief_settings (workspace_id, user_id, morning_enabled, morning_time, eod_enabled, eod_time)
     values ('e3000000-0000-0000-0000-000000000001', 'e1000000-0000-0000-0000-000000000001',
             true, '06:00', false, '17:00') $$,
  'an owner saves their own settings');
select lives_ok(
  $$ update brief_settings set sunday_calendar_account_id = 'e4000000-0000-0000-0000-000000000001' $$,
  'an owner picks their own calendar for the Sunday batch');
select throws_ok(
  $$ update brief_settings set sunday_calendar_account_id = 'e4000000-0000-0000-0000-000000000002' $$,
  '42501', null, 'an owner cannot pick a calendar shared by someone else');
select throws_ok(
  $$ insert into brief_settings (workspace_id, user_id)
     values ('e3000000-0000-0000-0000-000000000001', 'e1000000-0000-0000-0000-000000000002') $$,
  '42501', null, 'an owner cannot save settings for another owner');
select throws_ok(
  $$ select * from claim_due_briefs(5) $$,
  '42501', null, 'signed-in users cannot claim runs');

set local request.jwt.claims to '{"sub":"e1000000-0000-0000-0000-000000000004","role":"authenticated"}';
select throws_ok(
  $$ insert into brief_settings (workspace_id, user_id)
     values ('e3000000-0000-0000-0000-000000000001', 'e1000000-0000-0000-0000-000000000004') $$,
  '42501', null, 'a member cannot turn briefs on');

-- Claiming. Los Angeles is UTC-8 in December and UTC-7 in July.
reset role;
insert into scheduling_rules (workspace_id, user_id, time_zone)
  values ('e3000000-0000-0000-0000-000000000001', 'e1000000-0000-0000-0000-000000000001', 'America/Los_Angeles');
create function pg_temp.claimed(p_now timestamptz) returns int language sql as $$
  select count(*)::int from claim_due_briefs(50, p_now)
  where workspace_id = 'e3000000-0000-0000-0000-000000000001' $$;

select is(pg_temp.claimed('2030-12-20 13:59Z'), 0, 'not before 06:00 local');
select is(pg_temp.claimed('2030-12-20 14:00Z'), 1, 'claimed at 06:00 local in winter');
select is(
  (select day from brief_reports where user_id = 'e1000000-0000-0000-0000-000000000001'),
  '2030-12-20'::date, 'the report is dated by the local day');
select is(pg_temp.claimed('2030-12-20 14:05Z'), 0, 'not claimed twice while running');
select is(pg_temp.claimed('2030-12-20 14:11Z'), 1, 'a stuck run is retried');
select is(pg_temp.claimed('2030-12-20 14:30Z'), 0, 'but only once');
select is(pg_temp.claimed('2030-07-20 13:00Z'), 1, 'claimed at 06:00 local in summer');
select is(pg_temp.claimed('2030-12-21 18:01Z'), 0, 'a run over four hours late is skipped');
update brief_reports set status = 'ok';
select is(pg_temp.claimed('2030-12-20 15:00Z'), 0, 'a finished report is never rerun');
update workspace_members set role = 'manager'
  where user_id = 'e1000000-0000-0000-0000-000000000001';
select is(pg_temp.claimed('2030-12-22 14:00Z'), 0, 'someone who is no longer an owner gets none');
update workspace_members set role = 'owner'
  where user_id = 'e1000000-0000-0000-0000-000000000001';

insert into brief_items (workspace_id, user_id, thread_key, tier, heading, counterparty, status_line, ball)
  values ('e3000000-0000-0000-0000-000000000001', 'e1000000-0000-0000-0000-000000000001',
          'email:t1', 'today', 'Admin', 'Landlord', 'Wants the lease', 'me');

set local role authenticated;
set local request.jwt.claims to '{"sub":"e1000000-0000-0000-0000-000000000001","role":"authenticated"}';
select is((select count(*)::int from brief_reports), 2, 'the owner reads their own reports');
select lives_ok($$ update brief_items set status = 'ignored' $$, 'the owner can ignore an item');
select is((select status from brief_items), 'ignored', 'and it sticks');

set local request.jwt.claims to '{"sub":"e1000000-0000-0000-0000-000000000002","role":"authenticated"}';
select is(
  (select count(*)::int from brief_reports) + (select count(*)::int from brief_items)
    + (select count(*)::int from brief_settings), 0, 'another owner sees nothing');
set local request.jwt.claims to '{"sub":"e1000000-0000-0000-0000-000000000003","role":"authenticated"}';
select is(
  (select count(*)::int from brief_reports) + (select count(*)::int from brief_items)
    + (select count(*)::int from brief_settings), 0, 'a manager sees nothing');
set local request.jwt.claims to '{"sub":"e1000000-0000-0000-0000-000000000004","role":"authenticated"}';
select is(
  (select count(*)::int from brief_reports) + (select count(*)::int from brief_items)
    + (select count(*)::int from brief_settings), 0, 'a member sees nothing');

select * from finish();
rollback;
