import {
  TIERS,
  type Candidate,
  type Meeting,
  type OpenItem,
  type ReportItem,
  type Tier,
} from '@/src/server/briefs/types';

// The model's report, checked by code. Anything it says about a source it
// wasn't given is dropped, and the limits hold whatever it returns.

// A safety limit; the owner's instructions set the real number.
const MAX_CALL_ITEMS = 40;
const FALLBACK_HEADING = 'Other';

type Raw = Record<string, unknown>;
export type DraftItem = Omit<ReportItem, 'id'>;

const isRecord = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): Raw[] => (Array.isArray(value) ? value.filter(isRecord) : []);
const text = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';
const isDate = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value)) &&
  new Date(value).toISOString().startsWith(value);

export interface ValidReport {
  items: DraftItem[];
  resolved: string[];
  meetings: Meeting[];
  moreCallItems: number;
  ignored: string;
}

export function validateReport(
  input: unknown,
  {
    candidates,
    openItems,
    meetings,
  }: { candidates: Candidate[]; openItems: OpenItem[]; meetings: Meeting[] },
): ValidReport {
  if (!isRecord(input) || !Array.isArray(input.items))
    throw new Error('The model returned no report');
  const byRef = new Map(candidates.map((candidate) => [candidate.ref, candidate]));
  const open = new Map(openItems.map((item) => [item.thread_key, item]));
  // One spelling per heading, the first one used.
  const headings = new Map<string, string>();
  const heading = (value: unknown) => {
    const name = text(value, 100) || FALLBACK_HEADING;
    const key = name.toLowerCase();
    if (!headings.has(key)) headings.set(key, name);
    return headings.get(key)!;
  };

  const items: DraftItem[] = [];
  const used = new Set<string>();
  const callCounts = new Map<string, number>();
  let callItems = 0;
  let moreCallItems = 0;
  for (const raw of list(input.items)) {
    const candidate = byRef.get(text(raw.ref, 1000));
    const counterparty = text(raw.counterparty, 200);
    const statusLine = text(raw.status, 600);
    if (!candidate || !counterparty || !statusLine) continue;
    if (!TIERS.includes(raw.tier as Tier)) continue;

    let key = candidate.ref;
    if (candidate.kind === 'call') {
      if (callItems >= MAX_CALL_ITEMS) {
        moreCallItems++;
        continue;
      }
      callItems++;
      // One call can hold several commitments, so each gets its own key.
      const n = (callCounts.get(key) ?? 0) + 1;
      callCounts.set(key, n);
      key = `${key}#${n}`;
    } else if (used.has(key)) continue;
    used.add(key);

    items.push({
      thread_key: key,
      tier: raw.tier as Tier,
      heading: heading(raw.heading),
      counterparty,
      status_line: statusLine,
      ball: raw.ball === 'them' ? 'them' : 'me',
      action: text(raw.action, 600) || null,
      due_on: isDate(raw.dueOn) ? raw.dueOn : null,
      critical: raw.critical === true,
      draft: raw.draft === 'reply' || raw.draft === 'recap' ? raw.draft : null,
      messageId: candidate.messageId,
    });
  }

  const resolved = (Array.isArray(input.resolved) ? input.resolved : []).filter(
    (ref): ref is string => typeof ref === 'string' && open.has(ref) && !used.has(ref),
  );
  // An open item the model neither listed nor closed is kept, not lost.
  for (const item of openItems) {
    if (used.has(item.thread_key) || resolved.includes(item.thread_key)) continue;
    items.push({
      thread_key: item.thread_key,
      tier: item.tier,
      heading: heading(item.heading),
      counterparty: item.counterparty,
      status_line: item.status_line,
      ball: item.ball,
      action: item.action,
      due_on: item.due_on,
      critical: false,
      draft: null,
      messageId: byRef.get(item.thread_key)?.messageId ?? null,
    });
  }

  // The model lists headings in the owner's order, so keep the order they
  // first appear in within a tier; "Other" goes last.
  const place = (item: DraftItem) =>
    item.heading === FALLBACK_HEADING
      ? Infinity
      : items.findIndex((other) => other.tier === item.tier && other.heading === item.heading);
  const places = new Map(items.map((item) => [item, place(item)]));
  items.sort(
    (a, b) =>
      TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier) ||
      // Two infinities subtract to NaN, which is falsy.
      places.get(a)! - places.get(b)! ||
      0,
  );

  const notes = new Map(list(input.meetings).map((raw) => [text(raw.eventId, 100), raw]));
  return {
    items,
    resolved,
    moreCallItems,
    meetings: meetings.map((meeting) => {
      const raw = notes.get(meeting.eventId);
      return {
        ...meeting,
        context: text(raw?.context, 600) || null,
        sellOn: text(raw?.sellOn, 300) || null,
        risk: text(raw?.risk, 300) || null,
      };
    }),
    ignored: text(input.ignored, 600),
  };
}
