import { expect, test, type Page } from '@playwright/test';
import { signIn } from './session';

async function capture(page: Page, stage: string) {
  const dir = process.env.BUMBLECD_SCREENSHOTS;
  if (!dir) return;
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(async () => {
      await Promise.allSettled(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished));
    });
    await page.screenshot({ path: dir + '/' + stage + '-' + width + '.png', fullPage: true });
    expect(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth)).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test('save a service, revise it, review and create two independent services from an earlier version', async ({ page }) => {
  test.setTimeout(75000);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const link = (name: string) => page.getByRole('link', { name, exact: true });
  const suffix = Date.now();
  const name = 'web-stack-' + suffix;
  await signIn(page);
  // The dashboard tests edit the shared demo service, including its routes.
  const csrf = await page.evaluate(() => JSON.parse(document.getElementById('bumblecd-bootstrap')!.textContent!).csrf);
  const source = await page.request.post('/api/ui/v1/panels/environments/1/new/registry/', {
    headers: { 'X-CSRFToken': csrf },
    data: { slug: 'source-' + suffix, connection: '1', image: 'nginx:alpine', port: '80', replicas: '1', variables: 'TOKEN=source-value' },
  });
  expect(source.ok()).toBe(true);
  const sourceId = (await source.json()).url.split('/')[2];
  await page.goto('/apps/' + sourceId + '/');
  await link('Save as Stack').click();
  await page.getByLabel('Stack name').fill(name);
  await page.getByLabel('Version notes').fill('First revision');
  await expect(page.getByText('source-value')).toHaveCount(0);
  await capture(page, 'save');
  await button('Save Stack').click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await button('Edit Stack').click();
  await page.getByLabel('Version notes').fill('New settings');
  await button('Save new version').click();
  await expect(page.getByRole('button', { name: /Version 2 .*New settings/ })).toBeVisible();
  await link('Create services').click();
  await page.getByLabel('Version', { exact: true }).selectOption('1');
  await button('Configure services').click();
  await page.getByLabel('Project').selectOption({ label: 'Example project' });
  await page.getByLabel('Environment', { exact: false }).first().selectOption({ label: 'Staging' });
  await page.getByLabel('Service name').fill('stack-web-a');
  await page.getByLabel('TOKEN').fill('first-private-value');
  await button('Duplicate').click();
  await expect(page.getByLabel('TOKEN').last()).toBeEmpty();
  await page.getByLabel('TOKEN').last().fill('second-private-value');
  await page.getByLabel('Service name').last().fill('stack-web-a');
  await page.getByLabel('Deploy after creation').uncheck();
  await button('Generate plan').click();
  await expect(page.getByText(/Duplicate service name/)).toBeVisible();
  await page.getByLabel('Service name').last().fill('stack-web-b');
  await page.getByLabel('Image').last().fill('nginx:stable');
  await capture(page, 'configure');
  await button('Generate plan').click();
  await expect(page.getByText('Image · Override')).toBeVisible();
  await expect(page.getByText('Image · Inherited')).toBeVisible();
  await expect(page.getByText('••••••', { exact: true })).toHaveCount(2);
  await expect(page.getByText(/private-value/)).toHaveCount(0);
  await capture(page, 'plan');
  await button('Continue to apply').click();
  await button('Apply plan').click();
  await expect(page.getByRole('heading', { name: /Stack run #/ })).toBeVisible();
  await expect(link('Open service')).toHaveCount(2);
  await link('View Stack').click();
  await button('Created services').click();
  await expect(link('Open service')).toHaveCount(2);
  await page.getByRole('link', { name: /^Run #/ }).first().click();
  await expect(page.getByRole('heading', { name: /Stack run #/ })).toBeVisible();
  await expect(link('Open service')).toHaveCount(2);
  await link('View Stack').click();
  await link('All stacks').click();
  await expect(page.getByText(/2 services · Created by browser-operator/)).toBeVisible();
  await page.evaluate(() => localStorage.setItem('bumblecd_theme', 'light'));
  await page.reload();
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await capture(page, 'library');
});
