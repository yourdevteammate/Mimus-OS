import type { BriefKind } from '@/src/server/briefs/types';
import { connectionLabel } from '@/src/server/connectors/labels';
import type { AccountType, Provider } from '@/src/server/connectors/types';

type SourceAccount = { provider: string; account_type: string };

export const sourceKey = (account: SourceAccount) => `${account.provider}/${account.account_type}`;

const BOTH: BriefKind[] = ['morning', 'eod'];
const source = (provider: Provider, accountType: AccountType, kinds = BOTH) => ({
  key: sourceKey({ provider, account_type: accountType }),
  label: connectionLabel(provider, accountType),
  kinds,
});

// Everything a brief can read, in the order Brief settings lists it.
export const SOURCES = [
  source('google', 'email'),
  source('google', 'calendar'),
  source('microsoft', 'email'),
  source('microsoft', 'calendar'),
  source('slack', 'slack'),
  source('calendly', 'scheduling'),
  source('fireflies', 'meetings'),
  source('granola', 'meetings'),
  source('stripe', 'payments', ['morning']),
];
