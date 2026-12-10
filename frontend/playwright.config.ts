import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  use: { baseURL: 'http://127.0.0.1:8768', channel: process.env.WAGGLE_BROWSER_CHANNEL },
  webServer: {
    command: (process.env.WAGGLE_BROWSER_PYTHON || 'python') + ' e2e/server.py',
    url: 'http://127.0.0.1:8768/readyz',
    reuseExistingServer: false,
  },
});
