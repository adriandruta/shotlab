import { defineConfig } from '@playwright/test';

const PORT = 4799;

/** The real app in a real browser, but with an exchange that works offline. */
export default defineConfig({
  testDir: 'tests/e2e',
  // All tests share one server, and some of them clear its data.
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 7000 },
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    channel: 'chrome',
    viewport: { width: 1440, height: 900 },
    permissions: ['clipboard-read', 'clipboard-write'],
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node --import ./tests/fake/install.ts tests/fake/serve.ts',
    url: `http://127.0.0.1:${PORT}/api/health`,
    env: { SHOTLAB_PORT: String(PORT) },
    stdout: 'ignore',
  },
});
