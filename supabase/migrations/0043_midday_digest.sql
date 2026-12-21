-- The Midday digest: a third scheduled report, set up like the other two
-- (0040, 0042). It covers what came in since the start of the owner's day.
alter table public.brief_settings
  add column midday_enabled boolean not null default false,
  add column midday_time time not null default '12:30',
  add column midday_sources_off text[] not null default '{}';

alter table public.brief_reports drop constraint brief_reports_kind_check;
alter table public.brief_reports add constraint brief_reports_kind_check
  check (kind in ('morning', 'midday', 'eod'));

-- As in 0040, with the midday row added.
create or replace function public.claim_due_briefs(p_limit int, p_now timestamptz default now())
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
      ('midday', s.midday_enabled, s.midday_time),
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
