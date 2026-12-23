begin;
select plan(13);

insert into auth.users (id, email) values
  ('c7000000-0000-0000-0000-00000000000f', 'owner@example.com'),
  ('c7000000-0000-0000-0000-00000000000a', 'manager@example.com'),
  ('c7000000-0000-0000-0000-00000000000b', 'member@example.com'),
  ('c7000000-0000-0000-0000-00000000000c', 'outsider@example.com');
insert into companies (id, name) values
  ('d7000000-0000-0000-0000-000000000001', 'Co'),
  ('d7000000-0000-0000-0000-000000000002', 'Other Co');
insert into workspaces (id, company_id, name) values
  ('e7000000-0000-0000-0000-000000000001', 'd7000000-0000-0000-0000-000000000001', 'WS'),
  ('e7000000-0000-0000-0000-000000000002', 'd7000000-0000-0000-0000-000000000002', 'Other WS');
insert into workspace_members (workspace_id, user_id, role) values
  ('e7000000-0000-0000-0000-000000000001', 'c7000000-0000-0000-0000-00000000000f', 'owner'),
  ('e7000000-0000-0000-0000-000000000001', 'c7000000-0000-0000-0000-00000000000a', 'manager'),
  ('e7000000-0000-0000-0000-000000000001', 'c7000000-0000-0000-0000-00000000000b', 'member'),
  ('e7000000-0000-0000-0000-000000000002', 'c7000000-0000-0000-0000-00000000000c', 'owner');

set local role authenticated;

-- Workspace name: owner only.
set local request.jwt.claims to '{"sub":"c7000000-0000-0000-0000-00000000000a","role":"authenticated"}';
update workspaces set name = 'Manager WS' where id = 'e7000000-0000-0000-0000-000000000001';
set local request.jwt.claims to '{"sub":"c7000000-0000-0000-0000-00000000000b","role":"authenticated"}';
update workspaces set name = 'Member WS' where id = 'e7000000-0000-0000-0000-000000000001';
reset role;
select is(
  (select name from workspaces where id = 'e7000000-0000-0000-0000-000000000001'),
  'WS',
  'manager and member sessions: cannot rename the workspace'
);

set local role authenticated;
set local request.jwt.claims to '{"sub":"c7000000-0000-0000-0000-00000000000f","role":"authenticated"}';
update workspaces set name = 'Renamed' where id = 'e7000000-0000-0000-0000-000000000001';
select is(
  (select name from workspaces where id = 'e7000000-0000-0000-0000-000000000001'),
  'Renamed',
  'owner session: can rename the workspace'
);
select throws_ok(
  $$ update workspaces set company_id = 'd7000000-0000-0000-0000-000000000002'
     where id = 'e7000000-0000-0000-0000-000000000001' $$,
  '42501',
  null,
  'owner session: cannot move the workspace to another company'
);
select throws_ok(
  $$ update workspaces set name = '   ' where id = 'e7000000-0000-0000-0000-000000000001' $$,
  '23514',
  null,
  'owner session: cannot set a blank workspace name'
);
update workspaces set name = 'Hijacked' where id = 'e7000000-0000-0000-0000-000000000002';
reset role;
select is(
  (select name from workspaces where id = 'e7000000-0000-0000-0000-000000000002'),
  'Other WS',
  'owner session: cannot rename a workspace they do not own'
);

-- Department names: owner writes, members read, outsiders see nothing.
set local role authenticated;
set local request.jwt.claims to '{"sub":"c7000000-0000-0000-0000-00000000000f","role":"authenticated"}';
insert into workspace_department_names (workspace_id, slug, name)
  values ('e7000000-0000-0000-0000-000000000001', 'sales', 'Revenue');
select is(
  (select name from workspace_department_names
   where workspace_id = 'e7000000-0000-0000-0000-000000000001' and slug = 'sales'),
  'Revenue',
  'owner session: can name a department'
);
select throws_ok(
  $$ insert into workspace_department_names (workspace_id, slug, name)
     values ('e7000000-0000-0000-0000-000000000001', 'legal', 'Legal') $$,
  '23503',
  null,
  'owner session: cannot name an unknown department'
);
insert into workspace_departments (workspace_id, slug, name)
  values ('e7000000-0000-0000-0000-000000000001', 'custom-0000000a', 'Legal');
select lives_ok(
  $$ insert into workspace_department_names (workspace_id, slug, name)
     values ('e7000000-0000-0000-0000-000000000001', 'custom-0000000a', 'Law') $$,
  'owner session: can rename a custom department'
);
select throws_ok(
  $$ insert into workspace_department_names (workspace_id, slug, name)
     values ('e7000000-0000-0000-0000-000000000001', 'finance', '') $$,
  '23514',
  null,
  'owner session: cannot set a blank department name'
);

set local request.jwt.claims to '{"sub":"c7000000-0000-0000-0000-00000000000b","role":"authenticated"}';
select is(
  (select count(*)::int from workspace_department_names
   where workspace_id = 'e7000000-0000-0000-0000-000000000001'),
  2,
  'member session: can read department names'
);
select throws_ok(
  $$ insert into workspace_department_names (workspace_id, slug, name)
     values ('e7000000-0000-0000-0000-000000000001', 'people', 'Humans') $$,
  'new row violates row-level security policy for table "workspace_department_names"',
  'member session: cannot name a department'
);

set local request.jwt.claims to '{"sub":"c7000000-0000-0000-0000-00000000000a","role":"authenticated"}';
update workspace_department_names set name = 'Manager Sales'
  where workspace_id = 'e7000000-0000-0000-0000-000000000001';
set local request.jwt.claims to '{"sub":"c7000000-0000-0000-0000-00000000000c","role":"authenticated"}';
select is(
  (select count(*)::int from workspace_department_names
   where workspace_id = 'e7000000-0000-0000-0000-000000000001'),
  0,
  'outsider session: sees no department names of another workspace'
);
reset role;
select is(
  (select name from workspace_department_names
   where workspace_id = 'e7000000-0000-0000-0000-000000000001' and slug = 'sales'),
  'Revenue',
  'manager session: cannot rename a department'
);

select * from finish();
rollback;
