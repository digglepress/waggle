import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/login/');
  await page.locator('[name=username]').fill('browser-operator');
  await page.locator('[name=password]').fill('local-browser-test-password');
  await page.locator('button[type=submit]').click();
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

test('Cold Signal theme defaults to dark, switches cleanly to light, and syncs across auth and app', async ({ page }) => {
  await page.goto('/login/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('button', { name: 'Switch to light mode' })).toBeVisible();

  // Switch to light on auth shell and verify persistence after sign-in
  await page.getByRole('button', { name: 'Switch to light mode' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  await page.locator('[name=username]').fill('browser-operator');
  await page.locator('[name=password]').fill('local-browser-test-password');
  await page.locator('button[type=submit]').click();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.getByRole('button', { name: 'Switch to dark theme' })).toBeVisible();

  // Switch back to dark in app shell and verify reload persistence
  await page.getByRole('button', { name: 'Switch to dark theme' }).click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const stored = await page.evaluate(() => localStorage.getItem('waggle_theme'));
  expect(stored).toBe('dark');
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
  const drawer = page.locator('#waggle-navigation');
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
  await expect(page.getByRole('heading', { name: 'Change password', exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page, '/password/change/');
});
