'use server';

import {
  BriefSettingsError,
  saveBriefPreferences,
  type BriefPreferences,
} from '@/src/server/briefs/settings';
import { getCurrentWorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import { revalidatePath } from 'next/cache';

// RLS is what stops anyone but an owner; the check here is for a clear message.
export async function saveBriefs(preferences: BriefPreferences): Promise<{ error: string | null }> {
  const context = await getCurrentWorkspaceContext();
  if (!context) return { error: 'You need to be signed in.' };
  if (context.role !== 'owner') return { error: 'Only workspace owners get briefs.' };
  try {
    await saveBriefPreferences(context.supabase, context.workspaceId, context.userId, preferences);
  } catch (error) {
    if (error instanceof BriefSettingsError) return { error: error.message };
    throw error;
  }
  revalidatePath('/settings/briefs');
  return { error: null };
}
