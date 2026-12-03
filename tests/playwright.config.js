// Автотесты сайта и админки. Запуск из папки tests:
//   npm i && npx playwright install chromium
//   npm test            — все тесты
//   npm run test:ui     — с наглядным интерфейсом
// Тесты сами поднимают локальную копию сайта (wrangler dev) с отдельной тестовой базой.
const { defineConfig, devices } = require('@playwright/test');
const PORT = 8799;
module.exports = defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: `http://localhost:${PORT}`, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 900 } } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: `npx wrangler dev -c wrangler.test.jsonc --port ${PORT} --persist-to .wrangler/test-state --log-level warn`,
    url: `http://localhost:${PORT}/api/order`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
