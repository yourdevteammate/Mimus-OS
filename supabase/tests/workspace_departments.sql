-- Departments a workspace uses (0044): picked at onboarding, added later by
-- an Owner, never removed. Custom ones (0046) follow the same rules.
begin;
select plan(28);

insert into auth.users (id, email) values
  ('d1000000-0000-0000-0000-000000000001', 'dep-owner@example.com'),
  ('d1000000-0000-0000-0000-000000000002', 'dep-manager@example.com'),
  ('d1000000-0000-0000-0000-000000000003', 'dep-member@example.com'),
  ('d1000000-0000-0000-0000-000000000004', 'dep-outsider@example.com');

create temp table ws as
  select create_company_with_owner('d1000000-0000-0000-0000-000000000001', 'Dep Co', 'General',
                                   '{sales,people}') as id;
grant select on ws to authenticated;
insert into workspace_members (workspace_id, user_id, role)
  select id, 'd1000000-0000-0000-0000-000000000002'::uuid, 'manager' from ws
  union all select id, 'd1000000-0000-0000-0000-000000000003'::uuid, 'member' from ws;

create function pg_temp.slugs() returns text[] language sql as $$
  select coalesce(array_agg(slug order by slug), '{}') from workspace_departments
  where workspace_id = (select id from ws) $$;

select is(pg_temp.slugs(), '{people,sales}', 'onboarding keeps only the departments picked');
select throws_ok(
  $$ select create_company_with_owner('d1000000-0000-0000-0000-000000000001', 'Co', 'G', '{}') $$,
  'Pick at least one department', 'onboarding needs at least one department');
select throws_ok(
  $$ select create_company_with_owner('d1000000-0000-0000-0000-000000000001', 'Co', 'G', '{legal}') $$,
  'Unknown department', 'and only known ones');

-- A workspace made any other way starts with all five.
insert into companies (id, name) values ('d2000000-0000-0000-0000-000000000001', 'Other Co');
insert into workspaces (id, company_id, name)
  values ('d3000000-0000-0000-0000-000000000001', 'd2000000-0000-0000-0000-000000000001', 'WS');
select is(
  (select count(*)::int from workspace_departments
   where workspace_id = 'd3000000-0000-0000-0000-000000000001'),
  5, 'a new workspace starts with all five');

set local role authenticated;
set local request.jwt.claims to '{"sub":"d1000000-0000-0000-0000-000000000003","role":"authenticated"}';
select is(pg_temp.slugs(), '{people,sales}', 'a member sees the departments');
select throws_ok(
  $$ insert into workspace_departments (workspace_id, slug) select id, 'finance' from ws $$,
  '42501', null, 'a member cannot add one');
select throws_ok(
  $$ insert into workspace_departments (workspace_id, slug, name)
     select id, 'custom-0000000a', 'Legal' from ws $$,
  '42501', null, 'a member cannot add a custom one');

set local request.jwt.claims to '{"sub":"d1000000-0000-0000-0000-000000000002","role":"authenticated"}';
select is(pg_temp.slugs(), '{people,sales}', 'a manager sees them');
select throws_ok(
  $$ insert into workspace_departments (workspace_id, slug) select id, 'finance' from ws $$,
  '42501', null, 'a manager cannot add one');
select throws_ok(
  $$ insert into workspace_departments (workspace_id, slug, name)
     select id, 'custom-0000000a', 'Legal' from ws $$,
  '42501', null, 'a manager cannot add a custom one');

set local request.jwt.claims to '{"sub":"d1000000-0000-0000-0000-000000000004","role":"authenticated"}';
select is(pg_temp.slugs(), '{}', 'an outsider sees none');
select throws_ok(
  $$ insert into workspace_departments (workspace_id, slug, name)
     select id, 'custom-0000000a', 'Legal' from ws $$,
  '42501', null, 'an outsider cannot add a custom one');

set local request.jwt.claims to '{"sub":"d1000000-0000-0000-0000-000000000001","role":"authenticated"}';
select lives_ok(
  $$ insert into workspace_departments (workspace_id, slug) select id, 'finance' from ws $$,
  'an owner adds one');
select is(pg_temp.slugs(), '{finance,people,sales}', 'and it is there');
select throws_ok(
  $$ delete from workspace_departments where workspace_id = (select id from ws) $$,
  '42501', null, 'not even an owner can remove one');
select throws_ok(
  $$ update workspace_departments set slug = 'marketing' where workspace_id = (select id from ws) $$,
  '42501', null, 'or swap one for another');
select throws_ok(
  $$ insert into workspace_departments (workspace_id, slug)
     values ('d3000000-0000-0000-0000-000000000001', 'sales') $$,
  '42501', null, 'an owner cannot add to a workspace they are not in');

-- Custom departments.
select lives_ok(
  $$ insert into workspace_departments (workspace_id, slug, name)
     select id, 'custom-0000000a', 'Legal' from ws $$,
  'an owner adds a custom department');
select throws_ok(
  $$ insert into workspace_departments (workspace_id, slug, name)
     select id, 'custom-0000000b', '   ' from ws $$,
  '23514', null, 'a custom department needs a name');
select throws_ok(
  $$ insert into workspace_departments (workspace_id, slug, name)
     select id, 'custom-0000000b', null from ws $$,
  '23514', null, 'and not a missing one');
select throws_ok(
  $$ insert into workspace_departments (workspace_id, slug, name)
     select id, 'custom-0000000b', repeat('x', 41) from ws $$,
  '23514', null, 'of at most 40 characters');
select throws_ok(
  $$ insert into workspace_departments (workspace_id, slug, name)
     select id, 'legal', 'Legal' from ws $$,
  '23514', null, 'its slug must be a generated one');
select throws_ok(
  $$ insert into workspace_departments (workspace_id, slug, name)
     select id, 'marketing', 'Promo' from ws $$,
  '23514', null, 'a built-in department takes no name here');
select throws_ok(
  $$ delete from workspace_departments where slug = 'custom-0000000a' $$,
  '42501', null, 'an owner cannot remove a custom one');
select throws_ok(
  $$ update workspace_departments set name = 'Law' where slug = 'custom-0000000a' $$,
  '42501', null, 'or change its row');
select throws_ok(
  $$ insert into workspace_departments (workspace_id, slug, name)
     values ('d3000000-0000-0000-0000-000000000001', 'custom-0000000c', 'Legal') $$,
  '42501', null, 'or add one to a workspace they are not in');

set local request.jwt.claims to '{"sub":"d1000000-0000-0000-0000-000000000003","role":"authenticated"}';
select is(
  (select name from workspace_departments where slug = 'custom-0000000a'),
  'Legal', 'a member sees the custom department');
set local request.jwt.claims to '{"sub":"d1000000-0000-0000-0000-000000000004","role":"authenticated"}';
select is(pg_temp.slugs(), '{}', 'an outsider still sees none');

select * from finish();
rollback;
