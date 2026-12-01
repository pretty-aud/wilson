// =============================================================================
// tests/e2e/pdf-text.spec.ts — F14 (2026-11-30): the browser's PDF text reader
// in a real browser, on both lanes; its limits since 2026-12-01 (F14-02).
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
// worker is fetched from the same origin, never a blob, and NONE is left when
// the reads are over, the two refused ones included (F14-02: pdf.js left a
// refused read's worker until the page was reloaded); with the worker's file
// unreachable the person is told so in words, and the very next read works
// with no reload once the file can be had (F14-06: the failure used to be
// kept); and the limits, each said in words with its worker ended: a file
// over the size limit refused before anything of the package is fetched, the
// package itself held back on its way, a worker that never arrives, one that
// arrives and never answers, and one that falls over in the middle of a read
// (whose error, said in words, must not also reach the page as an uncaught
// one). The three workers that misbehave are stand-ins served in the worker
// file's place; the reader is the real one. And with the real worker: a read
// stopped in the middle of a very long page leaves nothing of it on the page,
// which the browser's collector is asked to show (a worker the page still
// held would hold the document and the text read so far with it; before the
// reader ended pdf.js's waiting stream it held them for good); and the same
// for a read ended by its worker's own error while the page keeps the error
// it was given (review of 2026-12-01: an error made inside the worker's error
// listener held the Worker).
//
// The web lane (project `chromium-web`, the built site under /wilson/) is the
// proof of what ships. The built app's reader is inside its entry script and
// cannot be called from outside, so the test reads the entry as the site
// serves it and takes from its text the two names the app itself uses: the
// lazy chunk and the worker. It pins: nothing of the package is in the entry
// (two strings only the package holds; the lazy chunk holds both, which is
// the control), while the reader's own two limit sentences are; the worker is
// named under /wilson/assets/ and answers 200 with a JavaScript type; and
// that chunk with that worker, used as the app's reader uses them (a Worker
// made in the page and handed to pdf.js as a port, through the class the
// chunk's load leaves on the page), reads the same PDF to the same words,
// refuses the same two files and leaves no worker.
//
// Seconds, not minutes (measured here: about 0.6 s the first dev case, 0.3 s
// the web lane, 4 s the first read ever on a cold dev server; the limits'
// case waits out three clocks of 0.3 s that it sets itself and the last dev
// case one of 0.7 s, about 3 s each in all). Nothing waits on a guess: each
// step awaits the read itself, and a clock a case shortens is one whose
// answer can never come before it (a package or a worker held back, a worker
// that never answers, a page that takes five times the clock at the least).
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
import zlib from 'node:zlib'
import { pdfOf, pdfWithPackedPage, MANY_TEXT_ITEMS, TWO_PAGES, TWO_PAGES_TEXT } from '../../src/lib/testPdf.js'

const NOT_A_PDF = 'This file is not a PDF, or it is damaged.'
const LOCKED = 'This PDF is locked with a password. Save a copy without the password and try again.'
const READER_NOT_LOADED = 'The PDF reader could not be loaded. Check your connection, reload the page and try again.'
const UNREADABLE = 'This PDF could not be read.'
const TOO_LARGE = 'This PDF is too large to read: the limit is 100 MB.'
const TOO_LONG = 'This PDF took more than 30 seconds to read, so it was stopped. It may be damaged, or very long.'

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const FILES = () => ({
  twoPages: base64(pdfOf(TWO_PAGES)),
  notAPdf: base64(new TextEncoder().encode('Role, Day rate\nProducer, 1250\n')),
  locked: base64(pdfOf([['Secret 1250']], { password: true })),
})

/** Everything the page asks for (and what of it is not on the site's own origin), and every worker it starts. */
function watch(page: Page, origin: string) {
  const asked: string[] = []
  const elsewhere: string[] = []
  const workers: string[] = []
  page.on('request', (request) => {
    asked.push(request.url())
    if (!request.url().startsWith(`${origin}/`)) elsewhere.push(request.url())
  })
  page.on('worker', (worker) => workers.push(worker.url()))
  return { asked, elsewhere, workers }
}

/** The page that was opened is the licence's text file, not the app's shell (a missing path is answered with the shell, 200). */
function expectTheQuietPage(opened: Awaited<ReturnType<Page['goto']>>) {
  expect(opened?.status()).toBe(200)
  expect(opened?.headers()['content-type']).toMatch(/^text\/plain/)
}

/** That many reads made that many workers, each a file of this site: never another origin, never a blob made to reach one. */
async function expectWorkersOfTheSite(workers: string[], origin: string, count = 3) {
  await expect.poll(() => workers.length).toBe(count)
  for (const url of workers) {
    expect(url.startsWith(`${origin}/`), url).toBe(true)
    expect(url).toMatch(/\/pdf\.worker[^/]*\.mjs$/)
  }
}

