'use server';

import {
  editInstructions,
  InstructionEditError,
  type InstructionProposal,
} from '@/src/server/briefs/editInstructions';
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

// Returns a proposed change for the owner to accept; saves nothing.
export async function proposeInstructions(
  instructions: string,
  request: string,
): Promise<{ proposal: InstructionProposal | null; error: string | null }> {
  const context = await getCurrentWorkspaceContext();
  if (!context) return { proposal: null, error: 'You need to be signed in.' };
  if (context.role !== 'owner') {
    return { proposal: null, error: 'Only workspace owners get briefs.' };
  }
  try {
    return { proposal: await editInstructions(context, { instructions, request }), error: null };
  } catch (error) {
    if (error instanceof InstructionEditError) return { proposal: null, error: error.message };
    throw error;
  }
}
