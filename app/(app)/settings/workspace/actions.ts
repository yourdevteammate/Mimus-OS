'use server';

import { DEPARTMENTS } from '@/src/mock';
import { getDepartments } from '@/src/server/workspaces/departments';
import { getCurrentWorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import { revalidatePath } from 'next/cache';
import { randomBytes } from 'node:crypto';

export type WorkspaceNamesState = { error: string | null; saved: boolean };

// Enforcement is RLS (migration 0037: owner-only update on workspaces and
// workspace_department_names); the checks here only give a clear message.
// Returns errors instead of throwing: production builds replace a thrown
// server-action error's message with a generic one.
export async function saveWorkspaceNames(
  _previous: WorkspaceNamesState,
  formData: FormData,
): Promise<WorkspaceNamesState> {
  const context = await getCurrentWorkspaceContext();
  if (!context) {
    return { error: 'You need to be signed in.', saved: false };
  }
  if (context.role !== 'owner') {
    return { error: 'Only workspace owners can rename the workspace.', saved: false };
  }
  const { supabase, workspaceId } = context;

  const workspaceName = formData.get('workspaceName')?.toString().trim() ?? '';
  if (!workspaceName || workspaceName.length > 100) {
    return { error: 'Workspace name must be 1–100 characters.', saved: false };
  }

  // Blank means "use the original name", so no row.
  const renamed: { workspace_id: string; slug: string; name: string }[] = [];
  const reset: string[] = [];
  for (const department of await getDepartments(supabase, workspaceId)) {
    const name = formData.get(`department:${department.slug}`)?.toString().trim() ?? '';
    if (name.length > 40) {
      return { error: `${department.name} must be 40 characters or fewer.`, saved: false };
    }
    if (!name) {
      reset.push(department.slug);
    } else {
      renamed.push({ workspace_id: workspaceId, slug: department.slug, name });
    }
  }

  const { error: workspaceError } = await supabase
    .from('workspaces')
    .update({ name: workspaceName })
    .eq('id', workspaceId);
  if (workspaceError) return { error: workspaceError.message, saved: false };

  if (renamed.length) {
    const { error } = await supabase.from('workspace_department_names').upsert(renamed);
    if (error) return { error: error.message, saved: false };
  }
  if (reset.length) {
    const { error } = await supabase
      .from('workspace_department_names')
      .delete()
      .eq('workspace_id', workspaceId)
      .in('slug', reset);
    if (error) return { error: error.message, saved: false };
  }

  revalidatePath('/', 'layout');
  return { error: null, saved: true };
}

// Turns on one of the fixed departments this workspace doesn't use yet.
// RLS (migration 0044) lets only an Owner add one, and nobody remove one.
export async function addDepartment(slug: string): Promise<void> {
  const context = await getCurrentWorkspaceContext();
  if (!context || context.role !== 'owner') return;
  if (!DEPARTMENTS.some((department) => department.slug === slug)) return;

  await context.supabase
    .from('workspace_departments')
    .upsert({ workspace_id: context.workspaceId, slug }, { ignoreDuplicates: true })
    .throwOnError();
  revalidatePath('/', 'layout');
}

export type AddDepartmentState = { error: string | null };

// Adds a department of the owner's own. RLS allows only an Owner, and the
// table checks the name's length (migration 0046).
export async function addCustomDepartment(
  _previous: AddDepartmentState,
  formData: FormData,
): Promise<AddDepartmentState> {
  const context = await getCurrentWorkspaceContext();
  if (!context) return { error: 'You need to be signed in.' };
  if (context.role !== 'owner') return { error: 'Only workspace owners can add a department.' };
  const { supabase, workspaceId } = context;

  const name = formData.get('name')?.toString().trim() ?? '';
  if (!name || name.length > 40) {
    return { error: 'Department name must be 1–40 characters.' };
  }

  const departments = await getDepartments(supabase, workspaceId);
  const sameName = (d: { name: string }) => d.name.toLowerCase() === name.toLowerCase();
  const existing = departments.find(sameName);
  if (existing) return { error: `You already have a department called ${existing.name}.` };
  // A custom "Finance" would never show the QuickBooks data the built-in one does.
  const builtIn = DEPARTMENTS.find(
    (d) => sameName(d) && !departments.some((used) => used.slug === d.slug),
  );
  if (builtIn) return { error: `${builtIn.name} is built in. Use its Add button above.` };

  const { error } = await supabase
    .from('workspace_departments')
    .insert({ workspace_id: workspaceId, slug: `custom-${randomBytes(4).toString('hex')}`, name });
  if (error) return { error: error.message };

  revalidatePath('/', 'layout');
  return { error: null };
}
