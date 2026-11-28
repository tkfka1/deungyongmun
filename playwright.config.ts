import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.E2E_PORT ?? 4799);

export default defineConfig({
  testDir: 'e2e',
  // 테스트마다 서버 데이터를 초기화하므로 한 번에 하나씩 돌린다.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    locale: 'ko-KR',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } }, testIgnore: /mobile\.spec/ },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testMatch: /mobile\.spec/ },
  ],
  webServer: {
    // 화면은 미리 빌드해 둔다: npm run build
    command: 'npx tsx e2e/server.ts',
    url: `http://127.0.0.1:${port}/api/info`,
    env: { E2E_PORT: String(port) },
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
