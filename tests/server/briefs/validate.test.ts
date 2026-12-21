import type { Candidate, OpenItem } from '@/src/server/briefs/types';
import { validateReport } from '@/src/server/briefs/validate';
import { describe, expect, it } from 'vitest';

const candidate = (ref: string, kind: Candidate['kind'] = 'email'): Candidate => ({
  ref,
  kind,
  messageId: null,
  data: {},
});
const item = (ref: string, extra = {}) => ({
  ref,
  tier: 'today',
  heading: 'EverCrew',
  counterparty: 'Sam',
  status: 'Asked on Dec 20',
  ball: 'me',
  ...extra,
});
const open = (thread_key: string): OpenItem => ({
  thread_key,
  tier: 'this_week',
  heading: 'EverCrew',
  counterparty: 'Old',
  status_line: 'Still open',
  ball: 'them',
  action: null,
  due_on: null,
});
const check = (input: unknown, candidates: Candidate[], openItems: OpenItem[] = []) =>
  validateReport(input, {
    candidates,
    openItems,
    meetings: [],
    headings: ['AI Teammates', 'EverCrew'],
  });

describe('validateReport', () => {
  it('drops items about sources the model was never given, bad tiers and repeats', () => {
    const report = check(
      {
        items: [
          item('email:a'),
          item('email:a', { tier: 'sunday' }),
          item('email:invented'),
          item('email:b', { tier: 'urgent!!' }),
        ],
      },
      [candidate('email:a'), candidate('email:b')],
    );
    expect(report.items.map((i) => [i.thread_key, i.tier])).toEqual([['email:a', 'today']]);
  });

  it('orders by tier, then by the owner’s headings, with unknown headings last', () => {
    const report = check(
      {
        items: [
          item('1', { tier: 'radar' }),
          item('2', { heading: 'Made up' }),
          item('3', { heading: 'evercrew' }),
          item('4', { heading: 'AI Teammates' }),
        ],
      },
      ['1', '2', '3', '4'].map((ref) => candidate(ref)),
    );
    expect(report.items.map((i) => [i.thread_key, i.heading])).toEqual([
      ['4', 'AI Teammates'],
      ['3', 'EverCrew'],
      ['2', 'Other'],
      ['1', 'EverCrew'],
    ]);
  });

  it('keeps several commitments from one call, eight call items at most', () => {
    const report = check({ items: Array.from({ length: 10 }, () => item('call:x')) }, [
      candidate('call:x', 'call'),
    ]);
    expect(report.items).toHaveLength(8);
    expect(report.items[1].thread_key).toBe('call:x#2');
    expect(report.moreCallItems).toBe(2);
  });

  it('keeps an open item the model forgot, and closes only open ones it names', () => {
    const report = check(
      { items: [], resolved: ['email:done', 'email:unknown'] },
      [candidate('email:kept', 'carried')],
      [open('email:kept'), open('email:done')],
    );
    expect(report.items.map((i) => i.thread_key)).toEqual(['email:kept']);
    expect(report.resolved).toEqual(['email:done']);
  });

  it('ignores an impossible date and refuses something that is not a report', () => {
    const report = check({ items: [item('a', { dueOn: '2026-02-31' })] }, [candidate('a')]);
    expect(report.items[0].due_on).toBeNull();
    expect(() => check(undefined, [])).toThrow('no report');
    expect(() => check({ items: 'none' }, [])).toThrow('no report');
  });
});
