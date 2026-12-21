'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { BriefPreferences } from '@/src/server/briefs/settings';
import { SOURCES } from '@/src/server/briefs/sources';
import { saveBriefs } from './actions';
import { InstructionsEditor } from './instructions-editor';

const inputClass =
  'rounded-md border border-line-muted bg-paper-raised px-3 py-2 text-sm text-ink disabled:opacity-50';

export function BriefsForm({
  initial,
  connected,
}: {
  initial: BriefPreferences;
  // The source keys the owner has an account for.
  connected: string[];
}) {
  const [settings, setSettings] = useState(initial);
  const [pending, setPending] = useState(false);
  const [proposing, setProposing] = useState(false);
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

      <SourcesFieldset settings={settings} connected={connected} set={set} />

      <InstructionsEditor
        value={settings.instructions}
        onChange={(value) => set('instructions', value)}
        onProposing={setProposing}
      />

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={pending || proposing}>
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

function SourcesFieldset({
  settings,
  connected,
  set,
}: {
  settings: BriefPreferences;
  connected: string[];
  set: (key: 'morningSourcesOff' | 'eodSourcesOff', value: string[]) => void;
}) {
  const columns = [
    { kind: 'morning', name: 'Morning brief', field: 'morningSourcesOff' },
    { kind: 'eod', name: 'EOD digest', field: 'eodSourcesOff' },
  ] as const;
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-lg font-semibold text-ink">Sources</legend>
      <p className="text-sm text-ink-muted">
        What each report reads. A source that is off is never sent to the AI for that report. Newly
        connected accounts start on.
      </p>
      <table className="w-full max-w-xl text-left text-sm text-ink">
        <thead>
          <tr className="text-ink-muted">
            <th scope="col" className="py-2 font-medium">
              Source
            </th>
            {columns.map(({ kind, name }) => (
              <th key={kind} scope="col" className="px-2 py-2 text-center font-medium">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {SOURCES.map((source) => {
            const available = connected.includes(source.key);
            return (
              <tr key={source.key} className="border-t border-line-muted">
                <th scope="row" className={`py-2 font-normal ${available ? '' : 'text-ink-faint'}`}>
                  {source.label}
                  {!available && (
                    <Link
                      href="/settings/connections"
                      className="ml-2 underline underline-offset-2"
                      aria-label={`Connect ${source.label}`}
                    >
                      Connect
                    </Link>
                  )}
                </th>
                {columns.map(({ kind, name, field }) => (
                  <td key={kind} className="px-2 py-2 text-center">
                    {source.kinds.includes(kind) ? (
                      <input
                        type="checkbox"
                        aria-label={`${source.label} in the ${name}`}
                        disabled={!available}
                        checked={available && !settings[field].includes(source.key)}
                        onChange={(event) =>
                          set(
                            field,
                            event.target.checked
                              ? settings[field].filter((key) => key !== source.key)
                              : [...settings[field], source.key],
                          )
                        }
                      />
                    ) : (
                      <span className="text-ink-faint">Not used</span>
                    )}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </fieldset>
  );
}
