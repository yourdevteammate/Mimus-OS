-- Go High Level as a read-only CRM source. One connected_accounts row per
-- GHL sub-account (Location): its id in external_account_id and
-- provider_team_id, its name in provider_team_name. Pipelines and their
-- opportunities (one contact on one pipeline) are synced here, and every
-- stage or status move is kept in crm_stage_changes for the digests and the
-- Ground timeline. Same RLS as every synced table: can_see_connected_account.
alter table public.connected_accounts drop constraint connected_accounts_provider_check;
alter table public.connected_accounts add constraint connected_accounts_provider_check
  check (provider in ('google', 'microsoft', 'slack', 'calendly', 'quickbooks', 'stripe', 'fireflies', 'granola', 'gohighlevel'));
alter table public.connected_accounts drop constraint connected_accounts_account_type_check;
alter table public.connected_accounts add constraint connected_accounts_account_type_check
  check (account_type in ('email', 'calendar', 'slack', 'scheduling', 'accounting', 'payments', 'meetings', 'crm'));

create table public.crm_pipelines (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  connected_account_id uuid not null references public.connected_accounts (id) on delete cascade,
  provider_id text not null,
  name text not null,
  stages jsonb not null default '[]'::jsonb, -- ordered [{id, name, position}]
  raw jsonb not null default '{}'::jsonb,
  deleted_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (connected_account_id, provider_id)
);
create index on public.crm_pipelines (workspace_id);

create table public.crm_opportunities (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  connected_account_id uuid not null references public.connected_accounts (id) on delete cascade,
  provider_id text not null,
  pipeline_id text not null, -- GHL pipeline id (crm_pipelines.provider_id)
  stage_id text not null,    -- GHL stage id, one of that pipeline's stages
  status text not null check (status in ('open', 'won', 'lost', 'abandoned')),
  name text,
  monetary_value numeric,
  currency text,
  contact_provider_id text,
  contact_name text,
  contact_email text,
  contact_phone text,
  contact_tags text[] not null default '{}',
  assigned_to_name text,
  source text,
  stage_changed_at timestamptz,  -- GHL lastStageChangeAt
  status_changed_at timestamptz, -- GHL lastStatusChangeAt
  provider_created_at timestamptz,
  provider_updated_at timestamptz,
  raw jsonb not null default '{}'::jsonb,
  deleted_at timestamptz,        -- gone from GHL: kept out of reads, not purged
  updated_at timestamptz not null default now(),
  unique (connected_account_id, provider_id)
);
create index on public.crm_opportunities (workspace_id, status);
create index on public.crm_opportunities (connected_account_id, pipeline_id);
create index on public.crm_opportunities (contact_email);

create table public.crm_stage_changes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  connected_account_id uuid not null references public.connected_accounts (id) on delete cascade,
  opportunity_id uuid not null references public.crm_opportunities (id) on delete cascade,
  pipeline_id text not null,
  from_stage_id text, -- null: the opportunity was first seen
  to_stage_id text not null,
  from_status text,
  to_status text not null,
  changed_at timestamptz not null
);
create index on public.crm_stage_changes (workspace_id, changed_at);
create index on public.crm_stage_changes (opportunity_id, changed_at);

-- Records history from whatever writes opportunities (poll or webhook), so
-- every path gets it. Uses GHL's own change times when it sends them.
create function public.record_crm_stage_change()
returns trigger
security definer
set search_path = public
language plpgsql
as $$
begin
  if tg_op = 'UPDATE'
     and new.stage_id is not distinct from old.stage_id
     and new.status is not distinct from old.status then
    return new;
  end if;
  insert into crm_stage_changes (
    workspace_id, connected_account_id, opportunity_id, pipeline_id,
    from_stage_id, to_stage_id, from_status, to_status, changed_at
  ) values (
    new.workspace_id, new.connected_account_id, new.id, new.pipeline_id,
    case when tg_op = 'UPDATE' then old.stage_id end, new.stage_id,
    case when tg_op = 'UPDATE' then old.status end, new.status,
    case
      when tg_op = 'INSERT' then
        coalesce(greatest(new.stage_changed_at, new.status_changed_at), new.provider_created_at, now())
      else coalesce(
        greatest(
          case when new.stage_changed_at is distinct from old.stage_changed_at then new.stage_changed_at end,
          case when new.status_changed_at is distinct from old.status_changed_at then new.status_changed_at end
        ),
        now()
      )
    end
  );
  return new;
end;
$$;
revoke all on function public.record_crm_stage_change() from public, anon, authenticated;

create trigger record_crm_stage_change
  after insert or update on public.crm_opportunities
  for each row execute function public.record_crm_stage_change();

alter table public.crm_pipelines enable row level security;
alter table public.crm_opportunities enable row level security;
alter table public.crm_stage_changes enable row level security;

create policy select_crm_pipelines on public.crm_pipelines
  for select using (deleted_at is null and can_see_connected_account(connected_account_id, auth.uid()));
create policy select_crm_opportunities on public.crm_opportunities
  for select using (deleted_at is null and can_see_connected_account(connected_account_id, auth.uid()));
-- History follows its opportunity: hidden once that is deleted.
create policy select_crm_stage_changes on public.crm_stage_changes
  for select using (
    can_see_connected_account(connected_account_id, auth.uid())
    and exists (select 1 from crm_opportunities o where o.id = opportunity_id and o.deleted_at is null)
  );

-- Select-only for users; the sync writes as the service role.
revoke insert, update, delete, truncate on public.crm_pipelines, public.crm_opportunities,
  public.crm_stage_changes from anon, authenticated;

-- Pipeline totals per workspace and currency, summed in Postgres. SECURITY
-- INVOKER, so the tables' RLS decides which opportunities count, exactly as
-- for a direct select. Won/lost count moves into that status since p_since;
-- stalled is open and unmoved for 14 days.
create function public.pipeline_totals(p_workspace_ids uuid[], p_since timestamptz)
returns table (
  workspace_id uuid,
  currency text,
  open_count int,
  open_value numeric,
  stalled_count int,
  won_count int,
  won_value numeric,
  lost_count int
)
language sql
stable
security invoker
set search_path = public
as $$
  with recent as (
    select distinct on (c.opportunity_id) c.opportunity_id, c.to_status
    from crm_stage_changes c
    where c.workspace_id = any (p_workspace_ids)
      and c.changed_at >= p_since
      and c.to_status in ('won', 'lost')
      and c.from_status is distinct from c.to_status
    order by c.opportunity_id, c.changed_at desc
  )
  select
    o.workspace_id,
    coalesce(o.currency, ''),
    (count(*) filter (where o.status = 'open'))::int,
    coalesce(sum(o.monetary_value) filter (where o.status = 'open'), 0),
    (count(*) filter (
      where o.status = 'open'
        and coalesce(o.stage_changed_at, o.provider_created_at, o.updated_at) < now() - interval '14 days'
    ))::int,
    (count(*) filter (where r.to_status = 'won' and o.status = 'won'))::int,
    coalesce(sum(o.monetary_value) filter (where r.to_status = 'won' and o.status = 'won'), 0),
    (count(*) filter (where r.to_status = 'lost' and o.status = 'lost'))::int
  from crm_opportunities o
  left join recent r on r.opportunity_id = o.id
  where o.workspace_id = any (p_workspace_ids)
    and o.deleted_at is null
  group by o.workspace_id, coalesce(o.currency, '')
$$;

revoke execute on function public.pipeline_totals(uuid[], timestamptz) from public, anon;
grant execute on function public.pipeline_totals(uuid[], timestamptz) to authenticated;
