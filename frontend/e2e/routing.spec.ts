import { expect, test } from '@playwright/test';

import { signIn } from './session';

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test('nested links, filters and history preserve the document and restore the right project', async ({ page }) => {
  const documents: string[] = [];
  const metadata: string[] = [];
  page.on('request', request => {
    if (request.resourceType() === 'document') documents.push(request.url());
    if (request.headers().accept === 'application/vnd.bumblecd.page+json') metadata.push(new URL(request.url()).pathname);
  });
  const nav = page.getByRole('navigation', { name: 'Primary' });
  const projects = nav.getByRole('link', { name: 'Projects', exact: true });
  await projects.click();
  const search = page.getByPlaceholder(/Filter projects/);
  await search.fill('Example');
  await expect(page).toHaveURL(/\/apps\/\?q=Example$/);
  await page.getByRole('link', { name: 'Example project', exact: true }).click();
  await expect(page).toHaveTitle(/Example project/);
  await page.getByRole('link', { name: 'Staging', exact: true }).click();
  await expect(page).toHaveURL(/\/apps\/environments\/1\/$/);
  await expect(projects).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'Staging', exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Example project', exact: true })).toBeVisible();
  await page.goBack();
  await expect(search).toHaveValue('Example');
  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Example project', exact: true })).toBeVisible();
  expect(metadata).toEqual(['/apps/', '/apps/projects/1/', '/apps/environments/1/', '/apps/projects/1/', '/apps/', '/apps/projects/1/']);
  expect(documents).toEqual([]);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Example project', exact: true })).toBeVisible();
});

test('cancelling a navigation preserves unsaved edits, then confirming permits navigation', async ({ page }) => {
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await page.getByRole('link', { name: 'New project', exact: true }).click();
  const field = page.getByRole('textbox', { name: 'Name' });
  await field.fill('Pending project');
  const servers = page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Servers' });
  const dialogs: string[] = [];
  page.on('dialog', async dialog => {
    dialogs.push(dialog.message());
    if (dialogs.length === 1) await dialog.dismiss();
    else await dialog.accept();
  });
  await servers.click();
  await expect(field).toHaveValue('Pending project');
  await servers.click();
  await expect(page).toHaveURL(/\/servers\/$/);
  expect(dialogs).toEqual(['Discard unsaved changes?', 'Discard unsaved changes?']);
});

test('expired sessions return to Django sign-in and preserve the requested destination', async ({ page, context }) => {
  await context.clearCookies();
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await expect(page).toHaveURL(/\/login\/\?next=\/apps\/$/);
  await expect(page.locator('[name=username]')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Primary' })).toHaveCount(0);
});

for (const [status, title] of [[403, 'Access denied'], [404, 'Page not found'], [500, 'Could not open this page']] as const) {
  test('recovers after a navigation returns ' + status, async ({ page }) => {
    await page.route('**/apps/', route => route.fulfill({ status }), { times: 1 });
    await page.getByRole('link', { name: 'Projects', exact: true }).click();
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await page.getByRole('link', { name: 'Back to dashboard' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  });
}
