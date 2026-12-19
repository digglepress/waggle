/* BumbleCD "Cold Signal" design tokens.
 *
 * Brand source palette:
 *   --ink-black:      #04080F
 *   --glaucous:       #507DBC
 *   --powder-blue:    #A1C6EA
 *   --pale-sky:       #BBD1EA
 *   --alabaster-grey: #DAE3E5
 *
 * Semantic values are exposed by BumbleCDTheme as --wg-* custom properties.
 * Feature components must use these tokens (via @/ui) rather than raw colours.
 */

export const palette = {
  inkBlack: '#04080F',
  glaucous: '#507DBC',
  powderBlue: '#A1C6EA',
  paleSky: '#BBD1EA',
  alabasterGrey: '#DAE3E5',
} as const;

export const brand = [
  '#EAF1F9', // 0: powder-blue soft surface
  '#DCE8F6', // 1: pale-sky tint
  '#BBD1EA', // 2: --pale-sky
  '#A1C6EA', // 3: --powder-blue
  '#7FA8E0', // 4: lifted glaucous (dark-mode links & focus)
  '#507DBC', // 5: --glaucous (dark-mode primary fill with #04080F ink text)
  '#3F6BA6', // 6: accessible glaucous (light-mode primary fill with #FFFFFF text, 5.43:1)
  '#335C92', // 7: light-mode hover (6.80:1 with #FFFFFF)
  '#2A4A79', // 8: light-mode ink & pressed (8.92:1 on #FFFFFF)
  '#182D4C', // 9: deep glaucous
] as const;

export const dangerRamp = [
  '#FCECED', '#F8D8DA', '#ECC0C2', '#DCA0A4', '#C9787E',
  '#B55258', '#A3363B', '#8A2B30', '#702226', '#54181B',
] as const;

export const warningRamp = [
  '#FBF3DF', '#F6E7BE', '#E8D49E', '#D5B975', '#B99848',
  '#967628', '#735312', '#5C420E', '#46320A', '#312207',
] as const;

export const successRamp = [
  '#E7F3F0', '#CFE8E2', '#B3D9D0', '#8EC2B6', '#61A697',
  '#3A8777', '#1F6356', '#184F45', '#123D35', '#0B2B25',
] as const;

export const staticTokens = {
  '--wg-ink-black': palette.inkBlack,
  '--wg-glaucous': palette.glaucous,
  '--wg-powder-blue': palette.powderBlue,
  '--wg-pale-sky': palette.paleSky,
  '--wg-alabaster-grey': palette.alabasterGrey,

  '--wg-font-sans': 'ui-sans-serif, system-ui, -apple-system, "Segoe UI Variable", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  '--wg-font-mono': '"SFMono-Regular", ui-monospace, "Cascadia Code", "Roboto Mono", Consolas, monospace',

  '--wg-text-2xs': '11px',
  '--wg-text-xs': '12px',
  '--wg-text-sm': '13px',
  '--wg-text-md': '14px',
  '--wg-text-lg': '16px',
  '--wg-text-xl': '20px',
  '--wg-text-2xl': '24px',
  '--wg-text-3xl': '30px',
  '--wg-text-4xl': '38px',

  '--wg-leading-tight': '1.15',
  '--wg-leading-snug': '1.35',
  '--wg-leading-normal': '1.55',

  '--wg-space-1': '4px',
  '--wg-space-2': '8px',
  '--wg-space-3': '12px',
  '--wg-space-4': '16px',
  '--wg-space-5': '20px',
  '--wg-space-6': '24px',
  '--wg-space-8': '32px',
  '--wg-space-10': '40px',
  '--wg-space-14': '56px',

  '--wg-radius-xs': '4px',
  '--wg-radius-sm': '6px',
  '--wg-radius-md': '8px',
  '--wg-radius-lg': '10px',
  '--wg-radius-xl': '12px',
  '--wg-radius-pill': '999px',

  '--wg-control-height': '36px',
  '--wg-control-height-sm': '30px',
  '--wg-sidebar-width': '232px',
  '--wg-topbar-height': '48px',
  '--wg-content-max': '1560px',

  '--wg-motion-fast': '140ms',
  '--wg-motion-base': '200ms',
  '--wg-ease': 'cubic-bezier(.2, .7, .2, 1)',

  '--wg-breakpoint-xs': '480px',
  '--wg-breakpoint-sm': '640px',
  '--wg-breakpoint-md': '768px',
  '--wg-breakpoint-lg': '1024px',
  '--wg-breakpoint-xl': '1280px',
  '--wg-breakpoint-2xl': '1536px',

  /* Console & code surfaces remain ink-black in both themes */
  '--wg-console-bg': '#04080F',
  '--wg-console-surface': '#0A111A',
  '--wg-console-border': '#1E2E40',
  '--wg-console-text': '#DAE3E5',
  '--wg-console-muted': '#9FB3C6',
  '--wg-console-selection': 'rgba(80, 125, 188, .38)',
} as const;

