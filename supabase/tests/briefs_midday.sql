-- Midday digest (0043): a third kind, claimed like the other two.
begin;
select plan(5);

insert into auth.users (id, email) values
  ('e5000000-0000-0000-0000-000000000001', 'md-owner@example.com');
insert into companies (id, name) values ('e6000000-0000-0000-0000-000000000001', 'Midday Co');
insert into workspaces (id, company_id, name)
  values ('e7000000-0000-0000-0000-000000000001', 'e6000000-0000-0000-0000-000000000001', 'WS');
insert into workspace_members (workspace_id, user_id, role)
  values ('e7000000-0000-0000-0000-000000000001', 'e5000000-0000-0000-0000-000000000001', 'owner');
-- UTC owner, so local time is the timestamp.
insert into brief_settings (workspace_id, user_id, midday_enabled)
  values ('e7000000-0000-0000-0000-000000000001', 'e5000000-0000-0000-0000-000000000001', true);

select is(
  (select midday_time from brief_settings where user_id = 'e5000000-0000-0000-0000-000000000001'),
  '12:30'::time, 'midday defaults to 12:30');

create function pg_temp.claimed(p_now timestamptz) returns setof text language sql as $$
  select kind from claim_due_briefs(50, p_now)
  where workspace_id = 'e7000000-0000-0000-0000-000000000001' $$;

select is((select count(*)::int from pg_temp.claimed('2030-12-20 12:29Z')), 0, 'not before 12:30');
select results_eq($$ select * from pg_temp.claimed('2030-12-20 12:30Z') $$,
  array['midday'], 'a midday report is claimed at 12:30');
select is((select count(*)::int from pg_temp.claimed('2030-12-20 12:35Z')), 0, 'not claimed twice');

set local role authenticated;
set local request.jwt.claims to '{"sub":"e5000000-0000-0000-0000-000000000001","role":"authenticated"}';
select is((select count(*)::int from brief_reports where kind = 'midday'), 1, 'the owner sees it');

select * from finish();
rollback;
