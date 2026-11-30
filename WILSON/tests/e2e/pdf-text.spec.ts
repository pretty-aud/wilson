// =============================================================================
// tests/e2e/pdf-text.spec.ts — F14 (2026-11-30): the browser's PDF text reader
// in a real browser, on both lanes.
//
// Vitest cannot run this: under Node the package's Node build stands in, and
// its browser build and its worker never load (src/lib/pdfTextBrowser.test.js
// says what that file can and cannot prove).
//
// 🚨 No sign-in, nothing written, no database. The page opened is a text file
// of the site (a font's licence), NOT the app: the app's shell starts the
// sign-in client (measured in the dev fixtures: 578 requests). Every request
// the page makes is asserted to stay on the site's own origin.
//
// The dev lane (project `chromium`, the Vite dev server) imports the reader
// itself, src/lib/pdfTextBrowser.js, by its served path, so the package's
// browser build is what loads and its worker is a file of the site. It pins:
// a two-page PDF built here answers both pages' words in page order, a blank
// line between, no marker line, numPages 2 (letter for letter what the
// desktop's route answers, electron/pdfText.cjs); a file that is not a PDF
// and a locked one are refused in the desktop's two sentences; each read's
// worker is fetched from the same origin, never a blob; and with the worker's
// file unreachable the person is told so in words (the only place that case
// can really happen: the package's own message is its one sign).
//
// The web lane (project `chromium-web`, the built site under /wilson/) is the
// proof of what ships. The built app's reader is inside its entry script and
// cannot be called from outside, so the test reads the entry as the site
// serves it and takes from its text the two names the app itself uses: the
// lazy chunk and the worker. It pins: nothing of the package is in the entry
// (two strings only the package holds; the lazy chunk holds both, which is
// the control); the worker is named under /wilson/assets/ and answers 200
// with a JavaScript type; and that chunk with that worker reads the same PDF
// to the same words in the page, and refuses the same two files.
//
// Seconds, not minutes (measured here: about 0.6 s the dev lane, 0.3 s the
// web lane, 4 s the first read ever on a cold dev server). Nothing waits on a
// guess: each step awaits the read itself.
//
// 🚨 To run this file alone, name both lanes:
//   npx playwright test tests/e2e/pdf-text.spec.ts --project=chromium --project=chromium-web
// Without the two flags Playwright keeps the project `chromium-boards`, which
// depends on both lanes, and so LOADS every spec of both (it still runs only
// this file's cases). The sign-in specs throw as they load on a computer
// that has no password for the hosted practice project, and the run stops
// there with nothing run (review rounds 1 and 2: measured on a copy of the
// three projects under Playwright 1.59.1, and read in its loader; the
// dependency is MO4's design).
//
// One thing the dev lane's page is not: free of Vite. The dev server hands the
// package and the worker over with its own client in front, so the page and
// each worker hold a socket to the server, and a reload sent down it (a
// dependency bundled again while a case is in its read) would end that case's
// evaluate. Not seen in 183 runs here, and nothing edits files on CI; under
// CI's retries it would show as a flaky case, not a red one.
// =============================================================================

import { test, expect, type Page } from '@playwright/test'
import { pdfOf, TWO_PAGES, TWO_PAGES_TEXT } from '../../src/lib/testPdf.js'

const NOT_A_PDF = 'This file is not a PDF, or it is damaged.'
const LOCKED = 'This PDF is locked with a password. Save a copy without the password and try again.'
const READER_NOT_LOADED = 'The PDF reader could not be loaded. Check your connection, reload the page and try again.'

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const FILES = () => ({
  twoPages: base64(pdfOf(TWO_PAGES)),
  notAPdf: base64(new TextEncoder().encode('Role, Day rate\nProducer, 1250\n')),
  locked: base64(pdfOf([['Secret 1250']], { password: true })),
})

/** Everything the page asks for that is not on the site's own origin, and every worker it starts. */
function watch(page: Page, origin: string) {
  const elsewhere: string[] = []
  const workers: string[] = []
  page.on('request', (request) => {
    if (!request.url().startsWith(`${origin}/`)) elsewhere.push(request.url())
  })
  page.on('worker', (worker) => workers.push(worker.url()))
  return { elsewhere, workers }
}

/** The page that was opened is the licence's text file, not the app's shell (a missing path is answered with the shell, 200). */
function expectTheQuietPage(opened: Awaited<ReturnType<Page['goto']>>) {
  expect(opened?.status()).toBe(200)
  expect(opened?.headers()['content-type']).toMatch(/^text\/plain/)
}

/** Three reads made three workers, each a file of this site: never another origin, never a blob made to reach one. */
async function expectWorkersOfTheSite(workers: string[], origin: string) {
  await expect.poll(() => workers.length).toBe(3)
  for (const url of workers) {
    expect(url.startsWith(`${origin}/`), url).toBe(true)
    expect(url).toMatch(/\/pdf\.worker[^/]*\.mjs$/)
  }
}

// ── The dev lane: the reader itself, by its served path ──────────────────────

/** Reads each named file through the reader, in the page; a refusal comes back as its words. */
async function readThroughTheReader(page: Page, files: Record<string, string>) {
  return page.evaluate(async (files) => {
    const reader = await import(/* @vite-ignore */ '/src/lib/pdfTextBrowser.js')
    const out: Record<string, unknown> = {}
    for (const [name, b64] of Object.entries(files)) {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      try {
        out[name] = await reader.readPdfText(bytes)
      } catch (err) {
        out[name] = { refused: (err as Error).message, reason: (err as { reason?: string }).reason }
      }
    }
    return out
  }, files)
}

