import { DEPARTMENTS, type Department } from '@/src/mock';
import type { SupabaseClient } from '@supabase/supabase-js';

// The departments this workspace uses (workspace_departments, migration
// 0044), in the fixed order, with its own names applied
// (workspace_department_names, migration 0037). No name row keeps the default.
export async function getDepartments(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<Department[]> {
  const [{ data: used }, { data: names }] = await Promise.all([
    supabase
      .from('workspace_departments')
      .select('slug')
      .eq('workspace_id', workspaceId)
      .throwOnError(),
    supabase
      .from('workspace_department_names')
      .select('slug, name')
      .eq('workspace_id', workspaceId)
      .throwOnError(),
  ]);

  const enabled = new Set((used ?? []).map((row) => row.slug as string));
  const renamed = new Map((names ?? []).map((row) => [row.slug as string, row.name as string]));
  return DEPARTMENTS.filter((d) => enabled.has(d.slug)).map((d) => ({
    ...d,
    name: renamed.get(d.slug) ?? d.name,
  }));
}
