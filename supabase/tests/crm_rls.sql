begin;
select plan(24);

select has_table('public', 'crm_pipelines', 'crm_pipelines table exists');
select has_table('public', 'crm_opportunities', 'crm_opportunities table exists');
select has_table('public', 'crm_stage_changes', 'crm_stage_changes table exists');

-- Owner (O) -> Manager A (MA) -> Member B (MB); Owner -> Member C (MC).
insert into auth.users (id, email) values
  ('c4000000-0000-0000-0000-00000000000f', 'owner-crm@example.com'),
  ('c4000000-0000-0000-0000-00000000000a', 'manager-crm@example.com'),
  ('c4000000-0000-0000-0000-00000000000b', 'member-b-crm@example.com'),
  ('c4000000-0000-0000-0000-00000000000c', 'member-c-crm@example.com');
insert into companies (id, name) values ('c4100000-0000-0000-0000-000000000001', 'Co CRM');
insert into workspaces (id, company_id, name)
  values ('c4200000-0000-0000-0000-000000000001', 'c4100000-0000-0000-0000-000000000001', 'WS CRM');
insert into workspace_members (id, workspace_id, user_id, role, manager_id) values
  ('c4300000-0000-0000-0000-00000000000f', 'c4200000-0000-0000-0000-000000000001', 'c4000000-0000-0000-0000-00000000000f', 'owner', null);
insert into workspace_members (id, workspace_id, user_id, role, manager_id) values
  ('c4300000-0000-0000-0000-00000000000a', 'c4200000-0000-0000-0000-000000000001', 'c4000000-0000-0000-0000-00000000000a', 'manager', 'c4300000-0000-0000-0000-00000000000f');
insert into workspace_members (id, workspace_id, user_id, role, manager_id) values
  ('c4300000-0000-0000-0000-00000000000b', 'c4200000-0000-0000-0000-000000000001', 'c4000000-0000-0000-0000-00000000000b', 'member', 'c4300000-0000-0000-0000-00000000000a'),
  ('c4300000-0000-0000-0000-00000000000c', 'c4200000-0000-0000-0000-000000000001', 'c4000000-0000-0000-0000-00000000000c', 'member', 'c4300000-0000-0000-0000-00000000000f');

-- Member B connects a Go High Level sub-account (Location id in provider_team_id).
select lives_ok(
  $$ insert into connected_accounts (id, workspace_id, owner_user_id, provider, account_type, visibility, provider_team_id)
     values ('c4400000-0000-0000-0000-000000000001', 'c4200000-0000-0000-0000-000000000001',
             'c4000000-0000-0000-0000-00000000000b', 'gohighlevel', 'crm', 'private', 'loc123') $$,
  'connected_accounts accepts provider gohighlevel / account_type crm'
);

insert into crm_pipelines (workspace_id, connected_account_id, provider_id, name, stages) values
  ('c4200000-0000-0000-0000-000000000001', 'c4400000-0000-0000-0000-000000000001', 'p1', 'Leads',
   '[{"id":"s1","name":"New","position":0},{"id":"s2","name":"Booked","position":1}]');
insert into crm_opportunities (id, workspace_id, connected_account_id, provider_id, pipeline_id, stage_id, status, monetary_value, contact_name, stage_changed_at) values
  ('c4500000-0000-0000-0000-000000000001', 'c4200000-0000-0000-0000-000000000001', 'c4400000-0000-0000-0000-000000000001', 'o1', 'p1', 's1', 'open', 1000, 'Ada', now() - interval '20 days'),
  ('c4500000-0000-0000-0000-000000000002', 'c4200000-0000-0000-0000-000000000001', 'c4400000-0000-0000-0000-000000000001', 'o2', 'p1', 's2', 'open', 500, 'Bo', now());
-- Deleted in GHL: kept for the sync, hidden from everyone.
insert into crm_opportunities (workspace_id, connected_account_id, provider_id, pipeline_id, stage_id, status, contact_name, deleted_at) values
  ('c4200000-0000-0000-0000-000000000001', 'c4400000-0000-0000-0000-000000000001', 'o3', 'p1', 's1', 'open', 'Gone', now());

