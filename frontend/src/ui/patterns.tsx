import type { ReactNode } from 'react';

import {
  WaggleAnchor, WaggleCard, WaggleGroup, WaggleStack, WaggleText, WaggleTitle,
} from './primitives';

export function PageHeader({ title, subtitle, actions }: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}) {
  return (
    <WaggleGroup component="header" justify="space-between" align="end">
      <WaggleStack gap={4}>
        <WaggleTitle order={1}>{title}</WaggleTitle>
        {subtitle && <WaggleText >{subtitle}</WaggleText>}
      </WaggleStack>
      {actions}
    </WaggleGroup>
  );
}

export function ResourceRow({ title, href, detail, trailing }: {
  title: string;
  href: string;
  detail?: string;
  trailing?: ReactNode;
}) {
  return (
    <WaggleCard withBorder>
      <WaggleGroup justify="space-between">
        <WaggleStack gap={3} miw={0}>
          <WaggleAnchor href={href} fw={650}>{title}</WaggleAnchor>
          {detail && <WaggleText size="sm"  truncate>{detail}</WaggleText>}
        </WaggleStack>
        {trailing}
      </WaggleGroup>
    </WaggleCard>
  );
}