/** No worker is left on the page: each read's worker was ended, whatever the read came to. */
const expectNoWorkerLeft = (page: Page) => expect.poll(() => page.workers().length).toBe(0)

// ── The dev lane: the reader itself, by its served path ──────────────────────

/**
 * Reads each named file through the reader, in the page; a refusal comes back as its words. `limits` is the reader's
 * own second argument. With `keep`, each error the reader threw is also kept by the page, unread (`keptErrors`).
 */
async function readThroughTheReader(page: Page, files: Record<string, string>, limits?: { maxBytes?: number, loadMs?: number, readMs?: number }, { keep = false } = {}) {
  return page.evaluate(async ({ files, limits, keep }) => {
    const reader = await import(/* @vite-ignore */ '/src/lib/pdfTextBrowser.js')
    const out: Record<string, unknown> = {}
    for (const [name, b64] of Object.entries(files)) {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      try {
        out[name] = await reader.readPdfText(bytes, limits)
      } catch (err) {
        if (keep) ((globalThis as unknown as { keptErrors?: unknown[] }).keptErrors ??= []).push(err)
        out[name] = { refused: (err as Error).message, reason: (err as { reason?: string }).reason }
      }
    }
    return out
  }, { files, limits, keep })
}

test('dev server: the reader reads a PDF\'s words, its worker a file of the site, and no worker is left', async ({ page, baseURL }, testInfo) => {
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
  // The two refused reads' workers too: left to itself pdf.js kept them until the page was reloaded.
  await expectNoWorkerLeft(page)
  expect(seen.elsewhere).toEqual([])
})

test('dev server: says so in words when the worker\'s file cannot be fetched, and reads again with no reload once it can', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'the dev server\'s lane')
  // Only the worker's file is kept back, and it is asked for. The package's own chunk kept back instead gives the
  // same sentence, so without the count this case would not show that the worker is what failed.
  let askedForTheWorker = 0
  await page.route(/pdf\.worker/, (route) => { askedForTheWorker += 1; return route.abort() })
  expectTheQuietPage(await page.goto('/fonts/LICENSE-Geist.txt'))
  const twoPages = { twoPages: FILES().twoPages }
  expect((await readThroughTheReader(page, twoPages)).twoPages).toEqual({ refused: READER_NOT_LOADED, reason: 'reader' })
  expect((await readThroughTheReader(page, twoPages)).twoPages).toEqual({ refused: READER_NOT_LOADED, reason: 'reader' })
  expect(askedForTheWorker).toBe(2)
  // The file can be had again: the very next read works, on the same page. Nothing of the failure was kept.
  await page.unroute(/pdf\.worker/)
  expect((await readThroughTheReader(page, twoPages)).twoPages).toEqual({ text: TWO_PAGES_TEXT, numPages: 2 })
  await expectNoWorkerLeft(page)
})

// What the package's worker says first, as its code loads (its file: handler.send("ready", null)). A stand-in that
// says it and nothing more is a worker that arrived and never answers.
const SAYS_READY = 'postMessage({ sourceName: \'worker\', targetName: \'main\', action: \'ready\', data: null })'
const asTheWorker = (body: string) => ({ status: 200, contentType: 'text/javascript', body })

