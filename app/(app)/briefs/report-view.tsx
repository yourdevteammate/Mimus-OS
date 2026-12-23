import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import type { ItemStatus, StoredReport } from '@/src/server/briefs/reports';
import {
  TIERS,
  type BriefKind,
  type Meeting,
  type ReportItem,
  type Tier,
} from '@/src/server/briefs/types';
import { ItemActions } from './item-actions';

const TIER_TITLES: Record<BriefKind, Record<Tier, string>> = {
  morning: {
    today: 'Today',
    this_week: 'This week',
    sunday: 'Sunday batch',
    radar: 'Waiting, nothing to do',
  },
  midday: {
    today: 'Rest of today',
    this_week: 'This week',
    sunday: 'Sunday batch',
    radar: 'Radar',
  },
  eod: {
    today: 'Tonight and tomorrow',
    this_week: 'This week',
    sunday: 'Sunday batch',
    radar: 'Radar',
  },
};

const STATUS_MESSAGES: Record<Exclude<StoredReport['status'], 'ok'>, string> = {
  running: 'Mimus is writing this report. Refresh in a minute or two.',
  failed: 'This report couldn’t be written.',
  spend_cap_reached: 'This workspace has reached its AI spend limit for the month.',
};

export function ReportView({
  report,
  statuses,
}: {
  report: StoredReport;
  statuses: Record<string, ItemStatus>;
}) {
  if (report.status !== 'ok' || !report.content) {
    return (
      <Card>
        <p className="text-sm text-ink-muted">
          {STATUS_MESSAGES[report.status === 'ok' ? 'failed' : report.status]}
        </p>
      </Card>
    );
  }
  const { content } = report;
  const today = content.meetings.filter((meeting) => meeting.day === 'today');
  const tomorrow = content.meetings.filter((meeting) => meeting.day === 'tomorrow');

  return (
    <div className="flex flex-col gap-6">
      {report.coverage.length > 0 && (
        <ul aria-label="Coverage" className="flex flex-col gap-1 text-sm text-ink-muted">
          {report.coverage.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {(report.kind === 'morning' ? content.meetings.length > 0 : tomorrow.length > 0) && (
        <Card>
          <h2 className="mb-3 text-lg font-semibold text-ink">
            {report.kind === 'morning' ? 'Run of show' : 'Tomorrow'}
          </h2>
          {report.kind === 'morning' && (
            <ul className="flex flex-col gap-4">
              {today.map((meeting) => (
                <MeetingRow key={meeting.eventId} meeting={meeting} timeZone={content.timeZone} />
              ))}
            </ul>
          )}
          {report.kind === 'morning' && tomorrow.length > 0 && (
            <h3 className="mt-5 mb-2 text-sm font-semibold text-ink-muted">Tomorrow</h3>
          )}
          <ul className="flex flex-col gap-4">
            {tomorrow.map((meeting) => (
              <MeetingRow key={meeting.eventId} meeting={meeting} timeZone={content.timeZone} />
            ))}
          </ul>
        </Card>
      )}
      {content.items.length === 0 && (
        <Card>
          <p className="text-sm text-ink-muted">Nothing needs you.</p>
        </Card>
      )}
      {TIERS.map((tier) => {
        // Numbered across the whole report; items arrive sorted by tier.
        const items = content.items.flatMap((item, index) =>
          item.tier === tier ? [{ item, number: index + 1 }] : [],
        );
        if (!items.length) return null;
        const headings = [...new Set(items.map(({ item }) => item.heading))];
        return (
          <Card key={tier}>
            <h2 className="mb-3 text-lg font-semibold text-ink">
              {TIER_TITLES[report.kind][tier]}
            </h2>
            <div className="flex flex-col gap-5">
              {headings.map((heading) => (
                <section key={heading} aria-label={heading} className="flex flex-col gap-3">
                  <h3 className="text-sm font-semibold text-ink-muted">{heading}</h3>
                  <ul className="flex flex-col divide-y divide-line-muted">
                    {items
                      .filter(({ item }) => item.heading === heading)
                      .map(({ item, number }) => (
                        <ItemRow
                          key={item.id}
                          item={item}
                          number={number}
                          status={statuses[item.id] ?? 'open'}
                        />
                      ))}
                  </ul>
                </section>
              ))}
            </div>
          </Card>
        );
      })}
      <div className="flex flex-col gap-1 text-sm text-ink-muted">
        {content.moreCallItems > 0 && <p>{content.moreCallItems} more call items not listed.</p>}
        {content.stripePulse && <p>{content.stripePulse}</p>}
        {content.pipelinePulse && <p>{content.pipelinePulse}</p>}
        {content.ignored && <p>Left out: {content.ignored}</p>}
      </div>
    </div>
  );
}

function draftFor(item: ReportItem) {
  const about = `${item.counterparty}: ${item.status_line}`;
  if (item.draft === 'recap')
    return { label: 'Draft recap', question: `Draft a follow-up recap email. ${about}` };
  if (item.ball === 'them')
    return { label: 'Draft a nudge', question: `Draft a short, polite follow-up email. ${about}` };
  if (item.draft === 'reply')
    return { label: 'Draft reply', question: `Draft a reply email. ${about}` };
  return null;
}

function ItemRow({
  item,
  number,
  status,
}: {
  item: ReportItem;
  number: number;
  status: ItemStatus;
}) {
  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
      <div className={`flex flex-col gap-1 ${status === 'open' ? '' : 'opacity-50'}`}>
        <p className="font-medium text-ink">
          {number}. {item.counterparty}{' '}
          {item.critical && <Badge variant="danger-soft">Critical</Badge>}
        </p>
        <p className="text-sm text-ink-muted">
          {item.status_line} {item.ball === 'me' ? 'Waiting on you.' : 'Waiting on them.'}
          {item.due_on && ` Date: ${item.due_on}.`}
        </p>
        {item.action && <p className="text-sm text-ink">{item.action}</p>}
        {item.messageId && (
          <Link
            href={`/sources/message/${item.messageId}`}
            className="self-start text-sm text-accent-strong hover:text-accent"
          >
            Open source<span className="sr-only">: {item.counterparty}</span>
          </Link>
        )}
      </div>
      <ItemActions id={item.id} name={item.counterparty} status={status} draft={draftFor(item)} />
    </li>
  );
}

function MeetingRow({ meeting, timeZone }: { meeting: Meeting; timeZone: string }) {
  const time = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' });
  return (
    <li className="flex flex-col gap-1">
      <p className="font-medium text-ink">
        {meeting.allDay ? 'All day' : time.format(new Date(meeting.startsAt))} · {meeting.title}
      </p>
      {meeting.attendees.length > 0 && (
        <p className="text-sm text-ink-muted">{meeting.attendees.join(', ')}</p>
      )}
      {meeting.flags.map((flag) => (
        <p key={flag} className="text-sm text-danger">
          {flag}
        </p>
      ))}
      {meeting.context && <p className="text-sm text-ink">{meeting.context}</p>}
      {meeting.sellOn && <p className="text-sm text-ink">Sell on: {meeting.sellOn}</p>}
      {meeting.risk && <p className="text-sm text-ink">Risk: {meeting.risk}</p>}
    </li>
  );
}
