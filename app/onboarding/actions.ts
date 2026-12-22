'use server';

import { createClient } from '@/src/db/server';
import { DEPARTMENTS } from '@/src/mock';
import { getSessionUser } from '@/src/server/auth/getSessionUser';
import { createCompanyWithOwner } from '@/src/server/workspaces/createCompanyWithOwner';
import { switchWorkspace } from '@/src/server/workspaces/switchWorkspace';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

export type OnboardingState = { error: string | null };

// Returns validation errors instead of throwing them: production builds
// replace a thrown server-action error's message with a generic one.
export async function createCompany(
  _previous: OnboardingState,
  formData: FormData,
): Promise<OnboardingState> {
  const user = await getSessionUser();
  if (!user) {
    redirect('/sign-in?next=/onboarding');
  }
  // The database checks the slugs too; this gives the renames a clear message.
  const departments = DEPARTMENTS.filter((d) => formData.getAll('departments').includes(d.slug));
  if (!departments.length) {
    return { error: 'Pick at least one department.' };
  }
  const renamed: { slug: string; name: string }[] = [];
  for (const department of departments) {
    const name = formData.get(`department:${department.slug}`)?.toString().trim() ?? '';
    if (name.length > 40) {
      return { error: `${department.name} must be 40 characters or fewer.` };
    }
    if (name && name !== department.name) renamed.push({ slug: department.slug, name });
  }

  // Existing members may create another company too (the avatar menu's
  // "Create a new company"); the switcher moves them between companies.
  let workspaceId: string;
  try {
    workspaceId = await createCompanyWithOwner({
      // Always the signed-in user's own id, from their verified session.
      userId: user.userId,
      companyName: formData.get('companyName')?.toString() ?? '',
      workspaceName: formData.get('workspaceName')?.toString() ?? '',
      departments: departments.map((d) => d.slug),
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Could not create your company.' };
  }

  // Open the company just created rather than whichever one was active.
  const supabase = await createClient();
  await switchWorkspace(supabase, workspaceId);
  if (renamed.length) {
    // As the new Owner, under RLS (migration 0037). A failure here only
    // loses the names, which Settings → Workspace can set again.
    await supabase
      .from('workspace_department_names')
      .insert(renamed.map((row) => ({ ...row, workspace_id: workspaceId })));
  }
  revalidatePath('/', 'layout');
  redirect('/onboarding/connect');
}
