'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { BriefPreferences } from '@/src/server/briefs/settings';
import { saveBriefs } from './actions';

const inputClass =
  'rounded-md border border-line-muted bg-paper-raised px-3 py-2 text-sm text-ink disabled:opacity-50';

export function BriefsForm({
  initial,
  calendars,
}: {
  initial: BriefPreferences;
  calendars: Array<{ id: string; label: string }>;
}) {
  const [settings, setSettings] = useState(initial);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<{ error: string | null } | null>(null);

  const set = <K extends keyof BriefPreferences>(key: K, value: BriefPreferences[K]) => {
    setSettings((current) => ({ ...current, [key]: value }));
    setStatus(null);
  };

  return (
    <form
      className="flex flex-col gap-8"
      onSubmit={async (event) => {
        event.preventDefault();
        setPending(true);
        try {
          setStatus(await saveBriefs(settings));
        } catch {
          setStatus({ error: 'Couldn’t save. Try again.' });
        } finally {
          setPending(false);
        }
      }}
    >
      <fieldset className="flex flex-col gap-4">
        <legend className="mb-2 text-lg font-semibold text-ink">Reports</legend>
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex w-40 items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={settings.morningEnabled}
              onChange={(event) => set('morningEnabled', event.target.checked)}
            />
            Morning brief
          </label>
          <input
            type="time"
            aria-label="Morning brief time"
            className={inputClass}
            value={settings.morningTime}
            onChange={(event) => set('morningTime', event.target.value)}
          />
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex w-40 items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={settings.eodEnabled}
              onChange={(event) => set('eodEnabled', event.target.checked)}
            />
            EOD digest
          </label>
          <input
            type="time"
            aria-label="EOD digest time"
            className={inputClass}
            value={settings.eodTime}
            onChange={(event) => set('eodTime', event.target.value)}
          />
        </div>
      </fieldset>

      <label className="flex flex-col gap-1 text-sm text-ink-muted">
        Headings, one per line, in the order you want them
        <textarea
          rows={6}
          className={inputClass}
          value={settings.headings.join('\n')}
          onChange={(event) => set('headings', event.target.value.split('\n'))}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm text-ink-muted">
        Calls to skip, one word or name per line
        <textarea
          rows={6}
          className={inputClass}
          value={settings.skipMeetings.join('\n')}
          onChange={(event) => set('skipMeetings', event.target.value.split('\n'))}
        />
        <span className="text-ink-faint">
          Notes from a call are never read when its title or an attendee contains one of these.
        </span>
      </label>
      <label className="flex flex-col gap-1 text-sm text-ink-muted">
        Standing instructions
        <textarea
          rows={8}
          maxLength={8000}
          className={inputClass}
          value={settings.instructions}
          onChange={(event) => set('instructions', event.target.value)}
          placeholder="Who is on your team, what each heading covers, and anything to leave out."
        />
      </label>

      <label className="flex flex-col gap-1 text-sm text-ink-muted">
        Sunday batch event
        <select
          className={inputClass}
          value={settings.sundayCalendarAccountId ?? ''}
          onChange={(event) => set('sundayCalendarAccountId', event.target.value || null)}
        >
          <option value="">Off</option>
          {calendars.map((calendar) => (
            <option key={calendar.id} value={calendar.id}>
              {calendar.label}
            </option>
          ))}
        </select>
        <span className="text-ink-faint">
          Keeps one event on this calendar, Sunday 9:30 to 11:00, listing what can wait until then.
          Mimus changes only its own list in that event. Needs a Google calendar with sending and
          booking allowed on the Connections page.
        </span>
      </label>

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving…' : 'Save'}
        </Button>
        {status &&
          (status.error ? (
            <p role="alert" className="text-sm text-danger">
              {status.error}
            </p>
          ) : (
            <p role="status" className="text-sm text-ink-muted">
              Saved
            </p>
          ))}
      </div>
    </form>
  );
}
