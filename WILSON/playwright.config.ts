// =============================================================================
// playwright.config.ts
//
// Browser-driven end-to-end tests for WILSON's auth + permissions flows.
// Points at the running Vite dev server (port 5203 per vite.config.js).
//
// Local prerequisites (once):
//   npm install -D @playwright/test
//   npx playwright install chromium
//
// Running:
//   npx playwright test   # webServer below auto-starts `npm run dev` at :5203
//                         # (reuses an already-running dev server locally)
//
// CI (Session 4): the e2e-auth job in .github/workflows/rls.yml runs this
// against wilson-dev with VITE_* env from the DEV_* repo secrets and
// PLAYWRIGHT_SKIP_EMAIL=1 (no mailpit in that job).
// =============================================================================

import { defineConfig, devices } from '@playwright/test'

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:5203'
// Session 12: the WEB build lane — dist-web served under the locked /wilson
// path shape by scripts/serve-web.mjs (mirrors the deployed test host).
const WEB_URL = process.env.PLAYWRIGHT_WEB_URL ?? 'http://localhost:4174'

export default defineConfig({
  testDir: './tests/e2e',
  // WILSON's auth shell + page transitions are deliberately slow (~6s logo
  // intro, ~4s reveal, 2.1s page swaps) — 30s total was too tight in practice.
  timeout: 60_000,
  expect: { timeout: 5_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 2 : undefined,
  // B2 part 2 (Track B): in CI, ALSO the `github` reporter. It emits one
  // `::error` workflow command per failed test (title, file, line, the
  // assertion), and those land as check-run annotations — the one part of a
  // failed run the public API serves without a GitHub sign-in. The job log
  // itself needs admin rights through the API and a sign-in on the web, so a
  // spawned session (no `gh auth`) could see that the job was red and
  // nothing else. Locally: the list reporter, as before.
  reporter: process.env.CI ? [['list'], ['github']] : [['list']],

  use: {
    baseURL: BASE_URL,
    // Without this, a click on a locator that never matches blocks until the
    // TEST timeout — cap individual actions so fallbacks actually run.
    actionTimeout: 10_000,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      testIgnore: [/web-path\.spec\.ts/, /boards\.spec\.ts/],
    },
    // MO4 (M.O.T.H. Session 4): the board spec, after the sign-in specs and never beside them. It holds two
    // signed-in windows on M.O.T.H. for two minutes; run beside the others (its second run in CI) three of them
    // timed out waiting for the sign-in screen and passed on their retry. It also signs in twice, and waiting keeps
    // that out of the minute the others spend on resolve-login's limiter.
    {
      name: 'chromium-boards',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /boards\.spec\.ts/,
      dependencies: ['chromium', 'chromium-web'],
    },
    // Session 12: web-path lane — deep links, URL ↔ page sync and the
    // signed-out degradations against the real dist-web build under /wilson.
    {
      name: 'chromium-web',
      use: { ...devices['Desktop Chrome'], baseURL: WEB_URL },
      testMatch: /(web-path|pdf-text)\.spec\.ts/, // F14: pdf-text.spec.ts has a web-build case too (it skips by project inside)
    },
  ],

  // Auto-start the Vite dev server. Vite inherits VITE_SUPABASE_URL /
  // VITE_SUPABASE_ANON_KEY from the process env (CI) or .env.development
  // (local). reuseExistingServer keeps the two-terminal workflow viable.
  // The second entry builds + serves the WEB target for the chromium-web
  // project (the build inherits the same VITE_* env).
  webServer: [
    {
      command: 'npm run dev',
      url: BASE_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: 'npm run build:web && npm run preview:web',
      url: `${WEB_URL}/wilson/`,
      reuseExistingServer: !process.env.CI,
      timeout: 240_000,
    },
  ],
})
