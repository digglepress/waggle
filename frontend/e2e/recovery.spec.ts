import { expect, test, type Page } from '@playwright/test';
import { signIn } from './session';

async function capture(page: Page, name: string, open?: () => Promise<void>) {
  const dir = process.env.BUMBLECD_SCREENSHOTS;
  if (!dir) return;
  for (const mode of ['light', 'dark']) {
    const toggle = page.getByRole('button', { name: 'Switch to ' + mode + ' theme' });
    if (await toggle.isVisible()) await toggle.click();
    if (open) await open();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.screenshot({ path: dir + '/' + name + '-' + mode + '-' + width + '.png', fullPage: true, animations: 'disabled' });
      expect(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth)).toBe(true);
    }
    if (open) await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1440, height: 900 });
  }
}

test('edit server placement labels and handle a concurrent update', async ({ page }) => {
  await signIn(page);
  await page.goto('/servers/101/');
  const field = page.getByLabel('Node labels');
  const save = page.getByRole('button', { name: 'Save labels' });
  await expect(field).toHaveValue('zone=north');
  await capture(page, 'labels');
  const csrf = await page.evaluate(() => JSON.parse(document.getElementById('bumblecd-bootstrap')!.textContent!).csrf);
  const response = await page.request.post('/api/ui/v1/servers/101/labels/', {
    headers: { 'X-CSRFToken': csrf }, data: { previous: { zone: 'north' }, labels: 'zone=west' },
  });
  expect(response.ok()).toBe(true);
  await field.fill('zone=east');
  await save.click();
  await expect(page.getByText(/Node labels changed/)).toBeVisible();
  await page.getByRole('button', { name: 'Reload labels' }).click();
  await expect(field).toHaveValue('zone=west');
  await field.fill('zone=east');
  await save.click();
  await expect(page.getByText('Node labels saved.')).toBeVisible();
  await expect(field).toHaveValue('zone=east');
});

test('configure readiness, edit probes, pause recovery and inspect cluster events', async ({ page }) => {
  test.setTimeout(60000);
  await signIn(page);
  await page.goto('/apps/environments/1/');
  const settings = page.getByRole('button', { name: 'Network & quotas' });
  await capture(page, 'policy', async () => {
    await settings.click();
    await expect(page.getByRole('dialog')).toBeVisible();
  });
  await settings.click();
  const dialog = page.getByRole('dialog', { name: 'Network and quotas' });
  await dialog.getByLabel('Services', { exact: true }).fill('500');
  await dialog.getByRole('button', { name: 'Save settings' }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await page.getByRole('button', { name: 'Network & quotas' }).click();
  await expect(dialog.getByLabel('Services', { exact: true })).toHaveValue('500');
  await page.goto('/apps/environments/1/new/registry/');
  const slug = 'checks-' + Date.now();
  await page.getByLabel('Service name').fill(slug);
  await page.getByLabel('Source connection').selectOption({ label: 'Docker Hub (docker.io)' });
  await page.getByLabel('Image reference').fill('nginx:alpine');
  await page.getByRole('button', { name: 'Scheduling' }).click();
  await page.getByLabel('Reserve CPU (millicores)').fill('100');
  await page.getByLabel('Required node labels').fill('region=lagos');
  await page.getByLabel('Spread by label').fill('zone');
  await capture(page, 'placement');
  await page.getByRole('button', { name: 'Health checks' }).click();
  await page.getByLabel('Readiness', { exact: true }).selectOption('http');
  await page.getByRole('group', { name: 'Readiness settings' }).getByLabel('Path').fill('/readyz');
  await page.getByRole('button', { name: 'Save service' }).click();
  await page.getByRole('link', { name: 'Health checks', exact: true }).click();
  await expect(page.getByLabel('Readiness', { exact: true })).toHaveValue('http');
  await expect(page.getByLabel('Path')).toHaveValue('/readyz');
  await page.getByLabel('Liveness', { exact: true }).selectOption('tcp');
  await page.getByRole('button', { name: 'Save health check' }).click();
  await expect(page.getByText(/Health check settings saved/)).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Liveness', { exact: true })).toHaveValue('tcp');
  await capture(page, 'checks');
  await page.getByRole('link', { name: 'Service overview', exact: true }).click();
  await page.getByLabel('Recovery policy').selectOption('paused');
  await page.getByRole('button', { name: 'Save policy' }).click();
  await expect(page.getByText('Recovery policy set to Paused.')).toBeVisible();
  await capture(page, 'recovery');
  await page.goto('/cluster/');
  await expect(page.getByRole('heading', { name: 'Cluster events' })).toBeVisible();
  await expect(page.getByRole('link', { name: slug, exact: true })).toBeVisible();
  await capture(page, 'events');
});

test('inspect monitoring and switch between automatic and manual scaling', async ({ page }) => {
  test.setTimeout(90000);
  await signIn(page);
  await page.getByRole('link', { name: 'Monitoring', exact: true }).click();
  await expect(page.getByText('Free CPU')).toBeVisible();
  await capture(page, 'cluster-monitoring');
  await page.goto('/apps/3/monitoring/');
  await expect(page.getByText('Replica 1 · sampletask')).toBeVisible();
  await page.getByLabel('History window').selectOption('15');
  await expect(page.getByRole('img', { name: /Response time/ })).toBeVisible();
  await capture(page, 'service-monitoring');
  await page.getByRole('link', { name: 'Scaling', exact: true }).click();
  const mode = page.getByLabel('Mode', { exact: false }).filter({ visible: true });
  await expect(mode).toHaveValue('manual');
  await capture(page, 'manual-scaling');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('combobox', { name: 'Resource sections' })).toHaveValue('/apps/3/scaling/');
  await page.setViewportSize({ width: 1440, height: 900 });
  await mode.selectOption('automatic');
  await page.getByRole('textbox', { name: /Minimum replicas/ }).fill('2');
  await capture(page, 'automatic-scaling');
  const save = page.getByRole('button', { name: 'Save scaling policy' });
  await save.click();
  await expect(page.getByText(/Automatic scaling enabled/).first()).toBeVisible();
  await page.reload();
  await expect(mode).toHaveValue('automatic');
  await expect(page.getByRole('textbox', { name: /Minimum replicas/ })).toHaveValue('2');
  await mode.selectOption('manual');
  await page.getByRole('textbox', { name: /Replicas/ }).fill('3');
  await save.click();
  await expect(page.getByText('Manual replica count set to 3.').first()).toBeVisible();
});

