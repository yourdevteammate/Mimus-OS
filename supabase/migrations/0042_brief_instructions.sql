-- The owner's instructions now hold every editable rule of both briefs, not
-- just a note. Empty means the app's default text
-- (src/server/briefs/defaultInstructions.ts). headings and skip_meetings are
-- no longer read: that text covers both.
alter table public.brief_settings drop constraint brief_settings_instructions_check;
alter table public.brief_settings add constraint brief_settings_instructions_check
  check (char_length(instructions) <= 30000);

-- Sources each report leaves out, as provider/account_type. Holding what is
-- off keeps a newly connected account on.
alter table public.brief_settings
  add column morning_sources_off text[] not null default '{}',
  add column eod_sources_off text[] not null default '{}';
