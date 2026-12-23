import { DEPARTMENTS, type Department } from '@/src/mock';
import type { SupabaseClient } from '@supabase/supabase-js';

// The departments this workspace uses (workspace_departments, migration
// 0044): the built-in ones in their fixed order, then the owner's custom ones
// (0046) as added. Renames (workspace_department_names, 0037) apply to both;
// no rename row keeps the original name.
export async function getDepartments(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<Department[]> {
  const [{ data: used }, { data: names }] = await Promise.all([
    supabase
      .from('workspace_departments')
      .select('slug, name')
      .eq('workspace_id', workspaceId)
      .order('added_at')
      .throwOnError(),
    supabase
      .from('workspace_department_names')
      .select('slug, name')
      .eq('workspace_id', workspaceId)
      .throwOnError(),
  ]);

  const enabled = new Set((used ?? []).map((row) => row.slug as string));
  const renamed = new Map((names ?? []).map((row) => [row.slug as string, row.name as string]));
  const custom = (used ?? [])
    .filter((row) => row.name !== null)
    .map((row) => ({
      slug: row.slug as string,
      name: row.name as string,
      statusLine: 'No data yet',
    }));
  return [...DEPARTMENTS.filter((d) => enabled.has(d.slug)), ...custom].map((d) => ({
    ...d,
    name: renamed.get(d.slug) ?? d.name,
  }));
}