-- Every new opportunity and every stage or status move is recorded.
select is((select count(*) from crm_stage_changes)::int, 3, 'an insert records the opportunity''s first stage');
update crm_opportunities set stage_id = 's2' where provider_id = 'o1';
update crm_opportunities set monetary_value = 2000 where provider_id = 'o1';
select is(
  (select count(*) from crm_stage_changes where opportunity_id = 'c4500000-0000-0000-0000-000000000001')::int, 2,
  'a stage move adds one history row, a value change adds none'
);
select is(
  (select from_stage_id || '>' || to_stage_id from crm_stage_changes
    where opportunity_id = 'c4500000-0000-0000-0000-000000000001' and from_stage_id is not null),
  's1>s2', 'the history row holds the from and to stages'
);
update crm_opportunities set status = 'won' where provider_id = 'o2';
select is(
  (select to_status from crm_stage_changes
    where opportunity_id = 'c4500000-0000-0000-0000-000000000002' order by changed_at desc, from_status nulls last limit 1),
  'won', 'a status change is recorded'
);

-- Private: only the connector.
set local role authenticated;
set local request.jwt.claims to '{"sub":"c4000000-0000-0000-0000-00000000000b","role":"authenticated"}';
select is((select count(*) from crm_pipelines)::int, 1, 'private: connector sees their pipelines');
select is((select count(*) from crm_opportunities)::int, 2, 'private: connector sees their opportunities, not deleted ones');
select is((select count(*) from crm_stage_changes)::int, 4, 'private: connector sees the history of visible opportunities');
select is(
  (select open_count from pipeline_totals(array['c4200000-0000-0000-0000-000000000001']::uuid[], now() - interval '1 day')),
  1, 'pipeline_totals counts open opportunities the caller can see'
);
select is(
  (select won_count from pipeline_totals(array['c4200000-0000-0000-0000-000000000001']::uuid[], now() - interval '1 day')),
  1, 'pipeline_totals counts wins since the given time'
);
reset role;

set local role authenticated;
set local request.jwt.claims to '{"sub":"c4000000-0000-0000-0000-00000000000f","role":"authenticated"}';
select is((select count(*) from crm_opportunities)::int, 0, 'private: even the workspace owner sees nothing');
select is(
  (select count(*) from pipeline_totals(array['c4200000-0000-0000-0000-000000000001']::uuid[], now()))::int,
  0, 'private: pipeline_totals gives the owner nothing'
);
reset role;

update connected_accounts set visibility = 'team' where id = 'c4400000-0000-0000-0000-000000000001';

set local role authenticated;
set local request.jwt.claims to '{"sub":"c4000000-0000-0000-0000-00000000000a","role":"authenticated"}';
select is((select count(*) from crm_opportunities)::int, 2, 'team: manager sees opportunities');
select is((select count(*) from crm_stage_changes)::int, 4, 'team: manager sees history');
reset role;

set local role authenticated;
set local request.jwt.claims to '{"sub":"c4000000-0000-0000-0000-00000000000c","role":"authenticated"}';
select is((select count(*) from crm_opportunities)::int, 0, 'team: unrelated member sees no opportunities');
select is((select count(*) from crm_pipelines)::int, 0, 'team: unrelated member sees no pipelines');
reset role;

update connected_accounts set visibility = 'company' where id = 'c4400000-0000-0000-0000-000000000001';
insert into connected_account_shares (connected_account_id, shared_with_user_id)
  values ('c4400000-0000-0000-0000-000000000001', 'c4000000-0000-0000-0000-00000000000c');

set local role authenticated;
set local request.jwt.claims to '{"sub":"c4000000-0000-0000-0000-00000000000c","role":"authenticated"}';
select is((select count(*) from crm_opportunities)::int, 2, 'company (shared): shared member sees opportunities');

-- Only the service role writes (the sync).
select throws_ok(
  $$ insert into crm_pipelines (workspace_id, connected_account_id, provider_id, name)
     values ('c4200000-0000-0000-0000-000000000001', 'c4400000-0000-0000-0000-000000000001', 'px', 'X') $$,
  '42501', null, 'authenticated cannot insert crm_pipelines'
);
select throws_ok(
  $$ update crm_opportunities set stage_id = 's1' $$,
  '42501', null, 'authenticated cannot update crm_opportunities'
);
select throws_ok(
  $$ delete from crm_stage_changes $$,
  '42501', null, 'authenticated cannot delete crm_stage_changes'
);
reset role;

-- Idempotency: one row per (account, provider id), so the sync can re-run.
select throws_ok(
  $$ insert into crm_opportunities (workspace_id, connected_account_id, provider_id, pipeline_id, stage_id, status)
     values ('c4200000-0000-0000-0000-000000000001', 'c4400000-0000-0000-0000-000000000001', 'o1', 'p1', 's1', 'open') $$,
  '23505', null, 'a duplicate (account, provider_id) opportunity is rejected'
);

select * from finish();
rollback;