test('dev server: the limits, each said in words, with nothing left running', async ({ page, baseURL }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'the dev server\'s lane')
  const origin = new URL(baseURL!).origin
  const seen = watch(page, origin)
  expectTheQuietPage(await page.goto('/fonts/LICENSE-Geist.txt'))
  // An error nobody caught, as the page's own window is told of it (what an error reporter listens to). A worker's
  // own error becomes one unless whoever listens on the worker cancels it.
  await page.evaluate(() => {
    const told: string[] = []
    window.addEventListener('error', (event) => { told.push(event.message) })
    Object.assign(globalThis, { uncaughtErrors: () => told })
  })
  const twoPages = { twoPages: FILES().twoPages }

  // Size: refused before anything of the package is fetched (the limit handed in is smaller than the PDF; the
  // app's own is 100 MB, pinned with its sentence in src/lib/pdfTextBrowser.test.js).
  expect((await readThroughTheReader(page, twoPages, { maxBytes: 100 })).twoPages).toEqual({ refused: TOO_LARGE, reason: 'too_large' })
  expect(seen.asked.filter((url) => /pdf-parse|pdf\.worker/.test(url))).toEqual([])
  expect(seen.workers).toEqual([])

  // The package itself, held back on its way (a fetch that stalls, which the browser ends for nobody): the wait is
  // ended at the load's clock, as the reader that could not be loaded, and no worker was made for it. Let go, it
  // arrives, and the very next read finds it.
  let letThePackageGo = () => {}
  const packageHeld = new Promise<void>((resolve) => { letThePackageGo = resolve })
  let askedForThePackage = 0
  await page.route(/\.vite\/deps\/pdf-parse\.js/, async (route) => { askedForThePackage += 1; await packageHeld; await route.continue() })
  expect((await readThroughTheReader(page, twoPages, { loadMs: 300 })).twoPages).toEqual({ refused: READER_NOT_LOADED, reason: 'reader' })
  expect(askedForThePackage).toBe(1)
  expect(seen.workers).toEqual([])
  letThePackageGo()
  expect((await readThroughTheReader(page, twoPages)).twoPages).toEqual({ text: TWO_PAGES_TEXT, numPages: 2 })
  expect(askedForThePackage).toBe(1)
  await expectNoWorkerLeft(page)

  // A worker whose code never arrives: stopped at the same clock, as the reader that could not be loaded.
  let letGo = () => {}
  const held = new Promise<void>((resolve) => { letGo = resolve })
  await page.route(/pdf\.worker/, async (route) => { await held; await route.abort().catch(() => {}) })
  expect((await readThroughTheReader(page, twoPages, { loadMs: 300 })).twoPages).toEqual({ refused: READER_NOT_LOADED, reason: 'reader' })
  letGo()
  await page.unroute(/pdf\.worker/)
  await expectNoWorkerLeft(page)

  // A worker that arrives and never answers: stopped at the read's clock, and ended.
  await page.route(/pdf\.worker/, (route) => route.fulfill(asTheWorker(SAYS_READY)))
  expect((await readThroughTheReader(page, twoPages, { readMs: 300 })).twoPages).toEqual({ refused: TOO_LONG, reason: 'too_long' })
  await page.unroute(/pdf\.worker/)
  await expectNoWorkerLeft(page)

  // A worker that falls over in the middle of a read: the read ends as unreadable, where it was left unanswered,
  // and its error, said in words, is not also an uncaught error of the page.
  await page.route(/pdf\.worker/, (route) => route.fulfill(asTheWorker(`${SAYS_READY}\nsetTimeout(() => { throw new Error('the worker fell over') }, 30)`)))
  expect((await readThroughTheReader(page, twoPages)).twoPages).toEqual({ refused: UNREADABLE, reason: 'unreadable' })
  await page.unroute(/pdf\.worker/)
  await expectNoWorkerLeft(page)

  // And after all of it the real worker reads, on the same page.
  expect((await readThroughTheReader(page, twoPages)).twoPages).toEqual({ text: TWO_PAGES_TEXT, numPages: 2 })
  await expectNoWorkerLeft(page)
  expect(await page.evaluate(() => (globalThis as unknown as { uncaughtErrors(): string[] }).uncaughtErrors())).toEqual([])
  expect(seen.elsewhere).toEqual([])
})

// One page of 64 MiB of tiny text items, in a PDF of 196 KB. MEASURED on the built site in Chromium 147 on her PC
// (2026-12-01): the whole page takes 3.4 to 3.6 s on a quiet PC (the second review, ten reads) and up to 6.5 s on a
// busy one, so a clock of 0.7 s stops it in the middle of the page unless a machine reads it five times faster. (The
// 32 MiB page first used here took 1.8 s, two and a half times the clock: the first review measured it.)
const aVeryLongPage = () => {
  const { before, line, after } = MANY_TEXT_ITEMS
  const content = before + line.repeat(Math.floor((64 * 2 ** 20) / line.length)) + after
  return base64(pdfWithPackedPage(zlib.deflateSync(Buffer.from(content, 'latin1'), { level: 9 })))
}

