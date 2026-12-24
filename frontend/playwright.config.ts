import { defineConfig, devices } from '@playwright/test'

const url = `http://localhost:${process.env.E2E_PORT ?? 18090}`

/** Smoke tests, browser and plain API, against the real app: see e2e/server.sh, which starts it on a throwaway database. */
export default defineConfig({
  testDir: 'e2e',
  forbidOnly: true,
  timeout: 20_000,
  expect: { timeout: 7_000 },
  reporter: 'list',
  use: {
    baseURL: url,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'api', testMatch: 'api.e2e.ts' },
    { name: 'desktop', testMatch: 'browser.e2e.ts', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', testMatch: 'browser.e2e.ts', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: './e2e/server.sh',
    url: `${url}/api/auth/session`,
    timeout: 180_000,
    reuseExistingServer: false,
    // Its default, SIGKILL, would leave the database container behind.
    gracefulShutdown: { signal: 'SIGTERM', timeout: 15_000 },
  },
})
