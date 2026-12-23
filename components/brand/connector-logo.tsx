import type { Provider } from '@/src/server/connectors/types';
import Image, { type StaticImageData } from 'next/image';
import calendly from './connector-logos/calendly.svg';
import fireflies from './connector-logos/fireflies.png';
import gohighlevel from './connector-logos/gohighlevel.png';
import google from './connector-logos/google.svg';
import granola from './connector-logos/granola.png';
import microsoft from './connector-logos/microsoft.svg';
import quickbooks from './connector-logos/quickbooks.svg';
import slack from './connector-logos/slack.svg';
import stripe from './connector-logos/stripe.svg';

const LOGOS: Record<Provider, StaticImageData> = {
  calendly,
  fireflies,
  gohighlevel,
  google,
  granola,
  microsoft,
  quickbooks,
  slack,
  stripe,
};

// Decorative: the connector's name always sits beside it. The tile stays
// white in dark mode, because the marks are drawn for a light background.
export function ConnectorLogo({ provider }: { provider: Provider }) {
  return (
    <span className="flex size-11 shrink-0 items-center justify-center rounded-md border border-line-muted bg-white">
      <Image src={LOGOS[provider]} alt="" unoptimized className="size-7 object-contain" />
    </span>
  );
}
