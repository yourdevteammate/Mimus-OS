import { Card } from '@/components/ui/card';
import { Sparkline } from '@/components/ui/sparkline';
import { toSkyFinance, type FinanceSummary } from '@/src/server/finance/summary';
import { pipelineMoney, type PipelineSummary } from '@/src/server/marketing/pipeline';
import type { SourceActivity, WorkspaceActivity } from '@/src/server/workspaces/activity';
import type { WorkspaceMembership } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import { switchWorkspaceAction } from '../workspace-actions';

function Source({ label, activity }: { label: string; activity: SourceActivity }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm text-ink">{label}</p>
      <Sparkline data={activity.daily} />
    </div>
  );
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export function CompanyCard({
  membership,
  activity,
  finance,
  pipeline,
}: {
  membership: WorkspaceMembership;
  activity: WorkspaceActivity | undefined;
  finance: FinanceSummary | undefined;
  pipeline?: PipelineSummary;
}) {
  const headingId = `company-${membership.workspaceId}`;
  const money = finance && toSkyFinance(finance);
  const overdue = finance?.needsYou.filter((item) => item.kind === 'overdue_invoice').length ?? 0;

  return (
    <article aria-labelledby={headingId}>
      <Card className="flex h-full flex-col gap-4">
        <div>
          <h2 id={headingId} className="text-lg font-semibold text-ink">
            {membership.companyName}
          </h2>
          <p className="text-xs text-ink-faint">{membership.workspaceName}</p>
        </div>

        {activity && (
          <div className="grid grid-cols-2 gap-4">
            <Source
              label={`${plural(activity.email.total, 'email')} this week`}
              activity={activity.email}
            />
            <Source
              label={`${plural(activity.slack.total, 'Slack message')} this week`}
              activity={activity.slack}
            />
          </div>
        )}

        {money ? (
          <dl className="grid grid-cols-3 gap-2 text-sm">
            {[
              ['Cash', money.tiles[0].value],
              ['Revenue MTD', money.tiles[1].value],
              ['Overdue', String(overdue)],
            ].map(([term, value]) => (
              <div key={term}>
                <dt className="text-xs text-ink-faint">{term}</dt>
                <dd className="font-medium text-ink">{value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-sm text-ink-faint">QuickBooks not connected</p>
        )}

        {pipeline && (
          <p className="text-sm text-ink">
            Pipeline: {pipelineMoney.format(pipeline.openValue)} open · {pipeline.stalledCount}{' '}
            stalled
          </p>
        )}

        <div className="flex flex-col gap-1">
          <p className="text-xs uppercase text-ink-faint">Latest updates</p>
          {activity?.recent.length ? (
            <ul className="flex flex-col gap-1">
              {activity.recent.map((message) => (
                <li key={message.id} className="truncate text-sm text-ink">
                  {message.text}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-ink-faint">Nothing yet</p>
          )}
        </div>

        <form action={switchWorkspaceAction} className="mt-auto">
          <input type="hidden" name="workspaceId" value={membership.workspaceId} />
          <button
            type="submit"
            aria-label={`Open ${membership.companyName}`}
            className="text-sm font-medium text-accent-strong hover:text-accent"
          >
            Open Sky →
          </button>
        </form>
      </Card>
    </article>
  );
}