export const lightTokens = {
  '--wg-canvas': '#F4F7F9',
  '--wg-rail': '#E9EFF2',
  '--wg-surface': '#FFFFFF',
  '--wg-surface-raised': '#FFFFFF',
  '--wg-surface-sunken': '#E9EFF2',
  '--wg-surface-hover': '#EDF3F6',
  '--wg-surface-active': '#E1EAEF',

  '--wg-border': '#C9D6DC',
  '--wg-border-strong': '#79909E',
  '--wg-border-subtle': '#DCE5E9',

  '--wg-text': '#04080F',
  '--wg-text-muted': '#44586A',
  '--wg-text-subtle': '#566A7C',
  '--wg-text-inverse': '#F4F7F9',

  '--wg-brand': '#3F6BA6',
  '--wg-brand-fill': '#3F6BA6',
  '--wg-brand-hover': '#335C92',
  '--wg-brand-pressed': '#2A4A79',
  '--wg-brand-ink': '#2A4A79',
  '--wg-brand-text': '#FFFFFF',
  '--wg-brand-soft': '#EAF1F9',
  '--wg-brand-border': '#BBD1EA',
  '--wg-brand-accent': '#507DBC',

  '--wg-focus': '#3F6BA6',
  '--wg-focus-ring': '0 0 0 3px rgba(80, 125, 188, .32)',

  '--wg-success': '#1F6356',
  '--wg-success-soft': '#E7F3F0',
  '--wg-success-border': '#B3D9D0',

  '--wg-warning': '#735312',
  '--wg-warning-soft': '#FBF3DF',
  '--wg-warning-border': '#E8D49E',

  '--wg-danger': '#A3363B',
  '--wg-danger-soft': '#FCECED',
  '--wg-danger-border': '#ECC0C2',

  '--wg-info': '#2B5B9A',
  '--wg-info-soft': '#E8F0FA',
  '--wg-info-border': '#BBD1EA',

  '--wg-overlay': 'rgba(4, 8, 15, .52)',
  '--wg-shadow-sm': '0 1px 2px rgba(4, 8, 15, .05)',
  '--wg-shadow-md': '0 8px 24px -8px rgba(4, 8, 15, .14), 0 1px 3px rgba(4, 8, 15, .06)',
  '--wg-shadow-lg': '0 16px 36px -12px rgba(4, 8, 15, .20), 0 2px 6px rgba(4, 8, 15, .06)',

  '--wg-code-bg': '#04080F',
  '--wg-code-text': '#DAE3E5',
} as const;

export const darkTokens = {
  '--wg-canvas': '#04080F',
  '--wg-rail': '#070D15',
  '--wg-surface': '#0A111A',
  '--wg-surface-raised': '#0F1A26',
  '--wg-surface-sunken': '#02050A',
  '--wg-surface-hover': '#12202E',
  '--wg-surface-active': '#17283A',

  '--wg-border': '#1E2E40',
  '--wg-border-strong': '#4E6A88',
  '--wg-border-subtle': '#142231',

  '--wg-text': '#E6EEF5',
  '--wg-text-muted': '#9FB3C6',
  '--wg-text-subtle': '#869CB2',
  '--wg-text-inverse': '#04080F',

  '--wg-brand': '#7FA8E0',
  '--wg-brand-fill': '#507DBC',
  '--wg-brand-hover': '#93B8E8',
  '--wg-brand-pressed': '#A1C6EA',
  '--wg-brand-ink': '#A1C6EA',
  '--wg-brand-text': '#04080F',
  '--wg-brand-soft': '#12243A',
  '--wg-brand-border': '#2C4A6E',
  '--wg-brand-accent': '#507DBC',

  '--wg-focus': '#A1C6EA',
  '--wg-focus-ring': '0 0 0 3px rgba(161, 198, 234, .30)',

  '--wg-success': '#74D3C4',
  '--wg-success-soft': '#0C2623',
  '--wg-success-border': '#1E4D45',

  '--wg-warning': '#E7C56B',
  '--wg-warning-soft': '#261E0D',
  '--wg-warning-border': '#524019',

  '--wg-danger': '#FF9B9B',
  '--wg-danger-soft': '#2D1215',
  '--wg-danger-border': '#63282D',

  '--wg-info': '#8FC7FF',
  '--wg-info-soft': '#0F2238',
  '--wg-info-border': '#27486E',

  '--wg-overlay': 'rgba(2, 5, 10, .74)',
  '--wg-shadow-sm': '0 1px 2px rgba(0, 0, 0, .45)',
  '--wg-shadow-md': '0 12px 32px -8px rgba(0, 0, 0, .65), 0 1px 4px rgba(0, 0, 0, .4)',
  '--wg-shadow-lg': '0 20px 48px -12px rgba(0, 0, 0, .78), 0 2px 8px rgba(0, 0, 0, .45)',

  '--wg-code-bg': '#02050A',
  '--wg-code-text': '#DAE3E5',
} as const;

export const mantineMapping = {
  '--mantine-color-body': 'var(--wg-canvas)',
  '--mantine-color-text': 'var(--wg-text)',
  '--mantine-color-dimmed': 'var(--wg-text-muted)',
  '--mantine-color-anchor': 'var(--wg-brand-ink)',
  '--mantine-color-default-border': 'var(--wg-border)',
  '--mantine-color-default': 'var(--wg-surface)',
  '--mantine-color-default-hover': 'var(--wg-surface-hover)',
  '--mantine-color-error': 'var(--wg-danger)',
  '--mantine-color-placeholder': 'var(--wg-text-subtle)',
} as const;
