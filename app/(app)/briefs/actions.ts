'use server';

import { ITEM_STATUSES, setItemStatus, type ItemStatus } from '@/src/server/briefs/reports';
import { getCurrentWorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import { revalidatePath } from 'next/cache';

export async function updateItem(
  id: string,
  status: ItemStatus,
): Promise<{ error: string | null }> {
  const context = await getCurrentWorkspaceContext();
  if (!context) return { error: 'You need to be signed in.' };
  if (!ITEM_STATUSES.includes(status)) return { error: 'Unknown status.' };
  try {
    await setItemStatus(context, id, status);
  } catch (error) {
    console.error('[briefs] updating an item failed', error);
    return { error: 'Couldn’t save. Try again.' };
  }
  revalidatePath('/briefs');
  return { error: null };
}
