import { defineConfig, devices } from '@playwright/test';

// CI must never run synthetic login or accounting scenarios against the live
// API. Keep the fixture hostname non-resolving and its key non-production.
if (process.env.CI && (
  process.env.VITE_SUPABASE_URL !== 'https://premier-browser-fixture.invalid' ||
  process.env.VITE_SUPABASE_ANON_KEY !== 'browser_fixture_only'
)) {
  throw new Error('Playwright CI requires isolated browser fixture credentials.');
}

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    // Network-mocked tests must not be intercepted by a service worker.
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    launchOptions: {
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
      ],
    },
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit-mobile-scroll', use: { ...devices['iPhone 13'], launchOptions: { args: [] } }, grep: /mobile WebKit scroll layout/ },
  ],
  webServer: {
    command: 'npm run preview -- --host 0.0.0.0 --port 4173',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
