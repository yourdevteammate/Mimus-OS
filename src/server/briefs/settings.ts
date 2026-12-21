import type { SupabaseClient } from '@supabase/supabase-js';

export interface BriefPreferences {
  morningEnabled: boolean;
  morningTime: string;
  eodEnabled: boolean;
  eodTime: string;
  headings: string[];
  skipMeetings: string[];
  instructions: string;
  // Null: no Sunday batch event.
  sundayCalendarAccountId: string | null;
}

// The same defaults as migration 0040's columns.
export const DEFAULT_BRIEF_PREFERENCES: BriefPreferences = {
  morningEnabled: false,
  morningTime: '06:00',
  eodEnabled: false,
  eodTime: '17:00',
  headings: [],
  skipMeetings: ['legal', 'immigration', 'medical', 'family', 'personal', 'coaching', 'investor'],
  instructions: '',
  sundayCalendarAccountId: null,
};

export class BriefSettingsError extends Error {}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_LINES = 40;
const MAX_LINE_LENGTH = 100;
const MAX_INSTRUCTIONS = 8000;

// Trimmed, without blanks or repeats (whatever their case).
function cleanLines(lines: string[], what: string): string[] {
  const seen = new Set<string>();
  const cleaned = lines
    .map((line) => line.trim())
    .filter((line) => {
      const key = line.toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  if (cleaned.length > MAX_LINES || cleaned.some((line) => line.length > MAX_LINE_LENGTH)) {
    throw new BriefSettingsError(
      `Keep ${what} to ${MAX_LINES} lines of up to ${MAX_LINE_LENGTH} characters.`,
    );
  }
  return cleaned;
}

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
    eodEnabled: data.eod_enabled,
    eodTime: data.eod_time.slice(0, 5),
    headings: data.headings,
    skipMeetings: data.skip_meetings,
    instructions: data.instructions,
    sundayCalendarAccountId: data.sunday_calendar_account_id,
  };
}

// Saved under the user's own session: RLS only lets an owner write their own.
export async function saveBriefPreferences(
  supabase: SupabaseClient,
  workspaceId: string,
  userId: string,
  preferences: BriefPreferences,
): Promise<void> {
  if (!TIME.test(preferences.morningTime) || !TIME.test(preferences.eodTime)) {
    throw new BriefSettingsError('Each report needs a time.');
  }
  if (preferences.instructions.length > MAX_INSTRUCTIONS) {
    throw new BriefSettingsError(`Keep instructions under ${MAX_INSTRUCTIONS} characters.`);
  }
  await supabase
    .from('brief_settings')
    .upsert({
      workspace_id: workspaceId,
      user_id: userId,
      morning_enabled: preferences.morningEnabled,
      morning_time: preferences.morningTime,
      eod_enabled: preferences.eodEnabled,
      eod_time: preferences.eodTime,
      headings: cleanLines(preferences.headings, 'headings'),
      skip_meetings: cleanLines(preferences.skipMeetings, 'the skip list'),
      instructions: preferences.instructions,
      sunday_calendar_account_id: preferences.sundayCalendarAccountId,
      updated_at: new Date().toISOString(),
    })
    .throwOnError();
}
