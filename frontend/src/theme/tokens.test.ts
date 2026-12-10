import { describe, expect, it } from 'vitest';

import { darkTokens, lightTokens, palette } from './tokens';

function luminance(hex: string) {
  const clean = hex.replace('#', '');
  const channels = [0, 2, 4].map((offset) => parseInt(clean.slice(offset, offset + 2), 16) / 255);
  const linear = channels.map((c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}

function contrastRatio(fg: string, bg: string) {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe('Cold Signal tokens WCAG 2.2 AA contrast', () => {
  it('meets AA text (>= 4.5:1) and UI edge (>= 3.0:1) contrast in light mode', () => {
    const pairs: [string, string, number][] = [
      [lightTokens['--wg-text'], lightTokens['--wg-canvas'], 4.5],
      [lightTokens['--wg-text'], lightTokens['--wg-surface'], 4.5],
      [lightTokens['--wg-text'], lightTokens['--wg-rail'], 4.5],
      [lightTokens['--wg-text-muted'], lightTokens['--wg-surface'], 4.5],
      [lightTokens['--wg-text-muted'], lightTokens['--wg-canvas'], 4.5],
      [lightTokens['--wg-text-subtle'], lightTokens['--wg-surface'], 4.5],
      [lightTokens['--wg-text-subtle'], lightTokens['--wg-rail'], 4.5],
      [lightTokens['--wg-brand-text'], lightTokens['--wg-brand-fill'], 4.5],
      [lightTokens['--wg-brand-text'], lightTokens['--wg-brand-hover'], 4.5],
      [lightTokens['--wg-brand-ink'], lightTokens['--wg-surface'], 4.5],
      [lightTokens['--wg-brand-ink'], lightTokens['--wg-brand-soft'], 4.5],
      [lightTokens['--wg-success'], lightTokens['--wg-success-soft'], 4.5],
      [lightTokens['--wg-warning'], lightTokens['--wg-warning-soft'], 4.5],
      [lightTokens['--wg-danger'], lightTokens['--wg-danger-soft'], 4.5],
      [lightTokens['--wg-info'], lightTokens['--wg-info-soft'], 4.5],
      [lightTokens['--wg-border-strong'], lightTokens['--wg-surface'], 3.0],
      [lightTokens['--wg-focus'], lightTokens['--wg-surface'], 3.0],
      [palette.alabasterGrey, palette.inkBlack, 4.5],
    ];
    for (const [fg, bg, min] of pairs) {
      expect(contrastRatio(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(min);
    }
  });

  it('meets AA text (>= 4.5:1) and UI edge (>= 3.0:1) contrast in dark mode', () => {
    const pairs: [string, string, number][] = [
      [darkTokens['--wg-text'], darkTokens['--wg-canvas'], 4.5],
      [darkTokens['--wg-text'], darkTokens['--wg-surface'], 4.5],
      [darkTokens['--wg-text'], darkTokens['--wg-surface-raised'], 4.5],
      [darkTokens['--wg-text'], darkTokens['--wg-rail'], 4.5],
      [darkTokens['--wg-text-muted'], darkTokens['--wg-surface'], 4.5],
      [darkTokens['--wg-text-muted'], darkTokens['--wg-canvas'], 4.5],
      [darkTokens['--wg-text-subtle'], darkTokens['--wg-surface'], 4.5],
      [darkTokens['--wg-brand'], darkTokens['--wg-surface'], 4.5],
      [darkTokens['--wg-brand-text'], darkTokens['--wg-brand-fill'], 4.5],
      [darkTokens['--wg-brand-text'], darkTokens['--wg-brand-hover'], 4.5],
      [darkTokens['--wg-brand-ink'], darkTokens['--wg-brand-soft'], 4.5],
      [darkTokens['--wg-success'], darkTokens['--wg-success-soft'], 4.5],
      [darkTokens['--wg-warning'], darkTokens['--wg-warning-soft'], 4.5],
      [darkTokens['--wg-danger'], darkTokens['--wg-danger-soft'], 4.5],
      [darkTokens['--wg-info'], darkTokens['--wg-info-soft'], 4.5],
      [darkTokens['--wg-border-strong'], darkTokens['--wg-surface-raised'], 3.0],
      [darkTokens['--wg-focus'], darkTokens['--wg-surface'], 3.0],
      [darkTokens['--wg-code-text'], darkTokens['--wg-code-bg'], 4.5],
    ];
    for (const [fg, bg, min] of pairs) {
      expect(contrastRatio(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(min);
    }
  });
});
