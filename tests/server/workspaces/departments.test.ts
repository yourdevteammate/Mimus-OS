import { createServiceClient } from '@/src/db/service';
import { DEPARTMENTS } from '@/src/mock';
import { getDepartments } from '@/src/server/workspaces/departments';
import { describe, expect, it } from 'vitest';

describe('getDepartments', () => {
  const supabase = createServiceClient();

  async function makeWorkspace() {
    const { data: company } = await supabase
      .from('companies')
      .insert({ name: 'Dept test co' })
      .select('id')
      .single()
      .throwOnError();
    const { data: workspace } = await supabase
      .from('workspaces')
      .insert({ company_id: company!.id, name: 'Dept test ws' })
      .select('id')
      .single()
      .throwOnError();
    return workspace!.id as string;
  }

  it('returns the default departments when nothing is renamed', async () => {
    const workspaceId = await makeWorkspace();
    await expect(getDepartments(supabase, workspaceId)).resolves.toEqual(DEPARTMENTS);
  });

  it('applies a renamed department and keeps the order and slugs', async () => {
    const workspaceId = await makeWorkspace();
    await supabase
      .from('workspace_department_names')
      .insert({ workspace_id: workspaceId, slug: 'sales', name: 'Revenue' })
      .throwOnError();

    const departments = await getDepartments(supabase, workspaceId);

    expect(departments.map((d) => d.slug)).toEqual(DEPARTMENTS.map((d) => d.slug));
    expect(departments[0]).toEqual({ ...DEPARTMENTS[0], name: 'Revenue' });
    expect(departments.slice(1)).toEqual(DEPARTMENTS.slice(1));
  });

  it('leaves out departments the workspace does not use', async () => {
    const workspaceId = await makeWorkspace();
    await supabase
      .from('workspace_departments')
      .delete()
      .eq('workspace_id', workspaceId)
      .in('slug', ['finance', 'marketing'])
      .throwOnError();

    const departments = await getDepartments(supabase, workspaceId);

    expect(departments.map((d) => d.slug)).toEqual(['sales', 'operations', 'people']);
  });

  it('puts custom departments after the built-in ones, in the order added, renames applied', async () => {
    const workspaceId = await makeWorkspace();
    await supabase
      .from('workspace_departments')
      .insert([
        {
          workspace_id: workspaceId,
          slug: 'custom-0000000a',
          name: 'Support',
          added_at: '2100-01-02T00:00:00Z',
        },
        {
          workspace_id: workspaceId,
          slug: 'custom-0000000b',
          name: 'Legal',
          added_at: '2100-01-01T00:00:00Z',
        },
      ])
      .throwOnError();
    await supabase
      .from('workspace_department_names')
      .insert({ workspace_id: workspaceId, slug: 'custom-0000000a', name: 'Helpdesk' })
      .throwOnError();

    const departments = await getDepartments(supabase, workspaceId);

    expect(departments).toEqual([
      ...DEPARTMENTS,
      { slug: 'custom-0000000b', name: 'Legal', statusLine: 'No data yet' },
      { slug: 'custom-0000000a', name: 'Helpdesk', statusLine: 'No data yet' },
    ]);
  });
});
