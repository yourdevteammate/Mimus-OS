-- The Morning brief and EOD digest: two scheduled reports a workspace owner
-- can turn on. Everything here is private to that one owner, like
-- ai_day_summaries (0031): it's written from their own mail and calendar.

create table public.brief_settings (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  morning_enabled boolean not null default false,
  morning_time time not null default '06:00',
  eod_enabled boolean not null default false,
  eod_time time not null default '17:00',
  -- Business headings, in the order the report shows them.
  headings text[] not null default '{}',
  -- A meeting whose title or attendees contain one of these is never read.
  skip_meetings text[] not null
    default '{legal,immigration,medical,family,personal,coaching,investor}',
  -- Standing instructions in the owner's own words.
  instructions text not null default '' check (char_length(instructions) <= 8000),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

-- One report per owner, kind and local day. content is the report as it was
-- written; an item's current state lives in brief_items.
create table public.brief_reports (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('morning', 'eod')),
  day date not null,
  status text not null default 'running'
    check (status in ('running', 'ok', 'failed', 'spend_cap_reached')),
  attempts int not null default 1,
  coverage text[] not null default '{}',
  content jsonb,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (workspace_id, user_id, kind, day)
);

-- The open-items list both reports share. thread_key names the source an
-- item came from, so one thread is one item however often it's reported.
create table public.brief_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  thread_key text not null,
  tier text not null check (tier in ('today', 'this_week', 'sunday', 'radar')),
  heading text not null,
  counterparty text not null,
  status_line text not null,
  ball text not null check (ball in ('me', 'them')),
  action text,
  due_on date,
  status text not null default 'open' check (status in ('open', 'done', 'ignored')),
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, user_id, thread_key)
);

alter table public.brief_settings enable row level security;
alter table public.brief_reports enable row level security;
alter table public.brief_items enable row level security;

create policy own_brief_settings on public.brief_settings
  for all using (user_id = auth.uid() and get_workspace_role(workspace_id, auth.uid()) = 'owner')
  with check (user_id = auth.uid() and get_workspace_role(workspace_id, auth.uid()) = 'owner');
create policy own_brief_reports on public.brief_reports
  for all using (user_id = auth.uid() and get_workspace_role(workspace_id, auth.uid()) = 'owner')
  with check (user_id = auth.uid() and get_workspace_role(workspace_id, auth.uid()) = 'owner');
create policy own_brief_items on public.brief_items
  for all using (user_id = auth.uid() and get_workspace_role(workspace_id, auth.uid()) = 'owner')
  with check (user_id = auth.uid() and get_workspace_role(workspace_id, auth.uid()) = 'owner');

-- Hands out the reports that are due: the owner's local time has reached the
-- time they set, by less than four hours. A run still 'running' after ten
-- minutes (past the function's time limit) or failed is handed out once more.
create function public.claim_due_briefs(p_limit int, p_now timestamptz default now())
returns setof public.brief_reports
security definer
set search_path = public
language sql
as $$
  with due as (
    select s.workspace_id, s.user_id, k.kind, local.ts::date as day
    from brief_settings s
    join workspace_members m
      on m.workspace_id = s.workspace_id and m.user_id = s.user_id
      and m.role = 'owner' and m.status = 'active'
    left join scheduling_rules r
      on r.workspace_id = s.workspace_id and r.user_id = s.user_id
    -- An unknown zone falls back to UTC instead of failing everyone's run.
    left join pg_timezone_names z on z.name = r.time_zone
    cross join lateral (select p_now at time zone coalesce(z.name, 'UTC') as ts) local
    cross join lateral (values
      ('morning', s.morning_enabled, s.morning_time),
      ('eod', s.eod_enabled, s.eod_time)
    ) as k (kind, enabled, at)
    where k.enabled
      and local.ts >= local.ts::date + k.at
      and local.ts < local.ts::date + k.at + interval '4 hours'
      and not exists (
        select 1 from brief_reports b
        where b.workspace_id = s.workspace_id and b.user_id = s.user_id
          and b.kind = k.kind and b.day = local.ts::date
          and (b.status in ('ok', 'spend_cap_reached') or b.attempts >= 2
               or b.started_at > p_now - interval '10 minutes')
      )
    order by local.ts - (local.ts::date + k.at) desc
    limit p_limit
  )
  insert into brief_reports as b (workspace_id, user_id, kind, day, started_at)
  select workspace_id, user_id, kind, day, p_now from due
  -- Two overlapping claims: the second waits, re-checks and gets nothing.
  on conflict (workspace_id, user_id, kind, day) do update
    set status = 'running', attempts = b.attempts + 1, started_at = excluded.started_at
    where b.status in ('running', 'failed') and b.attempts < 2
      and b.started_at <= excluded.started_at - interval '10 minutes'
  returning b.*;
$$;
revoke all on function public.claim_due_briefs(int, timestamptz) from public, anon, authenticated;
grant execute on function public.claim_due_briefs(int, timestamptz) to service_role;

-- Every five minutes, ask the app to run whatever is due. Vercel's Hobby
-- cron runs once a day at a fixed UTC time, which can't follow each owner's
-- time zone. Does nothing until both Vault secrets are set (see README).
create extension if not exists pg_net;
select cron.schedule('run-briefs', '*/5 * * * *', $$
  select net.http_post(
    url := u.decrypted_secret,
    headers := jsonb_build_object('Authorization', 'Bearer ' || s.decrypted_secret)
  )
  from vault.decrypted_secrets u, vault.decrypted_secrets s
  where u.name = 'briefs_cron_url' and s.name = 'briefs_cron_secret'
$$);
