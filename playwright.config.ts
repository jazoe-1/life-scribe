import { defineConfig, devices } from '@playwright/test';

const previewPort = Number(process.env.PREVIEW_PORT ?? 8082);
const reuseExistingServer = process.env.REUSE_E2E_SERVERS === '1';

export default defineConfig({
  testDir: './tests/e2e',
  // Windows shares trace/video handles across Chromium workers more eagerly
  // than the other runners. Serializing the browser contexts there avoids
  // artifact cleanup races while keeping parallel CI on Linux/macOS.
  fullyParallel: process.platform !== 'win32',
  workers: process.platform === 'win32' ? 1 : undefined,
  timeout: 45000,
  expect: { timeout: 12000 },
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: {
    baseURL: `http://127.0.0.1:${previewPort}`,
    trace: 'retain-on-failure',
    permissions: ['microphone', 'camera'],
    launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } } },
    { name: 'mobile-web', use: { ...devices['Pixel 7'], defaultBrowserType: 'chromium' } },
  ],
  webServer: [
    {
      command: 'pnpm test:serve',
      url: `http://127.0.0.1:${previewPort}`,
      reuseExistingServer,
      timeout: 120000,
    },
    {
      command: 'pnpm test:api',
      url: 'http://127.0.0.1:4010/health',
      reuseExistingServer,
      timeout: 30000,
    },
  ],
});
