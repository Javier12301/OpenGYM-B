// Browser tests for the critical flows, against the Vite dev server in `--mode e2e` (mobile UI,
// no backend) with synthetic data only. Android-specific behaviour (WebView, keyboard, native
// timer) is checked on the emulator instead; see docs/OPENGYM_B_IMPLEMENTATION.md.
import { defineConfig, devices } from '@playwright/test'

const PORT = 5179
const phone = (name, width, height) => ({
  name,
  use: { ...devices['Pixel 7'], viewport: { width, height }, deviceScaleFactor: 2 },
})

export default defineConfig({
  testDir: './e2e',
  snapshotPathTemplate: '{testDir}/__screenshots__/{projectName}/{arg}{ext}',
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    locale: 'es-ES',
    timezoneId: 'Europe/Madrid',
    trace: 'retain-on-failure',
  },
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.01, animations: 'disabled', caret: 'hide' } },
  projects: [phone('phone-360', 360, 780), phone('phone-412', 412, 915)],
  webServer: {
    command: `npx vite --mode e2e --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
})
