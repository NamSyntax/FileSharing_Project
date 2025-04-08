import { defineConfig } from '@playwright/test'

const local = 'http://127.0.0.1:5317'
const external = process.env.TEST_BASE_URL

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 12_000 },
  workers: 1,
  use: {
    browserName: process.env.TEST_BROWSER === 'firefox' ? 'firefox' : 'chromium',
    baseURL: external || local,
    acceptDownloads: true,
  },
  webServer: external
    ? undefined
    : {
        command: 'cargo run --locked --quiet',
        cwd: '..',
        env: {
          BIND: '127.0.0.1:5317',
          WEB_ROOT: 'web/dist',
          PUBLIC_ORIGIN: local,
          TURN_SECRET: '',
          TURN_URLS: '',
          STUN_URLS: '',
        },
        url: local + '/healthz',
        timeout: 120_000,
      },
})