test('dev server: the reader reads a PDF\'s words, its worker a file of the site', async ({ page, baseURL }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'the dev server\'s lane')
  const origin = new URL(baseURL!).origin
  const seen = watch(page, origin)

  expectTheQuietPage(await page.goto('/fonts/LICENSE-Geist.txt'))
  const out = await readThroughTheReader(page, FILES())

  expect(out.twoPages).toEqual({ text: TWO_PAGES_TEXT, numPages: 2 })
  expect((out.twoPages as { text: string }).text).not.toMatch(/^-- \d+ of \d+ --$/m)
  expect(out.notAPdf).toEqual({ refused: NOT_A_PDF, reason: 'not_a_pdf' })
  expect(out.locked).toEqual({ refused: LOCKED, reason: 'locked' })
  await expectWorkersOfTheSite(seen.workers, origin)
  expect(seen.elsewhere).toEqual([])
})

test('dev server: says so in words when the worker\'s file cannot be fetched', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'the dev server\'s lane')
  // Only the worker's file is kept back, and it is asked for. The package's own chunk kept back instead gives the
  // same sentence, so without the count this case would not show that the worker is what failed.
  let askedForTheWorker = 0
  await page.route(/pdf\.worker/, (route) => { askedForTheWorker += 1; return route.abort() })
  expectTheQuietPage(await page.goto('/fonts/LICENSE-Geist.txt'))
  const out = await readThroughTheReader(page, { twoPages: FILES().twoPages })
  expect(out.twoPages).toEqual({ refused: READER_NOT_LOADED, reason: 'reader' })
  expect(askedForTheWorker).toBeGreaterThan(0)
})

// ── The web lane: what ships, as the built site serves it ────────────────────

// Two strings only the package holds: its own default page marker, and pdf.js's name for its worker settings.
const ONLY_IN_THE_PACKAGE = ['page_number of total_number', 'GlobalWorkerOptions']

test('web build: nothing of the package in the entry; its lazy chunk and worker read a PDF under /wilson/', async ({ page, request, baseURL }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-web', 'the built site\'s lane')
  const origin = new URL(baseURL!).origin
  const seen = watch(page, origin)

  // The entry script the site's own page names, and in its text the two names the app uses.
  const shell = await (await request.get('/wilson/')).text()
  const entryPath = shell.match(/<script[^>]+type="module"[^>]+src="(\/wilson\/assets\/[^"]+\.js)"/)?.[1]
  expect(entryPath, 'the page names its entry script').toBeTruthy()
  const entry = await (await request.get(entryPath!)).text()
  const chunkName = entry.match(/pdf-parse\.es-[\w-]+\.js/)?.[0]
  const workerPath = entry.match(/\/wilson\/assets\/pdf\.worker-[\w-]+\.mjs/)?.[0]
  // If the rate card and intake are ever moved out of the entry script, the reader goes with them and this lane must
  // read the chunk that then holds it: a miss here is not by itself the package in the entry.
  expect(chunkName, 'the entry loads the package as a chunk of its own').toBeTruthy()
  expect(workerPath, 'the entry names the worker under /wilson/assets/').toBeTruthy()
  const chunkPath = `/wilson/assets/${chunkName}`

  // Nothing of the package at startup: the entry holds neither string, the lazy chunk both (the control).
  const chunk = await (await request.get(chunkPath)).text()
  for (const only of ONLY_IN_THE_PACKAGE) {
    expect(entry.includes(only), `the entry holds "${only}"`).toBe(false)
    expect(chunk.includes(only), `the lazy chunk holds "${only}"`).toBe(true)
  }

  // The worker is a file of the site, served as JavaScript: a module worker is refused on any other type.
  const worker = await request.get(workerPath!)
  expect(worker.status()).toBe(200)
  expect(worker.headers()['content-type']).toMatch(/javascript/)

  // That chunk with that worker, in the page, as the app's reader uses them.
  expectTheQuietPage(await page.goto('/wilson/fonts/LICENSE-Geist.txt'))
  const out = await page.evaluate(async ({ files, chunkPath, workerPath }) => {
    const { PDFParse } = await import(/* @vite-ignore */ chunkPath)
    PDFParse.setWorker(new URL(workerPath, location.href).href)
    const result: Record<string, unknown> = {}
    for (const [name, b64] of Object.entries(files)) {
      const parser = new PDFParse({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), isEvalSupported: false })
      try {
        const read = await parser.getText()
        result[name] = { text: read.pages.map((p: { text: string }) => p.text).join('\n\n'), numPages: read.total }
      } catch (err) {
        result[name] = { refused: (err as Error).name }
      } finally {
        await parser.destroy()
      }
    }
    return result
  }, { files: FILES(), chunkPath, workerPath: workerPath! })

  expect(out.twoPages).toEqual({ text: TWO_PAGES_TEXT, numPages: 2 })
  expect(out.notAPdf).toEqual({ refused: 'InvalidPDFException' })
  expect(out.locked).toEqual({ refused: 'PasswordException' })
  await expectWorkersOfTheSite(seen.workers, origin)
  expect(seen.elsewhere).toEqual([])
})
