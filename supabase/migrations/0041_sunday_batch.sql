-- The calendar the briefs keep their Sunday batch event on. Null is off.
-- Mimus writes to it, so it must be the owner's own account, not one a
-- teammate shared.
alter table public.brief_settings
  add column sunday_calendar_account_id uuid
    references public.connected_accounts (id) on delete set null;

alter policy own_brief_settings on public.brief_settings
  with check (
    user_id = auth.uid()
    and get_workspace_role(workspace_id, auth.uid()) = 'owner'
    and (sunday_calendar_account_id is null
         or owns_connected_account(sunday_calendar_account_id, auth.uid()))
  );
