import { expect, test } from '@playwright/test';

test('selecting a Git connection automatically shows its repositories', async ({ page }) => {
  await page.goto('/login/');
  await page.locator('[name=username]').fill('browser-operator');
  await page.locator('[name=password]').fill('local-browser-test-password');
  await page.locator('button[type=submit]').click();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  await page.route('**/git/repositories/?*', async (route) => {
    const url = new URL(route.request().url());
    const github = url.pathname.includes('/connections/2/');
    const name = github ? (url.searchParams.get('cursor') ? 'second-repo' : 'private-repo') : 'gitlab-repo';
    await route.fulfill({ json: {
      items: [{ name, url: `https://${github ? 'github.com' : 'gitlab.com'}/example/${name}.git`, default_branch: 'main' }],
      next: github && name === 'private-repo' ? 'page-two' : '',
    } });
  });

  await page.goto('/apps/environments/1/new/git/');
  const connection = page.getByLabel('Source connection');
  const repos = page.getByLabel('Choose repository');
  await connection.selectOption('2');
  await expect(repos.getByRole('option', { name: 'private-repo' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Load more repositories' }).click();
  await expect(repos.getByRole('option', { name: 'second-repo' })).toHaveCount(1);
  await repos.selectOption({ label: 'second-repo' });
  await expect(page.getByRole('textbox', { name: 'Repository', exact: true })).toHaveValue('https://github.com/example/second-repo.git');
  await connection.selectOption('3');
  await expect(repos.getByRole('option', { name: 'gitlab-repo' })).toHaveCount(1);
  await expect(repos.getByRole('option', { name: 'private-repo' })).toHaveCount(0);
});

test('Django session powers React navigation and CSRF-protected writes', async ({ page }) => {
  await page.goto('/login/');
  await page.locator('[name=username]').fill('browser-operator');
  await page.locator('[name=password]').fill('local-browser-test-password');
  await page.locator('button[type=submit]').click();

  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await page.getByRole('link', { name: 'Example project' }).click();
  await page.getByRole('link', { name: 'Staging' }).click();
  await page.getByRole('link', { name: 'Add a resource' }).click();
  await expect(page.getByRole('link', { name: 'PostgreSQL' })).toBeVisible();

  await page.goto('/apps/1/');
  await expect(page.getByRole('heading', { name: 'demo-service' })).toBeVisible();
  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Switch to dark theme' })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Toggle navigation' }).click();
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Projects', exact: true }).click();
  await page.getByRole('link', { name: 'New project' }).click();
  await page.getByRole('textbox', { name: 'Name' }).fill('Browser smoke');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { name: 'Browser smoke', exact: true })).toBeVisible();
});

test('staff can open the migrated management screens', async ({ page }) => {
  await page.goto('/login/');
  await page.locator('[name=username]').fill('browser-operator');
  await page.locator('[name=password]').fill('local-browser-test-password');
  await page.locator('button[type=submit]').click();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();

  const routes = [
    ['/apps/1/terminal/', 'Terminal'],
    ['/apps/1/files/', 'Container files'],
    ['/apps/2/backups/', 'Database backups'],
    ['/apps/git-integrations/', 'Git integrations'],
    ['/apps/connections/', 'Container registries'],
    ['/servers/add/', 'Add server'],
  ] as const;
  for (const [path, title] of routes) {
    const response = page.waitForResponse((item) => item.url().includes('/api/ui/v1/'));
    await page.goto(path);
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    expect((await response).ok()).toBe(true);
  }
  await page.goto('/apps/2/backups/');
  await page.getByLabel('Backup schedule').selectOption('24');
  await page.getByRole('button', { name: 'Save schedule' }).click();
  await expect(page.getByText('Backup schedule saved.', { exact: true })).toBeVisible();
});

test('service creation, configuration, routing and administration use React panels', async ({ page }) => {
  await page.goto('/login/');
  await page.locator('[name=username]').fill('browser-operator');
  await page.locator('[name=password]').fill('local-browser-test-password');
  await page.locator('button[type=submit]').click();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();

  await page.goto('/apps/environments/1/new/registry/');
  await page.getByLabel('Service name').fill('react-created');
  await page.getByLabel('Source connection').selectOption({ label: 'Docker Hub (docker.io)' });
  await page.getByLabel('Image reference').fill('nginx:alpine');
  await expect(page.getByRole('heading', { name: 'Health checks', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Volumes', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Environment variables', exact: true })).toBeVisible();
  await page.getByLabel('Health check command').fill('true');
  await page.getByLabel('Environment variables').fill('APP_MODE=staging');
  await page.getByRole('button', { name: 'Add mount', exact: true }).click();
  await page.getByLabel('Volume name', { exact: true }).fill('data');
  await page.getByRole('textbox', { name: /Container path/ }).fill('/data');
  await page.getByRole('button', { name: 'Save service' }).click();
  await expect(page.getByRole('heading', { name: 'Environment variables', exact: true })).toBeVisible();
  await expect(page.getByLabel('Environment variables')).toHaveValue('APP_MODE=staging');
  await page.getByRole('link', { name: 'Health checks', exact: true }).click();
  await expect(page.getByLabel('Health check command')).toHaveValue('true');
  await page.getByRole('link', { name: 'Volumes', exact: true }).click();
  await expect(page.getByLabel('Volume name')).toHaveValue('data');
  await page.getByLabel('Mount type').selectOption('tmpfs');
  await page.getByLabel('Size (MiB)').fill('64');
  await page.getByRole('button', { name: 'Save volumes' }).click();
  await page.reload();
  await expect(page.getByLabel('Mount type')).toHaveValue('tmpfs');
  await expect(page.getByLabel('Size (MiB)')).toHaveValue('64');
  await page.getByRole('button', { name: 'Remove mount' }).click();
  await page.getByRole('button', { name: 'Save volumes' }).click();
  await page.reload();
  await expect(page.getByText('No mounts configured.', { exact: false })).toBeVisible();

  await page.goto('/apps/1/edit/');
  await expect(page.getByLabel('Image reference')).toHaveValue('nginx:alpine');
  await page.getByLabel('Image reference').fill('nginx:stable');
  await page.getByRole('button', { name: 'Save service' }).click();
  await expect(page.getByRole('heading', { name: 'demo-service', exact: true })).toBeVisible();

  await page.goto('/apps/1/domains/');
  await page.getByLabel('Hostname').fill('preview.example.org');
  await page.getByRole('button', { name: 'Save domain' }).click();
  await expect(page.getByRole('link', { name: 'preview.example.org', exact: true })).toBeVisible();

  for (const [path, heading] of [
    ['/team/', 'Team'], ['/audit/', 'Audit log'], ['/keys/', 'SSH keys'],
    ['/keys/add/', 'Add SSH key'], ['/upgrade/', 'Control plane'], ['/apps/notifications/', 'Notifications'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
  }
});
