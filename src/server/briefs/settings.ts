import { DEFAULT_INSTRUCTIONS } from '@/src/server/briefs/defaultInstructions';
import { sourceKey, SOURCES } from '@/src/server/briefs/sources';
import type { SupabaseClient } from '@supabase/supabase-js';

export interface BriefPreferences {
  morningEnabled: boolean;
  morningTime: string;
  middayEnabled: boolean;
  middayTime: string;
  eodEnabled: boolean;
  eodTime: string;
  // What the owner sees: their own text, or the default if never edited.
  instructions: string;
  morningSourcesOff: string[];
  middaySourcesOff: string[];
  eodSourcesOff: string[];
}

// The same defaults as the columns in migrations 0040, 0042 and 0043.
export const DEFAULT_BRIEF_PREFERENCES: BriefPreferences = {
  morningEnabled: false,
  morningTime: '06:00',
  middayEnabled: false,
  middayTime: '12:30',
  eodEnabled: false,
  eodTime: '17:00',
  instructions: DEFAULT_INSTRUCTIONS,
  morningSourcesOff: [],
  middaySourcesOff: [],
  eodSourcesOff: [],
};

export class BriefSettingsError extends Error {}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const MAX_INSTRUCTIONS = 30_000;

export async function loadBriefPreferences(
  supabase: SupabaseClient,
  workspaceId: string,
  userId: string,
): Promise<BriefPreferences> {
  const { data } = await supabase
    .from('brief_settings')
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq('user_id', userId)
    .maybeSingle()
    .throwOnError();
  if (!data) return DEFAULT_BRIEF_PREFERENCES;
  return {
    morningEnabled: data.morning_enabled,
    morningTime: data.morning_time.slice(0, 5),
    middayEnabled: data.midday_enabled,
    middayTime: data.midday_time.slice(0, 5),
    eodEnabled: data.eod_enabled,
    eodTime: data.eod_time.slice(0, 5),
    instructions: data.instructions || DEFAULT_INSTRUCTIONS,
    morningSourcesOff: data.morning_sources_off,
    middaySourcesOff: data.midday_sources_off,
    eodSourcesOff: data.eod_sources_off,
  };
}

// Saved under the user's own session: RLS only lets an owner write their own.
export async function saveBriefPreferences(
  supabase: SupabaseClient,
  workspaceId: string,
  userId: string,
  preferences: BriefPreferences,
): Promise<void> {
  if (
    ![preferences.morningTime, preferences.middayTime, preferences.eodTime].every((time) =>
      TIME.test(time),
    )
  ) {
    throw new BriefSettingsError('Each report needs a time.');
  }
  if (preferences.instructions.length > MAX_INSTRUCTIONS) {
    throw new BriefSettingsError('Keep the instructions under 30,000 characters.');
  }
  await checkSources(supabase, workspaceId, userId, preferences);
  const instructions = preferences.instructions.trim();
  await supabase
    .from('brief_settings')
    .upsert({
      workspace_id: workspaceId,
      user_id: userId,
      morning_enabled: preferences.morningEnabled,
      morning_time: preferences.morningTime,
      midday_enabled: preferences.middayEnabled,
      midday_time: preferences.middayTime,
      eod_enabled: preferences.eodEnabled,
      eod_time: preferences.eodTime,
      // Stored empty while unedited, so it follows later default texts.
      instructions: instructions === DEFAULT_INSTRUCTIONS ? '' : instructions,
      morning_sources_off: [...new Set(preferences.morningSourcesOff)],
      midday_sources_off: [...new Set(preferences.middaySourcesOff)],
      eod_sources_off: [...new Set(preferences.eodSourcesOff)],
      updated_at: new Date().toISOString(),
    })
    .throwOnError();
}

async function checkSources(
  supabase: SupabaseClient,
  workspaceId: string,
  userId: string,
  preferences: BriefPreferences,
) {
  const { data } = await supabase
    .from('connected_accounts')
    .select('provider, account_type')
    .eq('workspace_id', workspaceId)
    .eq('owner_user_id', userId)
    .neq('status', 'disconnected')
    .throwOnError();
  const connected = new Set((data ?? []).map(sourceKey));
  for (const [kind, name, enabled, off] of [
    ['morning', 'Morning brief', preferences.morningEnabled, preferences.morningSourcesOff],
    ['midday', 'Midday digest', preferences.middayEnabled, preferences.middaySourcesOff],
    ['eod', 'EOD digest', preferences.eodEnabled, preferences.eodSourcesOff],
  ] as const) {
    if (off.some((key) => !SOURCES.some((source) => source.key === key))) {
      throw new BriefSettingsError('Unknown source.');
    }
    const readable = SOURCES.filter(
      (source) => source.kinds.includes(kind) && connected.has(source.key),
    );
    if (enabled && readable.length && readable.every((source) => off.includes(source.key))) {
      throw new BriefSettingsError(`${name} needs at least one source.`);
    }
  }
}
