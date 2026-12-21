'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { DEFAULT_INSTRUCTIONS } from '@/src/server/briefs/defaultInstructions';
import type { InstructionProposal } from '@/src/server/briefs/editInstructions';
import { proposeInstructions } from './actions';

const inputClass =
  'rounded-md border border-line-muted bg-paper-raised px-3 py-2 text-sm text-ink disabled:opacity-50';

// The instructions, with an AI that can propose changes to them. A proposal
// changes nothing until it's accepted, and nothing is stored until Save.
export function InstructionsEditor({
  value,
  onChange,
  onProposing,
}: {
  value: string;
  onChange: (value: string) => void;
  // While a proposal is being written or read, the text must stay as it is.
  onProposing: (proposing: boolean) => void;
}) {
  const [request, setRequest] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [proposal, setProposal] = useState<InstructionProposal | null>(null);

  const ask = async () => {
    setPending(true);
    setError(null);
    onProposing(true);
    try {
      const result = await proposeInstructions(value, request);
      if (result.proposal?.edits.length) {
        setProposal(result.proposal);
        return;
      }
      setError(result.error ?? 'Your instructions already say that. Nothing to change.');
      onProposing(false);
    } catch {
      setError('Couldn’t reach the AI. Try again.');
      onProposing(false);
    } finally {
      setPending(false);
    }
  };
  const close = (accepted: boolean) => {
    if (accepted) {
      onChange(proposal!.instructions);
      setRequest('');
    }
    setProposal(null);
    onProposing(false);
  };

  return (
    <div className="flex flex-col gap-4">
      <label className="flex flex-col gap-1 text-sm text-ink-muted">
        <span className="text-lg font-semibold text-ink">Instructions</span>
        Everything the AI follows when it writes both reports. Edit any of it.
        <textarea
          rows={24}
          maxLength={30_000}
          readOnly={pending || proposal !== null}
          className={`${inputClass} read-only:opacity-60`}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-ink-faint">
        <span>{value.length.toLocaleString('en-US')} of 30,000 characters</span>
        <Button
          variant="ghost"
          size="sm"
          disabled={pending || proposal !== null || value === DEFAULT_INSTRUCTIONS}
          onClick={() => onChange(DEFAULT_INSTRUCTIONS)}
        >
          Reset to default
        </Button>
      </div>

      {proposal ? (
        <section
          aria-label="Proposed change"
          className="flex flex-col gap-4 rounded-md border border-line-muted bg-paper p-4"
        >
          <p className="text-sm font-medium text-ink">{proposal.summary || 'Proposed change'}</p>
          {proposal.edits.map((edit, index) => (
            <div key={index} className="flex flex-col gap-2 text-sm">
              {edit.find && (
                <div>
                  <p className="text-ink-faint">{edit.replace ? 'Before' : 'Removed'}</p>
                  <del className="block rounded-md bg-danger-soft px-3 py-2 whitespace-pre-wrap text-ink">
                    {edit.find}
                  </del>
                </div>
              )}
              {edit.replace && (
                <div>
                  <p className="text-ink-faint">{edit.find ? 'After' : 'Added at the end'}</p>
                  <ins className="block rounded-md bg-accent-soft px-3 py-2 whitespace-pre-wrap text-ink no-underline">
                    {edit.replace}
                  </ins>
                </div>
              )}
            </div>
          ))}
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={() => close(true)}>
              Accept
            </Button>
            <Button size="sm" variant="ghost" onClick={() => close(false)}>
              Discard
            </Button>
          </div>
        </section>
      ) : (
        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1 text-sm text-ink-muted">
            Change with AI
            <textarea
              rows={2}
              maxLength={2000}
              disabled={pending}
              className={inputClass}
              value={request}
              onChange={(event) => setRequest(event.target.value)}
              placeholder="Example: put anything about invoices in Today, and drop the Team heading."
            />
            <span className="text-ink-faint">
              It can only change these instructions, and shows you the change first.
            </span>
          </label>
          <div className="flex items-center gap-3">
            <Button variant="outline" size="sm" disabled={pending || !request.trim()} onClick={ask}>
              {pending ? 'Writing the change…' : 'Suggest a change'}
            </Button>
            {error && (
              <p role="alert" className="text-sm text-danger">
                {error}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
