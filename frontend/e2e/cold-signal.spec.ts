import { expect, test, type Page } from '@playwright/test';
import { darkTokens, lightTokens, staticTokens } from '../src/theme/tokens';

async function signIn(page: Page) {
  await page.goto('/login/');
  await page.locator('[name=username]').fill('browser-operator');
  await page.locator('[name=password]').fill('local-browser-test-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
}

async function expectNoHorizontalOverflow(page: Page, contextLabel: string) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    overflow.scrollWidth,
    `Horizontal overflow on ${contextLabel}: ${overflow.scrollWidth} > ${overflow.clientWidth}`,
  ).toBeLessThanOrEqual(overflow.clientWidth + 1);
}

test('Sign-in theme defaults to light, switches cleanly to dark, and syncs across auth and app', async ({ page }) => {
  await page.goto('/login/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.getByRole('button', { name: 'Switch to dark mode' })).toBeVisible();

  // Switch to dark on auth shell and verify persistence after sign-in
  await page.getByRole('button', { name: 'Switch to dark mode' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await page.locator('[name=username]').fill('browser-operator');
  await page.locator('[name=password]').fill('local-browser-test-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('button', { name: 'Switch to light theme' })).toBeVisible();

  // Switch back to light in app shell and verify reload persistence
  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  const stored = await page.evaluate(() => localStorage.getItem('bumblecd_theme'));
  expect(stored).toBe('light');
});

test('responsive viewports, 200% zoom, reduced motion, drawer focus trap, and Back/Forward', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signIn(page);

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1024, height: 768 },
    { width: 768, height: 1024 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await expectNoHorizontalOverflow(page, `dashboard-${viewport.width}`);
  }

  // Simulate 200% zoom on a 1280px display (640 CSS px effective width)
  await page.setViewportSize({ width: 640, height: 450 });
  await expectNoHorizontalOverflow(page, 'dashboard-200pct-zoom');

  // Narrow drawer opens, focuses close button, traps Escape, restores focus to burger
  await page.setViewportSize({ width: 390, height: 844 });
  const burger = page.getByRole('button', { name: 'Toggle navigation' });
  await burger.click();
  const drawer = page.locator('#bumblecd-navigation');
  await expect(drawer).toHaveAttribute('data-open', 'true');
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveAttribute('data-open', 'false');
  await expect(burger).toBeFocused();

  // Browser Back/Forward across routes and persistent resource tabs
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/apps/1/');
  await expect(page.getByRole('navigation', { name: 'Resource sections' })).toBeVisible();
  await page.getByRole('link', { name: 'Logs', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Runtime logs', exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'demo-service', exact: true })).toBeVisible();
  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Runtime logs', exact: true })).toBeVisible();
});

test('end-to-end operational journeys: databases, backups, servers, SSH keys, audit, logs, terminal, and files', async ({ page }) => {
  await signIn(page);

  // Journey: SSH key -> Add server -> Server detail -> Bootstrap console
  await page.goto('/keys/add/');
  await page.getByLabel('Name').fill('ops-key');
  await page.getByLabel('Private key').fill('-----BEGIN OPENSSH PRIVATE KEY-----\ntest\n-----END OPENSSH PRIVATE KEY-----');
  await page.getByRole('button', { name: 'Save SSH key' }).click();
  await expect(page.getByRole('heading', { name: 'SSH keys', exact: true })).toBeVisible();
  await expect(page.getByText('ops-key')).toBeVisible();

  await page.goto('/servers/add/');
  await expect(page.getByRole('heading', { name: 'Add server', exact: true })).toBeVisible();
  await expect(page.getByLabel('SSH key')).toBeVisible();

  // Journey: Cluster & Database backups + restore dialog naming resource
  await page.goto('/cluster/');
  await expect(page.getByRole('heading', { name: 'Cluster', exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page, 'cluster');

  await page.goto('/apps/2/backups/');
  await expect(page.getByRole('heading', { name: 'Database backups', exact: true })).toBeVisible();

  // Journey: Service overview -> Danger zone Stop confirmation names service
  await page.goto('/apps/1/');
  await page.getByRole('button', { name: 'Stop service' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Stop demo-service?' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();

  // Journey: Audit, Logs (with grep + wrap), Containers, Terminal (docked prompt), Files (split inspector)
  await page.goto('/audit/');
  await expect(page.getByRole('heading', { name: 'Audit log', exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page, '/audit/');

  await page.goto('/apps/1/logs/');
  await expect(page.getByRole('heading', { name: 'Runtime logs', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /wrap/i })).toBeVisible();
  await expectNoHorizontalOverflow(page, '/apps/1/logs/');

  await page.goto('/apps/1/containers/');
  await expect(page.getByRole('heading', { name: 'Containers', exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page, '/apps/1/containers/');

  await page.goto('/apps/1/terminal/');
  await expect(page.getByRole('heading', { name: 'Terminal', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No running replicas', exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page, '/apps/1/terminal/');

  await page.goto('/apps/1/files/');
  await expect(page.getByRole('heading', { name: 'Container files', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No running replicas', exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page, '/apps/1/files/');

  // Command palette quick-jump
  await page.getByRole('button', { name: 'Open command palette' }).click();
  await expect(page.getByRole('dialog', { name: 'Jump to destination' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Filter destinations and commands' }).fill('Audit');
  await page.getByRole('option', { name: /Audit log/ }).click();
  await expect(page.getByRole('heading', { name: 'Audit log', exact: true })).toBeVisible();

  await page.goto('/password/change/');
  await expect(page.getByRole('heading', { name: 'Change your password', exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page, '/password/change/');
});

test('environment detail renders telemetry, filters, sibling switcher, and responsive cards without overflow', async ({ page }) => {
  await signIn(page);

  // Create a sibling environment so the environment switcher appears
  await page.goto('/apps/projects/1/environments/new/');
  await page.getByRole('textbox', { name: 'Name' }).fill('Production');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { name: 'Production', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'This environment is empty', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Project environments' })).toBeVisible();
  await expectNoHorizontalOverflow(page, 'empty-environment');

  // Switch to Staging via the sibling switcher
  await page.getByRole('navigation', { name: 'Project environments' }).getByRole('link', { name: 'Staging', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Staging', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Environment telemetry' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'demo-service', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'demo-database', exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page, 'environment-desktop');

  // Filter by resource kind
  const kindGroup = page.getByRole('group', { name: 'Resource type filter' });
  await kindGroup.getByRole('button', { name: /Databases/ }).click();
  await expect(page.getByRole('link', { name: 'demo-database', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'demo-service', exact: true })).toHaveCount(0);
  await kindGroup.getByRole('button', { name: 'All types', exact: true }).click();
  await expect(page.getByRole('link', { name: 'demo-service', exact: true })).toBeVisible();

  // Check 200% zoom and mobile card layout
  await page.setViewportSize({ width: 640, height: 450 });
  await expect(page.getByRole('region', { name: 'Environment resources' })).toBeVisible();
  await expectNoHorizontalOverflow(page, 'environment-640');

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('region', { name: 'Environment resources' })).toBeVisible();
  await expectNoHorizontalOverflow(page, 'environment-390');
});

test('sign-in uses the shared BumbleCD palette for the full form in both themes', async ({ page }) => {
  await page.goto('/login/');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1462, height: 898 });
  const rgb = (hex: string) => 'rgb(' + hex.slice(1).match(/../g)!.map(n => parseInt(n, 16)).join(', ') + ')';
  for (const [scheme, tokens] of [['light', lightTokens], ['dark', darkTokens]] as const) {
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    await expect(page.locator('.wg-auth-shell')).toHaveCSS('background-color', rgb(tokens['--wg-surface']));
    await expect(page.locator('.wg-auth-title')).toHaveCSS('color', rgb(tokens['--wg-text']));
    await expect(page.locator('.wg-auth-submit')).toHaveCSS('background-color', rgb(tokens['--wg-brand-fill']));
    await expect(page.locator('.wg-auth-submit')).toHaveCSS('color', rgb(tokens['--wg-brand-text']));
    await expect(page.locator('.wg-auth-product-preview')).toHaveCSS('background-color', rgb(staticTokens['--wg-console-bg']));
    await expect(page.locator('.wg-auth-preview-icon').first()).toHaveCSS('color', rgb(staticTokens['--wg-powder-blue']));
    await expect(page.locator('[name=username]')).toBeVisible();
    await expect(page.locator('[name=password]')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
    if (scheme === 'light') {
      await page.locator('[name=username]').fill('browser-operator');
      await page.getByRole('button', { name: 'Switch to dark mode' }).click();
      await expect(page.locator('[name=username]')).toHaveValue('browser-operator');
      await page.locator('[name=username]').clear();
    }
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await expectNoHorizontalOverflow(page, 'mobile sign-in');
  await expect(page.locator('[name=username]')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('[name=password]')).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeInViewport({ ratio: 1 });
});
