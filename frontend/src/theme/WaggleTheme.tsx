import { useEffect, type ReactNode } from 'react';
import {
  Button, Card, Modal, NavLink, Paper, Select, Table, Textarea, TextInput,
  createTheme, MantineProvider, type CSSVariablesResolver,
} from '@mantine/core';

import { waggle } from './palette';
import { darkTokens, lightTokens, mantineMapping, staticTokens } from './tokens';

const theme = createTheme({
  primaryColor: 'waggle',
  primaryShade: { light: 7, dark: 5 },
  autoContrast: true,
  colors: { waggle },
  defaultRadius: 'md',
  fontFamily: 'var(--wg-font-sans)',
  fontFamilyMonospace: 'var(--wg-font-mono)',
  fontSizes: { xs: '12px', sm: '13px', md: '14px', lg: '16px', xl: '18px' },
  lineHeights: { xs: '1.45', sm: '1.5', md: '1.55', lg: '1.5', xl: '1.45' },
  headings: {
    fontFamily: 'var(--wg-font-sans)',
    fontWeight: '680',
    sizes: {
      h1: { fontSize: '30px', lineHeight: '1.15', fontWeight: '680' },
      h2: { fontSize: '20px', lineHeight: '1.25', fontWeight: '660' },
      h3: { fontSize: '16px', lineHeight: '1.35', fontWeight: '650' },
      h4: { fontSize: '14px', lineHeight: '1.4', fontWeight: '650' },
    },
  },
  radius: { xs: '4px', sm: '6px', md: '8px', lg: '12px', xl: '18px' },
  spacing: { xs: '8px', sm: '12px', md: '16px', lg: '24px', xl: '32px' },
  components: {
    Button: Button.extend({
      defaultProps: { size: 'md', radius: 'md' },
      styles: { root: { fontWeight: 600 } },
    }),
    Card: Card.extend({ defaultProps: { padding: 'lg', radius: 'lg', withBorder: true } }),
    Paper: Paper.extend({ defaultProps: { radius: 'lg', withBorder: true } }),
    NavLink: NavLink.extend({ defaultProps: { variant: 'light' } }),
    TextInput: TextInput.extend({ defaultProps: { size: 'md' } }),
    Textarea: Textarea.extend({ defaultProps: { size: 'md' } }),
    Select: Select.extend({ defaultProps: { size: 'md' } }),
    Modal: Modal.extend({ defaultProps: { radius: 'lg', centered: true, overlayProps: { backgroundOpacity: 0.5, blur: 2 } } }),
    Table: Table.extend({ defaultProps: { verticalSpacing: 'sm', horizontalSpacing: 'md' } }),
  },
});

const cssVariablesResolver: CSSVariablesResolver = () => ({
  variables: { ...staticTokens, ...mantineMapping },
  light: lightTokens,
  dark: darkTokens,
});

export function WaggleTheme({ children, scheme }: { children: ReactNode; scheme: 'light' | 'dark' }) {
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = scheme;
    root.style.colorScheme = scheme;
    try {
      localStorage.setItem('waggle_theme', scheme);
    } catch {
      /* Storage may be unavailable in private mode. */
    }
    document.getElementById('meta-theme-color')?.setAttribute(
      'content', scheme === 'dark' ? darkTokens['--wg-canvas'] : lightTokens['--wg-canvas'],
    );
  }, [scheme]);

  return (
    <MantineProvider theme={theme} cssVariablesResolver={cssVariablesResolver} forceColorScheme={scheme}>
      {children}
    </MantineProvider>
  );
}
