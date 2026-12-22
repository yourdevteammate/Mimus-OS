-- The departments a workspace uses, out of the five fixed ones (0037). An
-- Owner picks them at onboarding and can add the others later, but no one can
-- remove one: there is no delete or update grant. No row, no department.

create table public.workspace_departments (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  slug text not null check (slug in ('sales', 'finance', 'operations', 'marketing', 'people')),
  added_at timestamptz not null default now(),
  primary key (workspace_id, slug)
);

alter table public.workspace_departments enable row level security;

create policy select_workspace_departments on public.workspace_departments
  for select using (get_workspace_role(workspace_id, auth.uid()) is not null);
create policy add_workspace_departments on public.workspace_departments
  for insert with check (get_workspace_role(workspace_id, auth.uid()) = 'owner');

revoke update, delete, truncate on public.workspace_departments from anon, authenticated;

-- Every workspace there is today keeps all five.
insert into public.workspace_departments (workspace_id, slug)
select w.id, d.slug
from public.workspaces w
cross join unnest(array['sales', 'finance', 'operations', 'marketing', 'people']) as d (slug);

-- So does any workspace made later, however it's made;
-- create_company_with_owner() then trims it to the owner's pick.
create function public.seed_workspace_departments()
returns trigger
security definer
set search_path = public
language plpgsql
as $$
begin
  insert into workspace_departments (workspace_id, slug)
  select new.id, d.slug
  from unnest(array['sales', 'finance', 'operations', 'marketing', 'people']) as d (slug);
  return new;
end;
$$;
revoke all on function public.seed_workspace_departments() from public, anon, authenticated;

create trigger seed_workspace_departments
  after insert on public.workspaces
  for each row execute function public.seed_workspace_departments();

-- As in 0026, plus the departments picked.
drop function public.create_company_with_owner(uuid, text, text);

create function create_company_with_owner(
  p_user_id uuid,
  p_company_name text,
  p_workspace_name text,
  p_departments text[] default '{sales,finance,operations,marketing,people}'
)
returns uuid
security definer
set search_path = public
language plpgsql
as $$
declare
  v_company_name text := trim(coalesce(p_company_name, ''));
  v_workspace_name text := trim(coalesce(p_workspace_name, ''));
  v_company_id uuid;
  v_workspace_id uuid;
  v_all text[] := '{sales,finance,operations,marketing,people}';
begin
  if v_company_name = '' then
    raise exception 'Company name is required';
  end if;
  if length(v_company_name) > 100 then
    raise exception 'Company name must be 100 characters or fewer';
  end if;
  if v_workspace_name = '' then
    raise exception 'Workspace name is required';
  end if;
  if length(v_workspace_name) > 100 then
    raise exception 'Workspace name must be 100 characters or fewer';
  end if;
  if coalesce(cardinality(p_departments), 0) = 0 then
    raise exception 'Pick at least one department';
  end if;
  if exists (select 1 from unnest(p_departments) d where d not in (select unnest(v_all))) then
    raise exception 'Unknown department';
  end if;
  if not exists (select 1 from auth.users where id = p_user_id) then
    raise exception 'User not found';
  end if;

  insert into companies (name) values (v_company_name)
  returning id into v_company_id;

  insert into workspaces (company_id, name) values (v_company_id, v_workspace_name)
  returning id into v_workspace_id;

  insert into workspace_members (workspace_id, user_id, role)
  values (v_workspace_id, p_user_id, 'owner');

  -- The trigger gave it all five; keep only those picked. Nobody else can
  -- remove one.
  delete from workspace_departments
  where workspace_id = v_workspace_id and slug <> all (p_departments);

  return v_workspace_id;
end;
$$;

revoke all on function create_company_with_owner(uuid, text, text, text[])
  from public, anon, authenticated;
