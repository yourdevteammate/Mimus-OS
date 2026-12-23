-- Lets a workspace Owner add departments of their own beside the five fixed
-- ones. They are workspace_departments rows, so 0044's rules cover them:
-- everyone in the workspace sees them, only an Owner adds one, nobody removes
-- one. The slug is generated, so it survives renames and can't clash with a
-- fixed department added later.
alter table public.workspace_departments
  add column name text,
  drop constraint workspace_departments_slug_check,
  add constraint workspace_departments_slug_check check (
    (slug in ('sales', 'finance', 'operations', 'marketing', 'people') and name is null)
    or (
      slug ~ '^custom-[0-9a-f]{8}$'
      and name is not null
      and length(btrim(name)) between 1 and 40
    )
  );

-- A rename now needs the department to be there, instead of one of the five.
-- not valid: enforced on every new write without failing the migration on
-- any existing row.
alter table public.workspace_department_names
  drop constraint workspace_department_names_slug_check,
  add constraint workspace_department_names_department_fkey
    foreign key (workspace_id, slug)
    references public.workspace_departments (workspace_id, slug)
    on delete cascade not valid;
