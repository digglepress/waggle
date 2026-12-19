import { useEffect, type ReactNode } from 'react';
import {
  Alert, Badge, Button, Card, Checkbox, Modal, NativeSelect, NavLink, NumberInput, Paper,
  PasswordInput, Table, Textarea, TextInput, createTheme, MantineProvider,
  type CSSVariablesResolver,
} from '@mantine/core';

import { bumblecd } from './palette';
import {
  dangerRamp, darkTokens, lightTokens, mantineMapping, staticTokens, successRamp, warningRamp,
} from './tokens';

const theme = createTheme({
  primaryColor: 'bumblecd',
  primaryShade: { light: 6, dark: 5 },
  autoContrast: true,
  colors: {
    bumblecd,
    red: dangerRamp,
    yellow: warningRamp,
    green: successRamp,
    blue: bumblecd,
  },
  defaultRadius: 'sm',
  fontFamily: 'var(--wg-font-sans)',
  fontFamilyMonospace: 'var(--wg-font-mono)',
  fontSizes: { xs: '12px', sm: '13px', md: '14px', lg: '16px', xl: '20px' },
  lineHeights: { xs: '1.35', sm: '1.45', md: '1.55', lg: '1.5', xl: '1.35' },
  headings: {
    fontFamily: 'var(--wg-font-sans)',
    fontWeight: '650',
    sizes: {
      h1: { fontSize: '30px', lineHeight: '1.15', fontWeight: '680' },
      h2: { fontSize: '20px', lineHeight: '1.25', fontWeight: '650' },
      h3: { fontSize: '16px', lineHeight: '1.35', fontWeight: '640' },
      h4: { fontSize: '14px', lineHeight: '1.4', fontWeight: '640' },
    },
  },
  radius: { xs: '4px', sm: '6px', md: '8px', lg: '10px', xl: '12px' },
  spacing: { xs: '8px', sm: '12px', md: '16px', lg: '24px', xl: '32px' },
  components: {
    Button: Button.extend({
      defaultProps: { size: 'sm', radius: 'sm' },
      styles: { root: { fontWeight: 600, minHeight: '36px' } },
    }),
    Card: Card.extend({ defaultProps: { padding: 'md', radius: 'lg', withBorder: true } }),
    Paper: Paper.extend({ defaultProps: { radius: 'lg', withBorder: true } }),
    NavLink: NavLink.extend({ defaultProps: { variant: 'light' } }),
    TextInput: TextInput.extend({ defaultProps: { size: 'sm', radius: 'sm' } }),
    Textarea: Textarea.extend({ defaultProps: { size: 'sm', radius: 'sm' } }),
    PasswordInput: PasswordInput.extend({ defaultProps: { size: 'sm', radius: 'sm' } }),
    NativeSelect: NativeSelect.extend({ defaultProps: { size: 'sm', radius: 'sm' } }),
    NumberInput: NumberInput.extend({ defaultProps: { size: 'sm', radius: 'sm' } }),
    Checkbox: Checkbox.extend({ defaultProps: { size: 'sm', radius: 'xs' } }),
    Alert: Alert.extend({ defaultProps: { radius: 'md', variant: 'light' } }),
    Badge: Badge.extend({ defaultProps: { radius: 'xl', variant: 'light' } }),
    Modal: Modal.extend({
      defaultProps: {
        radius: 'lg',
        centered: true,
        overlayProps: { backgroundOpacity: 0.56 },
      },
    }),
    Table: Table.extend({ defaultProps: { verticalSpacing: 'sm', horizontalSpacing: 'md' } }),
  },
});

const cssVariablesResolver: CSSVariablesResolver = () => ({
  variables: { ...staticTokens, ...mantineMapping },
  light: lightTokens,
  dark: darkTokens,
});

export function BumbleCDTheme({ children, scheme }: { children: ReactNode; scheme: 'light' | 'dark' }) {
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = scheme;
    root.style.colorScheme = scheme;
    try {
      localStorage.setItem('bumblecd_theme', scheme);
    } catch {
      /* Storage may be unavailable in private mode. */
    }
    document.getElementById('meta-theme-color')?.setAttribute(
      'content', scheme === 'dark' ? darkTokens['--wg-canvas'] : lightTokens['--wg-canvas'],
    );
  }, [scheme]);

  return (
    <MantineProvider env={import.meta.env.MODE === 'test' ? 'test' : 'default'} theme={theme} cssVariablesResolver={cssVariablesResolver} forceColorScheme={scheme}>
      {children}
    </MantineProvider>
  );
}
