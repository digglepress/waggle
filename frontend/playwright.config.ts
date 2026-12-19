import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  use: { baseURL: 'http://127.0.0.1:8768', channel: process.env.BUMBLECD_BROWSER_CHANNEL },
  webServer: [8768, 8769].map(port => ({
    command: (process.env.BUMBLECD_BROWSER_PYTHON || 'python') + ' e2e/server.py' + (port === 8769 ? ' --setup' : ''),
    url: 'http://127.0.0.1:' + port + '/readyz',
    reuseExistingServer: false,
    timeout: 180000,
  })),
});
