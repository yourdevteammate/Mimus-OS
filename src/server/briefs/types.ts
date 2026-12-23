export type BriefKind = 'morning' | 'midday' | 'eod';
export const BRIEF_NAMES: Record<BriefKind, string> = {
  morning: 'Morning brief',
  midday: 'Midday digest',
  eod: 'EOD digest',
};
export const TIERS = ['today', 'this_week', 'sunday', 'radar'] as const;
export type Tier = (typeof TIERS)[number];
export type Ball = 'me' | 'them';

// What a run is about: one claimed brief_reports row.
export interface BriefRun {
  id: string;
  workspace_id: string;
  user_id: string;
  kind: BriefKind;
  day: string;
}

export interface BriefSettings {
  // Empty: the default text (defaultInstructions.ts).
  instructions: string;
  // Source keys (sources.ts) each report leaves out.
  morning_sources_off: string[];
  midday_sources_off: string[];
  eod_sources_off: string[];
}

// Something the model may write an item about. `ref` is the item's
// thread_key; `data` is what the model reads.
export interface Candidate {
  ref: string;
  kind: 'email' | 'call' | 'slack' | 'stripe' | 'carried';
  // The messages row behind it, for the report's source link.
  messageId: string | null;
  data: Record<string, unknown>;
}

export interface OpenItem {
  thread_key: string;
  tier: Tier;
  heading: string;
  counterparty: string;
  status_line: string;
  ball: Ball;
  action: string | null;
  due_on: string | null;
}

export interface ReportItem extends OpenItem {
  id: string;
  critical: boolean;
  draft: 'reply' | 'recap' | null;
  messageId: string | null;
}

export interface Meeting {
  eventId: string;
  title: string;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  day: 'today' | 'tomorrow';
  attendees: string[];
  flags: string[];
  context: string | null;
  sellOn: string | null;
  risk: string | null;
}

export interface ReportContent {
  timeZone: string;
  items: ReportItem[];
  meetings: Meeting[];
  moreCallItems: number;
  stripePulse: string | null;
  // Absent in reports written before Go High Level.
  pipelinePulse?: string | null;
  mrr: Record<string, number> | null;
  ignored: string;
}