test('create, pause, edit and run a service job without a deployment', async ({ page }) => {
  test.setTimeout(90000);
  await signIn(page);
  await page.goto('/apps/3/');
  await page.getByRole('link', { name: 'Jobs', exact: true }).click();
  const add = page.getByRole('button', { name: 'New job' });
  await expect(add).toBeVisible();
  await capture(page, 'jobs-empty');
  await page.getByRole('button', { name: 'View output' }).first().click();
  await expect(page.getByText(/report-ready/).first()).toBeVisible();
  await capture(page, 'jobs-output');
  await page.getByRole('button', { name: 'Hide output' }).click();
  await add.click();
  const save = page.getByRole('button', { name: 'Save job' });
  await save.click();
  await expect(page.getByText('Enter a command.')).toBeVisible();
  await capture(page, 'jobs-errors');
  await page.getByLabel('Job name').fill('send-invoices');
  await page.getByLabel('Schedule (UTC)').fill('0 9 * * 1-5');
  await page.getByLabel('Command', { exact: false }).filter({ visible: true }).last().fill('python manage.py send_invoices');
  await capture(page, 'jobs-form');
  await save.click();
  const pause = page.getByRole('button', { name: 'Pause' });
  await pause.click();
  await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible();
  await capture(page, 'jobs-paused');
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(pause).toBeVisible();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByLabel('Timeout (seconds)').fill('120');
  await save.click();
  await expect(page.getByText(/120s timeout/)).toBeVisible();
  const remove = page.getByRole('button', { name: 'Delete', exact: true });
  await capture(page, 'jobs-delete', async () => {
    await remove.click();
    await expect(page.getByRole('dialog')).toBeVisible();
  });
  await remove.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Run now' }).click();
  const cancel = page.getByRole('button', { name: 'Cancel run' });
  await expect(cancel).toBeVisible();
  await capture(page, 'jobs-active');
  await cancel.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel run' }).click();
  await expect(page.getByText('Cancellation requested.')).toBeVisible();
  await expect(page.getByText('Cancelling', { exact: true })).toBeVisible();
});

test('operations owner grants a shared value and reviews a multi-service plan', async ({ page }) => {
  await signIn(page);
  await page.goto('/operations/');
  await expect(page.getByRole('heading', { name: 'Share a value' })).toBeVisible();
  await capture(page, 'operations-settings');
  await page.locator('input[name=name]').first().fill('QA_SHARED');
  await page.getByLabel('Scope').selectOption('global');
  await page.locator('input[name=value]').fill('test-secret-qa');
  await page.getByRole('button', { name: 'Save value' }).click();
  await expect(page.getByText('QA_SHARED', { exact: true })).toBeVisible();
  await page.locator('select[name=service]').first().selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Connect service' }).click();
  await expect(page.getByRole('button', { name: 'Disconnect' })).toBeVisible();
  await capture(page, 'operations-shared');
  await page.getByRole('button', { name: 'Volumes', exact: true }).click();
  await expect(page.getByLabel('Volume name')).toBeVisible();
  await capture(page, 'operations-volumes');
  await page.getByRole('button', { name: 'Stack plans' }).click();
  await page.locator('select[name=scope]').first().selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Generate plan' }).click();
  await expect(page.getByRole('button', { name: 'Apply plan' })).toBeVisible();
  await capture(page, 'operations-stack');
  await page.getByRole('button', { name: 'Apply plan' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await capture(page, 'operations-confirm', async () => {
    await page.getByRole('button', { name: 'Apply plan' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
  });
  await page.getByRole('button', { name: 'Staged deployments' }).click();
  await expect(page.getByRole('button', { name: 'Stage revision' })).toBeVisible();
  await capture(page, 'operations-rollout');
});
