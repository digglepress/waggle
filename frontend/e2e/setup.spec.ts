import { expect, test } from '@playwright/test';

// A second temporary database starts with no users, independent of the seeded workspace.
test.use({ baseURL: 'http://127.0.0.1:8769' });

test('fresh install requires a token, creates one Owner and closes setup', async ({ page }) => {
  await page.goto('/login/');
  await expect(page).toHaveURL(/\/setup\/$/);
  await expect(page.locator('#bumblecd-bootstrap')).not.toContainText('test-install-token');
  await page.locator('[name=token]').fill('test-install-token');
  await page.locator('[name=username]').fill('first-owner');
  await page.locator('[name=password]').fill('browser-first-owner-credential');
  await page.locator('[name=password_confirm]').fill('different-password');
  await page.getByRole('button', { name: 'Create administrator' }).click();
  await expect(page.getByRole('alert')).toContainText('Passwords do not match');
  await page.locator('[name=password_confirm]').fill('browser-first-owner-credential');
  await page.getByRole('button', { name: 'Create administrator' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  const roles = await page.request.get('/api/ui/v1/team/roles/');
  expect(roles.ok()).toBeTruthy();
  expect((await roles.json()).roles).toEqual([expect.objectContaining({ name: 'Owner', system: true })]);
  const closed = await page.request.get('/setup/', { maxRedirects: 0 });
  expect(closed.status()).toBe(302);
  expect(closed.headers().location).toBe('/login/');
});
