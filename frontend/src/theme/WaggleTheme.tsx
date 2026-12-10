import {
  Button, Card, NavLink, createTheme, MantineProvider, type CSSVariablesResolver,
} from '@mantine/core';
import type { ReactNode } from 'react';

import { waggleBlue } from './palette';

const theme = createTheme({
  primaryColor: 'waggleBlue',
  primaryShade: { light: 7, dark: 8 },
  autoContrast: true,
  colors: { waggleBlue },
  defaultRadius: 'md',
  fontFamily: 'system-ui, sans-serif',
  headings: { fontWeight: '700' },
  components: {
    Button: Button.extend({ defaultProps: { size: 'sm' } }),
    Card: Card.extend({ defaultProps: { padding: 'md' } }),
    NavLink: NavLink.extend({ defaultProps: { variant: 'light' } }),
  },
});

const cssVariablesResolver: CSSVariablesResolver = () => ({
  variables: {},
  light: { '--waggle-canvas': '#f5f6f8' },
  dark: { '--waggle-canvas': '#13161d' },
});

export function WaggleTheme({ children, scheme }: { children: ReactNode; scheme: 'light' | 'dark' }) {
  return (
    <MantineProvider theme={theme} cssVariablesResolver={cssVariablesResolver} forceColorScheme={scheme}>
      {children}
    </MantineProvider>
  );
}