test('dev server: a read that was stopped, or whose worker failed, leaves nothing of it on the page', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'the dev server\'s lane')
  expectTheQuietPage(await page.goto('/fonts/LICENSE-Geist.txt'))
  // Every Worker the page makes from here on is counted and held weakly, so that what the browser's collector may
  // take, it takes: a worker still counted after a collection is one the page still holds, with all it can reach.
  // And the page's console.error does nothing here: a test's browser reads the stack of every error that is logged,
  // which lets go of what an unread stack holds, and would hide the second half of this case.
  await page.evaluate(() => {
    const made: WeakRef<Worker>[] = []
    const TheBrowsers = globalThis.Worker
    globalThis.Worker = class extends TheBrowsers {
      constructor(url: string | URL, options?: WorkerOptions) { super(url, options); made.push(new WeakRef(this)) }
    }
    Object.assign(globalThis, { workersMade: () => made.length, workersStillHeld: () => made.filter((ref) => ref.deref() !== undefined).length })
    console.error = () => {}
  })
  const made = () => page.evaluate(() => (globalThis as unknown as { workersMade(): number }).workersMade())
  const stillHeld = async () => { await page.requestGC(); return page.evaluate(() => (globalThis as unknown as { workersStillHeld(): number }).workersStillHeld()) }

  // pdf.js takes a page's text as a stream, and a browser keeps a stream that is waiting to be read, with the worker,
  // the document and the text so far (F14-02: 155 MB stayed for good after a read stopped 1.5 s into such a page).
  // The reader ends that stream itself; here the page is seen to let go.
  const out = await readThroughTheReader(page, { longPage: aVeryLongPage() }, { readMs: 700 })
  expect(out.longPage).toEqual({ refused: TOO_LONG, reason: 'too_long' })
  expect(await made()).toBe(1)
  await expectNoWorkerLeft(page)
  await expect.poll(stillHeld, { timeout: 15_000 }).toBe(0)

  // A read that answers, and one that is refused, are let go of as well.
  const more = await readThroughTheReader(page, { twoPages: FILES().twoPages, locked: FILES().locked })
  expect(more.twoPages).toEqual({ text: TWO_PAGES_TEXT, numPages: 2 })
  expect(more.locked).toEqual({ refused: LOCKED, reason: 'locked' })
  expect(await made()).toBe(3)
  await expect.poll(stillHeld, { timeout: 15_000 }).toBe(0)

  // And a read ended by its worker's own error, while the page KEEPS the error it was given and never reads it (as a
  // caller that logs it does, and a console that keeps what it is shown). An error made inside the worker's error
  // listener held the Worker in its unread stack (the review measured it: every such worker stayed); the reader
  // says that end from a turn of its own. One worker that cannot start, one that falls over in the middle of a read.
  const twoPages = { twoPages: FILES().twoPages }
  await page.route(/pdf\.worker/, (route) => route.abort())
  expect((await readThroughTheReader(page, twoPages, undefined, { keep: true })).twoPages).toEqual({ refused: READER_NOT_LOADED, reason: 'reader' })
  await page.unroute(/pdf\.worker/)
  await page.route(/pdf\.worker/, (route) => route.fulfill(asTheWorker(`${SAYS_READY}\nsetTimeout(() => { throw new Error('the worker fell over') }, 30)`)))
  expect((await readThroughTheReader(page, twoPages, undefined, { keep: true })).twoPages).toEqual({ refused: UNREADABLE, reason: 'unreadable' })
  await page.unroute(/pdf\.worker/)
  expect(await made()).toBe(5)
  expect(await page.evaluate(() => (globalThis as unknown as { keptErrors: unknown[] }).keptErrors.length)).toBe(2)
  await expect.poll(stillHeld, { timeout: 15_000 }).toBe(0)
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
  // The reader itself is in the entry, with its limits: its two sentences for them are what was built.
  for (const said of [TOO_LARGE, TOO_LONG]) expect(entry.includes(said), `the entry holds "${said}"`).toBe(true)

  // The worker is a file of the site, served as JavaScript: a module worker is refused on any other type.
  const worker = await request.get(workerPath!)
  expect(worker.status()).toBe(200)
  expect(worker.headers()['content-type']).toMatch(/javascript/)

  // That chunk with that worker, in the page, as the app's reader uses them: a Worker of the page's own making for
  // each read, handed to pdf.js as a port through the class the chunk's load leaves on the page, and ended.
  expectTheQuietPage(await page.goto('/wilson/fonts/LICENSE-Geist.txt'))
  const out = await page.evaluate(async ({ files, chunkPath, workerPath }) => {
    const { PDFParse } = await import(/* @vite-ignore */ chunkPath)
    const { PDFWorker } = (globalThis as unknown as { pdfjsLib: { PDFWorker: new (options: { port: Worker }) => { destroy(): void } } }).pdfjsLib
    const result: Record<string, unknown> = {}
    for (const [name, b64] of Object.entries(files)) {
      const worker = new Worker(new URL(workerPath, location.href).href, { type: 'module' })
      const handle = new PDFWorker({ port: worker })
      const parser = new PDFParse({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), isEvalSupported: false, worker: handle })
      try {
        const read = await parser.getText()
        result[name] = { text: read.pages.map((p: { text: string }) => p.text).join('\n\n'), numPages: read.total }
      } catch (err) {
        result[name] = { refused: (err as Error).name }
      } finally {
        worker.terminate()
        handle.destroy()
      }
    }
    return result
  }, { files: FILES(), chunkPath, workerPath: workerPath! })

  expect(out.twoPages).toEqual({ text: TWO_PAGES_TEXT, numPages: 2 })
  expect(out.notAPdf).toEqual({ refused: 'InvalidPDFException' })
  expect(out.locked).toEqual({ refused: 'PasswordException' })
  await expectWorkersOfTheSite(seen.workers, origin)
  await expectNoWorkerLeft(page)
  expect(seen.elsewhere).toEqual([])
})
