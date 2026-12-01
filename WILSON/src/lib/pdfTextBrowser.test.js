// =============================================================================
// pdfTextBrowser.test.js — the browser's PDF text reader (src/lib/pdfTextBrowser.js).
//
// F14 (2026-11-30; OUTSTANDING F13-01): in the browser nothing read a PDF's
// text. The reader loads the package on its first call, names its worker once
// and answers what the desktop's route answers (electron/pdfText.cjs).
//
// 🚨 What this file can and cannot prove. Vitest runs under Node, where the
// package's BROWSER build and its worker do not run: a dynamic import of the
// package resolves to its Node build here. MEASURED by review round 1 with a
// resolve hook: that is the package's ES-module entry (dist/pdf-parse/esm),
// which loads pdfjs-dist's legacy build and that build's worker; F13's route
// test loads the package's CommonJS entry instead, which carries a pdf.js of
// its own. So the case below that holds this reader to the desktop's answer
// compares two builds of the package, and this file is the first to load the
// ES-module one (no run had loaded it on CI's Linux before F14's push).
// So the first half below is the reader's own logic on real PDFs
// through that Node build (the joining of pages, the two refusals in the
// desktop's words, a PDF the package cannot finish, a File read here), and
// the second half is stand-ins: for the package (a class with the same
// members the reader touches) and for a browser (a Worker class, and the
// class pdf.js takes a worker through, where loading the package's browser
// build leaves it). They pin what only a browser is asked (F14-02,
// 2026-12-01): one module Worker a read, made here from a path that exists in
// the installed package, handed to pdf.js as a port and ended here whatever
// the read came to; `isEvalSupported` off; a worker that does not start, or
// fails, or takes too long, said in words; the size limit before a byte is
// read; a load that failed tried again. The browser build itself, with its
// worker as a file of the site, is proved in a real browser by
// tests/e2e/pdf-text.spec.ts.
//
// 🚨 The package's first load took up to 3.5 s on her PC (F13 measured it), so
// every case that reads a real PDF gives itself FIRST_LOAD_MS.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { pdfOf, TWO_PAGES, TWO_PAGES_TEXT, pdfWithSecondPageMissing, pdfWithPackedPage, MANY_TEXT_ITEMS } from './testPdf.js'

const require = createRequire(import.meta.url)
const here = dirname(fileURLToPath(import.meta.url))
const desktop = require('../../electron/pdfText.cjs')

const FIRST_LOAD_MS = 30_000

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.doUnmock('pdf-parse')
  vi.resetModules()
  vi.restoreAllMocks()
})

// A fresh copy of the reader, so each case starts with nothing loaded.
const freshReader = async () => {
  vi.resetModules()
  return import('./pdfTextBrowser.js')
}

describe('the reader, on real PDFs (the package\'s Node build stands in)', () => {
  it('a one-page PDF answers its words and numPages 1', async () => {
    const { readPdfText } = await freshReader()
    expect(await readPdfText(pdfOf([['Hello WILSON rate card 1250']]))).toEqual({ text: 'Hello WILSON rate card 1250', numPages: 1 })
  }, FIRST_LOAD_MS)

  it('two pages answer both pages\' words in page order, a blank line between, and no marker line', async () => {
    const { readPdfText } = await freshReader()
    const { text, numPages } = await readPdfText(pdfOf(TWO_PAGES))
    expect(numPages).toBe(2)
    expect(text).toBe(TWO_PAGES_TEXT)
    expect(text).not.toMatch(/^-- \d+ of \d+ --$/m)
  }, FIRST_LOAD_MS)

  it('answers exactly what the desktop\'s reader answers for the same bytes', async () => {
    const { readPdfText } = await freshReader()
    for (const pages of [TWO_PAGES, [['One line']], [['A', 'B', 'C'], [], ['After an empty page']]]) {
      expect(await readPdfText(pdfOf(pages))).toEqual(await desktop.readPdfText(Buffer.from(pdfOf(pages))))
    }
  }, FIRST_LOAD_MS)

  it('a page with no words in it answers empty text, and is not refused', async () => {
    const { readPdfText } = await freshReader()
    expect(await readPdfText(pdfOf([[]]))).toEqual({ text: '', numPages: 1 })
  }, FIRST_LOAD_MS)

  it('a file that is not a PDF, and an empty one, are refused in the desktop\'s words, and nothing is logged', async () => {
    const { readPdfText, PdfTextError, NOT_A_PDF } = await freshReader()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const bytes of [new TextEncoder().encode('Role, Day rate\nProducer, 1250\n'), new Uint8Array(0)]) {
      const err = await readPdfText(bytes).then(() => null, (e) => e)
      expect(err).toBeInstanceOf(PdfTextError)
      expect(err.message).toBe(NOT_A_PDF)
      expect(err.reason).toBe('not_a_pdf')
    }
    // A refusal is the file's own fault, not a failure of the reader's: as on the desktop, it is not logged.
    expect(logged).not.toHaveBeenCalled()
  }, FIRST_LOAD_MS)

  it('a PDF locked with a password is refused in the desktop\'s words, and nothing is logged', async () => {
    const { readPdfText, PdfTextError, LOCKED } = await freshReader()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const err = await readPdfText(pdfOf([['Secret 1250']], { password: true })).then(() => null, (e) => e)
    expect(err).toBeInstanceOf(PdfTextError)
    expect(err.message).toBe(LOCKED)
    expect(err.reason).toBe('locked')
    expect(logged).not.toHaveBeenCalled()
  }, FIRST_LOAD_MS)

  it('a PDF the package cannot finish says so in a fixed sentence; the detail is logged, never shown', async () => {
    const { readPdfText, PdfTextError, UNREADABLE } = await freshReader()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const err = await readPdfText(pdfWithSecondPageMissing()).then(() => null, (e) => e)
    expect(err).toBeInstanceOf(PdfTextError)
    expect(err.message).toBe(UNREADABLE)
    expect(err.reason).toBe('unreadable')
    expect(logged).toHaveBeenCalledTimes(1)
    expect(String(logged.mock.calls[0][1]?.name)).toBe('UnknownErrorException')
  }, FIRST_LOAD_MS)

  it('a page handed in packed (the browser case\'s very long page, here three lines of it) is a PDF a reader reads', async () => {
    const { readPdfText } = await freshReader()
    const { before, line, after } = MANY_TEXT_ITEMS
    const { text, numPages } = await readPdfText(pdfWithPackedPage(deflateSync(Buffer.from(before + line.repeat(3) + after, 'latin1'))))
    expect(numPages).toBe(1)
    // Every (A) and (B) a text item of its own, on two lines in turn.
    expect(text.replace(/\s+/g, '')).toBe('ABABAB')
  }, FIRST_LOAD_MS)

  it('a File, and a Blob, is read here and answers as its bytes do; it can be handed in again', async () => {
    const { readPdfText } = await freshReader()
    const file = new File([pdfOf(TWO_PAGES)], 'rates.pdf', { type: 'application/pdf' })
    expect(await readPdfText(file)).toEqual({ text: TWO_PAGES_TEXT, numPages: 2 })
    // Bytes are consumed by the read; a file is not.
    expect(await readPdfText(file)).toEqual({ text: TWO_PAGES_TEXT, numPages: 2 })
    expect(await readPdfText(new Blob([pdfOf([['One line']])]))).toEqual({ text: 'One line', numPages: 1 })
    // And a file that is not a PDF is refused as its bytes are.
    const { NOT_A_PDF } = await import('./pdfTextBrowser.js')
    await expect(readPdfText(new File(['Role, Day rate\n'], 'rates.pdf'))).rejects.toThrow(NOT_A_PDF)
  }, FIRST_LOAD_MS)
})

describe('the words are the desktop\'s (electron/pdfText.cjs), letter for letter', () => {
  it('NOT_A_PDF and LOCKED are the same sentences in both readers', async () => {
    const { NOT_A_PDF, LOCKED } = await freshReader()
    expect(NOT_A_PDF).toBe(desktop.NOT_A_PDF)
    expect(LOCKED).toBe(desktop.LOCKED)
    // The sentences this file was written against, so a change to both at once is seen too.
    expect(NOT_A_PDF).toBe('This file is not a PDF, or it is damaged.')
    expect(LOCKED).toBe('This PDF is locked with a password. Save a copy without the password and try again.')
  })
})

// A stand-in for the package: the members the reader touches, and a record of how they were used. As in a browser,
// a parser that was handed a worker answers nothing before that worker's code has loaded.
function fakePackage({ isNodeJS = false, getText, doc } = {}) {
  const seen = { setWorker: [], options: [], destroyed: 0 }
  class PDFParse {
    static get isNodeJS() { return isNodeJS }
    static setWorker(src) { seen.setWorker.push(src); return src }
    // `doc` is the opened document, where the package keeps it once a PDF has opened.
    constructor(options) { this.options = options; this.doc = doc; seen.options.push(options) }
    async getText() {
      if (this.options.worker) await this.options.worker.port.loaded
      return getText ? getText() : { pages: [{ num: 1, text: 'page one' }, { num: 2, text: 'page two' }], text: 'page one\n-- 1 of 2 --\n\npage two\n-- 2 of 2 --\n\n', total: 2 }
    }
    async destroy() { seen.destroyed += 1 }
  }
  return { seen, module: { PDFParse } }
}

// A stand-in for a browser: a Worker class that keeps how each worker was made and ended and lets a test speak for
// it, and the class pdf.js takes a worker through, left on the page as loading the package's browser build leaves it.
// `start` is what a new worker does by itself: 'alive' (its code loads and says so), 'refused' (its code cannot be
// had: an error and no message) or 'silent' (nothing yet). `afterTheEnd` lets a test deliver an event to a worker
// that was already ended, which a real browser does not do.
function fakeBrowser({ start = 'alive' } = {}) {
  const browser = { made: [], handles: [], start }
  class FakeWorker {
    constructor(url, options) {
      Object.assign(this, { url, options, terminated: 0, listeners: { message: [], error: [] } })
      this.loaded = new Promise((resolve) => { this.resolveLoaded = resolve })
      browser.made.push(this)
      if (browser.start === 'alive') queueMicrotask(() => this.say('message'))
      if (browser.start === 'refused') queueMicrotask(() => this.say('error'))
    }
    addEventListener(type, fn, options) { this.listeners[type].push({ fn, once: !!options?.once }) }
    say(type, event = {}, { afterTheEnd = false } = {}) {
      if (this.terminated && !afterTheEnd) return
      const now = this.listeners[type]
      this.listeners[type] = now.filter((l) => !l.once)
      for (const l of now) l.fn(event)
      if (type === 'message') this.resolveLoaded()
    }
    terminate() { this.terminated += 1 }
  }
  class PDFWorker {
    constructor({ port } = {}) { Object.assign(this, { port, destroyed: 0 }); browser.handles.push(this) }
    destroy() { this.destroyed += 1 }
  }
  vi.stubGlobal('Worker', FakeWorker)
  vi.stubGlobal('pdfjsLib', { PDFWorker })
  return browser
}

const HANGS = () => new Promise(() => {})
const refusal = (promise) => promise.then(() => null, (e) => e)
const PAGES = { text: 'page one\n\npage two', numPages: 2 }

describe('in a browser, every read has a worker of its own, made here and ended here (stand-ins)', () => {
  beforeEach(() => { vi.resetModules() })

  it('makes one module Worker a read from a path that exists in the installed package, hands it to pdf.js as a port, reads with eval off, and ends it', async () => {
    const fake = fakePackage()
    const browser = fakeBrowser()
    vi.doMock('pdf-parse', () => fake.module)
    const { readPdfText } = await import('./pdfTextBrowser.js')
    const bytes = new Uint8Array([1, 2, 3])
    expect(await readPdfText(bytes)).toEqual(PAGES)
    expect(await readPdfText(new Uint8Array([4]))).toEqual(PAGES)
    // A worker a read, each the package's own worker file as a module.
    expect(browser.made).toHaveLength(2)
    for (const worker of browser.made) {
      const file = fileURLToPath(worker.url)
      expect(relative(resolve(here, '..', '..'), file).split(sep).join('/')).toBe('node_modules/pdf-parse/dist/pdf-parse/web/pdf.worker.mjs')
      expect(existsSync(file)).toBe(true)
      expect(statSync(file).size).toBeGreaterThan(1_000_000)
      expect(worker.options).toEqual({ type: 'module' })
    }
    // Handed to pdf.js as a port, through the one class that takes one; bytes only, and no code made from a PDF.
    expect(browser.handles.map((h) => h.port)).toEqual(browser.made)
    expect(fake.seen.options[0]).toEqual({ data: bytes, isEvalSupported: false, worker: browser.handles[0] })
    expect(fake.seen.options[1].worker).toBe(browser.handles[1])
    // Ended here, once each, and its handle released.
    expect(browser.made.map((w) => w.terminated)).toEqual([1, 1])
    expect(browser.handles.map((h) => h.destroyed)).toEqual([1, 1])
    // pdf.js is never given the worker's address (it makes no worker of its own), and its own close is never asked
    // for: that close waits on an answer from the worker, which is already gone.
    expect(fake.seen.setWorker).toEqual([])
    expect(fake.seen.destroyed).toBe(0)
  })

  it('ends the worker when the file is refused, and when the read throws anything else', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const thrown = [Object.assign(new Error('Invalid PDF structure.'), { name: 'InvalidPDFException' }), Object.assign(new Error('No password given'), { name: 'PasswordException' }), new TypeError('boom')]
    const fake = fakePackage({ getText: async () => { throw thrown.shift() } })
    const browser = fakeBrowser()
    vi.doMock('pdf-parse', () => fake.module)
    const { readPdfText, NOT_A_PDF, LOCKED, UNREADABLE } = await import('./pdfTextBrowser.js')
    await expect(readPdfText(new Uint8Array([1]))).rejects.toThrow(NOT_A_PDF)
    await expect(readPdfText(new Uint8Array([1]))).rejects.toThrow(LOCKED)
    await expect(readPdfText(new Uint8Array([1]))).rejects.toThrow(UNREADABLE)
    expect(browser.made.map((w) => w.terminated)).toEqual([1, 1, 1])
    expect(browser.handles.map((h) => h.destroyed)).toEqual([1, 1, 1])
  })

  it('a worker whose code cannot be had is said as the reader that could not be loaded, and the next read makes a new one', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fake = fakePackage()
    const browser = fakeBrowser({ start: 'refused' })
    vi.doMock('pdf-parse', () => fake.module)
    const { readPdfText, PdfTextError, READER_NOT_LOADED } = await import('./pdfTextBrowser.js')
    const err = await refusal(readPdfText(new Uint8Array([1])))
    expect(err).toBeInstanceOf(PdfTextError)
    expect(err.message).toBe(READER_NOT_LOADED)
    expect(err.reason).toBe('reader')
    expect(logged).toHaveBeenCalledTimes(1)
    expect(String(logged.mock.calls[0][1]?.message)).toMatch(/^the worker did not start/)
    expect(browser.made[0].terminated).toBe(1)
    // Nothing of the failure is kept: the fault repaired, the very next read works, with no reload.
    browser.start = 'alive'
    expect(await readPdfText(new Uint8Array([1]))).toEqual(PAGES)
    expect(browser.made).toHaveLength(2)
  })

  it('a worker that fails in the middle of a read ends the read as unreadable, where it was left unanswered', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fake = fakePackage({ getText: HANGS })
    const browser = fakeBrowser()
    vi.doMock('pdf-parse', () => fake.module)
    const { readPdfText, UNREADABLE } = await import('./pdfTextBrowser.js')
    const reading = refusal(readPdfText(new Uint8Array([1])))
    await vi.waitFor(() => expect(fake.seen.options).toHaveLength(1))
    await browser.made[0].loaded
    const event = { message: 'Uncaught RangeError: Invalid string length', preventDefault: vi.fn() }
    browser.made[0].say('error', event)
    // Said in words here, so the worker's error is cancelled and does not also reach the page as an uncaught one.
    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    // 🚨 And nothing is made of it inside the listener: an error made there keeps the Worker (the listener's
    // receiver, in the error's unread stack) for as long as anyone keeps the error. MEASURED by the review in
    // Chromium: 15.4 MB held against 2.5 MB. The stop comes in a turn of its own.
    expect(logged).not.toHaveBeenCalled()
    expect(browser.made[0].terminated).toBe(0)
    const err = await reading
    expect(err.message).toBe(UNREADABLE)
    expect(err.reason).toBe('unreadable')
    expect(String(logged.mock.calls[0][1]?.message)).toBe('the worker failed in the middle of the read: Uncaught RangeError: Invalid string length')
    expect(browser.made[0].terminated).toBe(1)
  })

  // 🚨 The cases below fake the clock. Each makes one read under the real clock first, so that the package has
  // arrived before the clock is faked: the reader waits for the package and only then makes its worker and sets
  // its clocks, and a stand-in package that took one more turn of the event loop to arrive would set them after
  // the faked time had already been moved on (the review of 2026-12-01 made it so, and three cases timed out).
  const ANSWERS = async () => ({ pages: [{ num: 1, text: 'page one' }, { num: 2, text: 'page two' }], text: '', total: 2 })
  const arrivedReader = async (fake) => {
    vi.doMock('pdf-parse', () => fake.module)
    const reader = await import('./pdfTextBrowser.js')
    expect(await reader.readPdfText(new Uint8Array([1]))).toEqual(PAGES)
    return reader
  }

  it('a worker that shows no life in time is the reader that could not be loaded; a read that takes too long after it did is said so', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    let answer = ANSWERS
    const fake = fakePackage({ getText: () => answer() })
    const browser = fakeBrowser()
    const { readPdfText, READER_NOT_LOADED, TOO_LONG, LOAD_LIMIT_MS, READ_LIMIT_MS } = await arrivedReader(fake)
    expect([LOAD_LIMIT_MS, READ_LIMIT_MS]).toEqual([60_000, 30_000])
    answer = HANGS
    browser.start = 'silent'
    vi.useFakeTimers()

    // No life: stopped at the load's limit, not a millisecond before, and no later clock is left.
    let settled = null
    let reading = refusal(readPdfText(new Uint8Array([1]))).then((e) => { settled = e })
    await vi.advanceTimersByTimeAsync(LOAD_LIMIT_MS - 1)
    expect(settled).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    await reading
    expect([settled.message, settled.reason]).toEqual([READER_NOT_LOADED, 'reader'])
    expect(logged.mock.calls.map((c) => [c[0], c[1]?.message])).toEqual([['[pdf text] the read failed:', 'the worker showed no life in 60000 ms']])
    expect(browser.made[1].terminated).toBe(1)
    expect(vi.getTimerCount()).toBe(0)

    // Life late, then a read that never answers: the read's own time starts when the worker showed life, ONCE.
    // The worker goes on talking all through a read (a long page was 26,850 messages, measured), and a clock that
    // each message started again would never stop one.
    settled = null
    reading = refusal(readPdfText(new Uint8Array([1]))).then((e) => { settled = e })
    await vi.advanceTimersByTimeAsync(LOAD_LIMIT_MS - 1)
    browser.made[2].say('message')
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS / 2)
    browser.made[2].say('message')
    browser.made[2].say('message')
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS / 2 - 1)
    expect(settled).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    await reading
    expect([settled.message, settled.reason]).toEqual([TOO_LONG, 'too_long'])
    // A read that had to be stopped is logged with its detail, as a failure of the reader's is; the person sees the sentence.
    expect(logged.mock.calls.at(-1).map((c) => c?.message ?? c)).toEqual(['[pdf text] the read failed:', 'the read was stopped after 30000 ms'])
    expect(logged).toHaveBeenCalledTimes(2)
    expect(browser.made[2].terminated).toBe(1)
    expect(browser.handles[2].destroyed).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('the limits can be handed in (for the browser test), and no clock is left after a read that answered or was refused', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let answer = ANSWERS
    const fake = fakePackage({ getText: () => answer() })
    const browser = fakeBrowser()
    const { readPdfText, TOO_LONG, NOT_A_PDF, READER_NOT_LOADED } = await arrivedReader(fake)
    answer = HANGS
    vi.useFakeTimers()
    let settled = null
    const reading = refusal(readPdfText(new Uint8Array([1]), { loadMs: 50, readMs: 200 })).then((e) => { settled = e })
    await vi.advanceTimersByTimeAsync(199)
    expect(settled).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    await reading
    expect(settled.message).toBe(TOO_LONG)
    answer = async () => ({ pages: [{ num: 1, text: 'one' }], text: '', total: 1 })
    expect(await readPdfText(new Uint8Array([1]))).toEqual({ text: 'one', numPages: 1 })
    expect(vi.getTimerCount()).toBe(0)
    answer = async () => { throw Object.assign(new Error('Invalid PDF structure.'), { name: 'InvalidPDFException' }) }
    await expect(readPdfText(new Uint8Array([1]))).rejects.toThrow(NOT_A_PDF)
    expect(vi.getTimerCount()).toBe(0)
    // And a message or an error that arrives after a read is over starts no clock and says nothing. (A worker whose
    // start was refused never said its first message, so the reader's listener for one is still waiting on it.)
    browser.start = 'refused'
    await expect(readPdfText(new Uint8Array([1]))).rejects.toThrow(READER_NOT_LOADED)
    expect(vi.getTimerCount()).toBe(0)
    const logged = console.error.mock.calls.length
    browser.made.at(-1).say('message', {}, { afterTheEnd: true })
    browser.made.at(-1).say('error', {}, { afterTheEnd: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
    expect(console.error.mock.calls.length).toBe(logged)
  })

  it('the package itself is waited for no longer than its limit, and a package that arrives late is found by the next read', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.useFakeTimers()
    // A fetch that stalls (as against one that fails) is ended by nobody: MEASURED by the review, a read whose
    // package was held back was still unanswered after 8 s with both clocks at 0.3 s.
    let loads = 0
    let arrive = null
    const fake = fakePackage()
    fakeBrowser()
    vi.doMock('pdf-parse', () => { loads += 1; return new Promise((resolve) => { arrive = () => resolve(fake.module) }) })
    const { readPdfText, PdfTextError, READER_NOT_LOADED, LOAD_LIMIT_MS } = await import('./pdfTextBrowser.js')
    let settled = null
    const reading = refusal(readPdfText(new Uint8Array([1]))).then((e) => { settled = e })
    await vi.advanceTimersByTimeAsync(LOAD_LIMIT_MS - 1)
    expect(settled).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    await reading
    expect(settled).toBeInstanceOf(PdfTextError)
    expect([settled.message, settled.reason]).toEqual([READER_NOT_LOADED, 'reader'])
    expect(logged.mock.calls.map((c) => [c[0], c[1]?.message])).toEqual([['[pdf text] the read failed:', 'the package had not arrived in 60000 ms']])
    expect(vi.getTimerCount()).toBe(0)
    // The load itself was not thrown away: when it arrives, the next read uses it, and it was asked for once.
    vi.useRealTimers()
    await vi.waitFor(() => expect(arrive).toBeTypeOf('function'))
    arrive()
    expect(await readPdfText(new Uint8Array([1]))).toEqual(PAGES)
    expect(loads).toBe(1)
  })

  it('pdf.js refusing the worker it is handed is the reader failing to be set up; the worker made for it is ended', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const fake = fakePackage()
    const browser = fakeBrowser()
    // An error by a name the package gives a file, thrown before any file was looked at: it is not the file's.
    vi.stubGlobal('pdfjsLib', { PDFWorker: class { constructor() { throw Object.assign(new Error('Cannot use more than one PDFWorker per port.'), { name: 'InvalidPDFException' }) } } })
    vi.doMock('pdf-parse', () => fake.module)
    const { readPdfText, READER_NOT_LOADED } = await import('./pdfTextBrowser.js')
    const err = await refusal(readPdfText(new Uint8Array([1])))
    expect([err.message, err.reason]).toEqual([READER_NOT_LOADED, 'reader'])
    expect(browser.made.map((w) => w.terminated)).toEqual([1])
    expect(fake.seen.options).toEqual([])
  })

  it('a handle that cannot be released changes neither the answer nor the refusal, and a waiting stream is still ended', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ended = []
    const streams = { 1: { controller: { error: () => { ended.push('page 1') } } } }
    let answer = ANSWERS
    const fake = fakePackage({ getText: () => answer(), doc: { _transport: { messageHandler: { streamControllers: streams } } } })
    const browser = fakeBrowser()
    vi.doMock('pdf-parse', () => fake.module)
    const { readPdfText, NOT_A_PDF } = await import('./pdfTextBrowser.js')
    const gone = new Error('the port is already gone')
    const release = vi.spyOn(globalThis.pdfjsLib.PDFWorker.prototype, 'destroy').mockImplementation(() => { throw gone })
    expect(await readPdfText(new Uint8Array([1]))).toEqual(PAGES)
    answer = async () => { throw Object.assign(new Error('Invalid PDF structure.'), { name: 'InvalidPDFException' }) }
    await expect(readPdfText(new Uint8Array([1]))).rejects.toThrow(NOT_A_PDF)
    expect(release).toHaveBeenCalledTimes(2)
    expect(logged.mock.calls).toEqual([['[pdf text] the reader was not released:', gone], ['[pdf text] the reader was not released:', gone]])
    expect(browser.made.map((w) => w.terminated)).toEqual([1, 1])
    expect(ended).toEqual(['page 1', 'page 1'])
  })

  // A browser keeps a stream that is still waiting to be read alive, with everything it can reach. MEASURED in
  // Chromium 147 (a heap snapshot): a read stopped in the middle of a page left its worker, its document and the
  // text read so far on the page's heap for good, 155 MB of it, until the reader ended that stream itself. Whether
  // a browser then lets go is the browser case's to show (tests/e2e/pdf-text.spec.ts); this pins that it is asked.
  it('ends each stream pdf.js was still reading when a read is stopped or its worker fails, after the worker is ended', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const ended = []
    let browser = null
    const waiting = (name, { alreadyEnded = false } = {}) => ({
      controller: { error: (why) => { ended.push([name, why?.message, browser.made.at(-1).terminated]); if (alreadyEnded) throw new TypeError('Cannot error a stream that is closed') } },
    })
    const streams = {}
    let answer = ANSWERS
    const fake = fakePackage({ getText: () => answer(), doc: { _transport: { messageHandler: { streamControllers: streams } } } })
    browser = fakeBrowser()
    const { readPdfText } = await arrivedReader(fake)
    answer = HANGS
    vi.useFakeTimers()

    // Stopped by the clock, two pages' streams waiting, one of which had ended by itself: both are asked, the
    // refusal of the one that had ended is passed over, and the read's own refusal stands.
    Object.assign(streams, { 7: waiting('page 1', { alreadyEnded: true }), 8: waiting('page 2') })
    let reading = refusal(readPdfText(new Uint8Array([1]), { readMs: 50 }))
    await vi.advanceTimersByTimeAsync(50)
    expect((await reading).reason).toBe('too_long')
    expect(ended).toEqual([['page 1', 'the read was stopped', 1], ['page 2', 'the read was stopped', 1]])
    // Each is also marked the way pdf.js marks a stream that takes no more, so a piece still on its way is dropped.
    expect([streams[7].isClosed, streams[8].isClosed]).toEqual([true, true])

    // The worker fails in the middle of a page: the same.
    ended.length = 0
    reading = refusal(readPdfText(new Uint8Array([1])))
    await vi.advanceTimersByTimeAsync(0)
    browser.made.at(-1).say('error', { message: 'out of memory' })
    expect((await reading).reason).toBe('unreadable')
    expect(ended.map(([name]) => name)).toEqual(['page 1', 'page 2'])
  })

  it('a read that answered, and one refused before its PDF opened, have no stream to end and touch nothing', async () => {
    // No document yet (a refusal comes before one opens), and a document with nothing waiting (an answered read).
    for (const doc of [undefined, { _transport: { messageHandler: { streamControllers: {} } } }, {}]) {
      vi.resetModules()
      const fake = fakePackage({ doc })
      fakeBrowser()
      vi.doMock('pdf-parse', () => fake.module)
      const { readPdfText } = await import('./pdfTextBrowser.js')
      expect(await readPdfText(new Uint8Array([1]))).toEqual(PAGES)
    }
  })

  it('the installed package still keeps its waiting streams where the reader ends them', () => {
    // parser.doc._transport.messageHandler.streamControllers[id].controller: none of it is the package's API, so a
    // new version may move it, and then nothing here would fail while the memory was held again. These are the
    // lines of the installed browser build that the reader's one line walks.
    const build = readFileSync(resolve(here, '..', '..', 'node_modules/pdf-parse/dist/pdf-parse/web/pdf-parse.es.js'), 'utf8')
    for (const line of [
      'this.doc = await loadingTask.promise;',
      'this._transport = transport;',
      'this.messageHandler = messageHandler;',
      'this.streamControllers = /* @__PURE__ */ Object.create(null);',
      'this.streamControllers[streamId] = {\n          controller,',
      'return this._transport.messageHandler.sendWithStream("GetTextContent", {',
      // and pdf.js's own mark of a stream that takes no more, which the reader sets too
      'isClosed: false',
      'if (streamController.isClosed) {',
    ]) expect(build.includes(line), line).toBe(true)
    const reader = readFileSync(resolve(here, 'pdfTextBrowser.js'), 'utf8')
    expect(reader).toContain('parser?.doc?._transport?.messageHandler?.streamControllers')
    expect(reader).toContain('stream.isClosed = true')
  })

  it('where no Worker can be made the reader could not be loaded, in words; nothing is ever read on the page\'s own thread', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const fake = fakePackage()
    fakeBrowser()
    vi.doMock('pdf-parse', () => fake.module)
    const { readPdfText, READER_NOT_LOADED } = await import('./pdfTextBrowser.js')
    // A policy that refuses the worker as it is made, and a browser with no Worker at all.
    vi.stubGlobal('Worker', class { constructor() { throw new DOMException('Failed to construct \'Worker\'', 'SecurityError') } })
    let err = await refusal(readPdfText(new Uint8Array([1])))
    expect([err.message, err.reason]).toEqual([READER_NOT_LOADED, 'reader'])
    vi.stubGlobal('Worker', undefined)
    err = await refusal(readPdfText(new Uint8Array([1])))
    expect([err.message, err.reason]).toEqual([READER_NOT_LOADED, 'reader'])
    // No parser was ever made: with no worker to hand it, pdf.js would have read on the page's own thread.
    expect(fake.seen.options).toEqual([])
  })

  it('a package that no longer leaves its worker class on the page is said in words, and neither a worker nor a parser is made', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fake = fakePackage()
    const browser = fakeBrowser()
    vi.stubGlobal('pdfjsLib', {})
    vi.doMock('pdf-parse', () => fake.module)
    const { readPdfText, READER_NOT_LOADED } = await import('./pdfTextBrowser.js')
    const err = await refusal(readPdfText(new Uint8Array([1])))
    expect([err.message, err.reason]).toEqual([READER_NOT_LOADED, 'reader'])
    expect(String(logged.mock.calls[0][1]?.message)).toBe('the package no longer leaves its PDFWorker on the page')
    expect(browser.made).toEqual([])
    expect(fake.seen.options).toEqual([])
  })

  it('the installed package\'s browser build does leave that class on the page, under the name the reader takes it by', () => {
    // The reader reads globalThis.pdfjsLib.PDFWorker once, as the package's load ends. This is the line of the
    // package that puts it there (its browser build cannot run under Node; the real browser is the spec's).
    const build = readFileSync(resolve(here, '..', '..', 'node_modules/pdf-parse/dist/pdf-parse/web/pdf-parse.es.js'), 'utf8')
    const set = build.match(/^globalThis\.pdfjsLib = \{[\s\S]*?^\};/m)?.[0] ?? ''
    expect(set).toMatch(/^\s+PDFWorker,$/m)
    expect(readFileSync(resolve(here, 'pdfTextBrowser.js'), 'utf8')).toContain('globalThis.pdfjsLib?.PDFWorker')
  })

  // 🚨 What the second half proves is only that the READER keeps no failed load. Whether a browser then fetches the
  // module again is the browser's: MEASURED, Chromium 147 does not (one request, every later read fails until a
  // reload), which is why the sentence tells the person to reload. Here the stand-in's factory simply runs again.
  it('a package that does not arrive is said in words, and the reader keeps no failed load', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    let arrives = false
    const fake = fakePackage()
    const browser = fakeBrowser()
    vi.doMock('pdf-parse', () => {
      if (!arrives) throw new TypeError('Failed to fetch dynamically imported module: http://localhost/assets/pdf-parse.es-x.js')
      return fake.module
    })
    const { readPdfText, PdfTextError, READER_NOT_LOADED } = await import('./pdfTextBrowser.js')
    const err = await refusal(readPdfText(new Uint8Array([1])))
    expect(err).toBeInstanceOf(PdfTextError)
    expect(err.message).toBe(READER_NOT_LOADED)
    expect(err.reason).toBe('reader')
    expect(logged).toHaveBeenCalledTimes(1)
    // No worker was made for a reader that never arrived.
    expect(browser.made).toEqual([])
    arrives = true
    expect(await readPdfText(new Uint8Array([1]))).toEqual(PAGES)
  })

  it('nothing but its own error leaves the reader: any other failure is the fixed sentence, its detail logged', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const detail = new TypeError('Cannot read properties of undefined (reading \'getPage\') at C:/somewhere/private')
    const fake = fakePackage({ getText: async () => { throw detail } })
    fakeBrowser()
    vi.doMock('pdf-parse', () => fake.module)
    const { readPdfText, PdfTextError, UNREADABLE } = await import('./pdfTextBrowser.js')
    const err = await refusal(readPdfText(new Uint8Array([1])))
    expect(err).toBeInstanceOf(PdfTextError)
    expect(err.message).toBe(UNREADABLE)
    expect(err.reason).toBe('unreadable')
    expect(err.message).not.toContain('private')
    expect(logged.mock.calls).toEqual([['[pdf text] the read failed:', detail]])
  })
})

describe('the size limit, and a file the browser cannot hand over', () => {
  beforeEach(() => { vi.resetModules() })

  it('a file over the limit is refused in words before a byte of it is read and before the reader is loaded', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    let loads = 0
    const fake = fakePackage()
    const browser = fakeBrowser()
    vi.doMock('pdf-parse', () => { loads += 1; return fake.module })
    const { readPdfText, PdfTextError, TOO_LARGE, MAX_PDF_BYTES } = await import('./pdfTextBrowser.js')
    // A file of 100 MB and one byte, which no test needs to hold: its size is all the reader asks of it.
    const big = { name: 'deck.pdf', size: MAX_PDF_BYTES + 1, arrayBuffer: vi.fn(async () => new ArrayBuffer(0)) }
    const err = await refusal(readPdfText(big))
    expect(err).toBeInstanceOf(PdfTextError)
    expect([err.message, err.reason]).toEqual([TOO_LARGE, 'too_large'])
    expect(big.arrayBuffer).not.toHaveBeenCalled()
    expect(loads).toBe(0)
    expect(browser.made).toEqual([])
    // The file's own fault, like a refusal: not logged.
    expect(logged).not.toHaveBeenCalled()
    // Exactly at the limit it is read.
    const atTheLimit = { name: 'deck.pdf', size: MAX_PDF_BYTES, arrayBuffer: vi.fn(async () => new Uint8Array([1]).buffer) }
    expect(await readPdfText(atTheLimit)).toEqual(PAGES)
    expect(atTheLimit.arrayBuffer).toHaveBeenCalledTimes(1)
    expect(fake.seen.options[0].data).toEqual(new Uint8Array([1]))
  })

  it('bytes are held to the same limit, and the sentence says the number the constant holds', async () => {
    const fake = fakePackage({ isNodeJS: true })
    vi.doMock('pdf-parse', () => fake.module)
    const { readPdfText, TOO_LARGE, TOO_LONG, MAX_PDF_BYTES, READ_LIMIT_MS } = await import('./pdfTextBrowser.js')
    await expect(readPdfText(new Uint8Array(11), { maxBytes: 10 })).rejects.toThrow(TOO_LARGE)
    await expect(readPdfText(new ArrayBuffer(11), { maxBytes: 10 })).rejects.toThrow(TOO_LARGE)
    expect(await readPdfText(new Uint8Array(10), { maxBytes: 10 })).toEqual(PAGES)
    expect(MAX_PDF_BYTES).toBe(104_857_600)
    expect(TOO_LARGE).toBe(`This PDF is too large to read: the limit is ${MAX_PDF_BYTES / 2 ** 20} MB.`)
    // And the read's clock with the sentence that says it.
    expect(TOO_LONG).toBe(`This PDF took more than ${READ_LIMIT_MS / 1000} seconds to read, so it was stopped. It may be damaged, or very long.`)
  })

  it('a file the browser cannot hand over is thrown as the browser threw it, and the reader is not loaded for it', async () => {
    let loads = 0
    const fake = fakePackage()
    fakeBrowser()
    vi.doMock('pdf-parse', () => { loads += 1; return fake.module })
    const { readPdfText, PdfTextError } = await import('./pdfTextBrowser.js')
    const gone = new DOMException('The requested file could not be read.', 'NotReadableError')
    const err = await refusal(readPdfText({ name: 'gone.pdf', size: 900, arrayBuffer: async () => { throw gone } }))
    expect(err).toBe(gone)
    expect(err).not.toBeInstanceOf(PdfTextError)
    expect(loads).toBe(0)
  })

  it('a file that is slow to be handed over is not held against the clock on the package', async () => {
    // The wait for the package starts once the file's bytes are had. MEASURED by review round 2 in Chromium: a File
    // that took 900 ms to hand over, under a clock of 300 ms, is answered. Here the package is asked for only then
    // and arrives 299 ms later: inside the clock if it started with the package, long after it if it had started
    // with the file. (Only setTimeout is faked, so that the wait for the stand-in to be asked for is a real one.)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let arrive = null
    const fake = fakePackage()
    fakeBrowser()
    vi.doMock('pdf-parse', () => new Promise((resolve) => { arrive = () => resolve(fake.module) }))
    const { readPdfText } = await import('./pdfTextBrowser.js')
    const slow = { name: 'slow.pdf', size: 1, arrayBuffer: () => new Promise((resolve) => { setTimeout(() => resolve(new Uint8Array([1]).buffer), 900) }) }
    let answer = null
    const reading = readPdfText(slow, { loadMs: 300 }).then((a) => { answer = a }, (e) => { answer = e })
    await vi.advanceTimersByTimeAsync(900)
    while (!arrive) await new Promise((resolve) => { setImmediate(resolve) })
    await vi.advanceTimersByTimeAsync(299)
    expect(answer).toBeNull()
    arrive()
    await reading
    expect(answer).toEqual(PAGES)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('under Node the package keeps its own worker (what Vitest runs; a stand-in)', () => {
  beforeEach(() => { vi.resetModules() })

  it('makes no Worker and hands pdf.js none, reads with eval off, and closes the parser', async () => {
    const fake = fakePackage({ isNodeJS: true })
    const browser = fakeBrowser()
    vi.doMock('pdf-parse', () => fake.module)
    const { readPdfText } = await import('./pdfTextBrowser.js')
    const bytes = new Uint8Array([1])
    expect(await readPdfText(bytes)).toEqual(PAGES)
    expect(browser.made).toEqual([])
    expect(browser.handles).toEqual([])
    expect(fake.seen.setWorker).toEqual([])
    expect(fake.seen.options).toEqual([{ data: bytes, isEvalSupported: false }])
    expect(fake.seen.destroyed).toBe(1)
  })

  it('closes the parser when the read throws, too', async () => {
    const fake = fakePackage({ isNodeJS: true, getText: async () => { throw Object.assign(new Error('Invalid PDF structure.'), { name: 'InvalidPDFException' }) } })
    vi.doMock('pdf-parse', () => fake.module)
    const { readPdfText, NOT_A_PDF } = await import('./pdfTextBrowser.js')
    await expect(readPdfText(new Uint8Array([1]))).rejects.toThrow(NOT_A_PDF)
    expect(fake.seen.destroyed).toBe(1)
  })

  it('a parser that cannot be released changes neither the answer nor the refusal', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fake = fakePackage({ isNodeJS: true })
    fake.module.PDFParse.prototype.destroy = async () => { throw new Error('worker already gone') }
    vi.doMock('pdf-parse', () => fake.module)
    const { readPdfText, PdfTextError, NOT_A_PDF } = await import('./pdfTextBrowser.js')
    expect(await readPdfText(new Uint8Array([1]))).toEqual(PAGES)
    expect(logged).toHaveBeenCalledTimes(1)
    // And the refusal: the file's own sentence still, not the release's failure.
    fake.module.PDFParse.prototype.getText = async () => { throw Object.assign(new Error('Invalid PDF structure.'), { name: 'InvalidPDFException' }) }
    const err = await refusal(readPdfText(new Uint8Array([1])))
    expect(err).toBeInstanceOf(PdfTextError)
    expect(err.message).toBe(NOT_A_PDF)
    expect(logged).toHaveBeenCalledTimes(2)
    expect(logged.mock.calls.map((c) => c[0])).toEqual(['[pdf text] the reader was not released:', '[pdf text] the reader was not released:'])
  })

  it('the package\'s own words for a worker it could not get are said as the reader that could not be loaded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    // MEASURED in Chromium before the reader made its own worker (F14): pdf.js rejected every read with exactly this.
    // Where the reader hands the worker in, pdf.js makes none and cannot say it; under Node it still makes its own.
    const fake = fakePackage({ isNodeJS: true, getText: async () => { throw new Error('Setting up fake worker failed: "Failed to fetch dynamically imported module: http://127.0.0.1:4199/wilson/assets/pdf.worker-x.mjs".') } })
    vi.doMock('pdf-parse', () => fake.module)
    const { readPdfText, READER_NOT_LOADED } = await import('./pdfTextBrowser.js')
    const err = await refusal(readPdfText(new Uint8Array([1])))
    expect(err.message).toBe(READER_NOT_LOADED)
    expect(err.reason).toBe('reader')
  })
})

// The Playwright case runs only where a browser is (CI, or a computer with Chromium installed), minutes after a push.
// Each line names a thing tests/e2e/pdf-text.spec.ts says or opens and the file it comes from: change either side
// alone and this fails first, here. (src/cloud/auth/authSelectors.test.js names this file as that spec's pin.)
describe('what tests/e2e/pdf-text.spec.ts names, pinned to where it comes from', () => {
  const ROOT = resolve(here, '..', '..')
  const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')
  const SPEC = 'tests/e2e/pdf-text.spec.ts'
  const READER = 'src/lib/pdfTextBrowser.js'
  const BROWSER_BUILD = 'node_modules/pdf-parse/dist/pdf-parse/web/pdf-parse.es.js'

  it('each thing the spec names is where it says', async () => {
    const { NOT_A_PDF, LOCKED, READER_NOT_LOADED, UNREADABLE, TOO_LARGE, TOO_LONG } = await freshReader()
    const WORKER = 'node_modules/pdf-parse/dist/pdf-parse/web/pdf.worker.mjs'
    // [in the spec, the file it comes from, in that file]
    const PINS = [
      // The reader, by its served path on the dev server, and the six sentences and reasons it is asked for.
      ["import(/* @vite-ignore */ '/src/lib/pdfTextBrowser.js')", READER, 'export async function readPdfText('],
      [`const NOT_A_PDF = '${NOT_A_PDF}'`, READER, `export const NOT_A_PDF = '${NOT_A_PDF}'`],
      [`const LOCKED = '${LOCKED}'`, READER, `export const LOCKED = '${LOCKED}'`],
      [`const READER_NOT_LOADED = '${READER_NOT_LOADED}'`, READER, `export const READER_NOT_LOADED = '${READER_NOT_LOADED}'`],
      [`const UNREADABLE = '${UNREADABLE}'`, READER, `export const UNREADABLE = '${UNREADABLE}'`],
      [`const TOO_LARGE = '${TOO_LARGE}'`, READER, `export const TOO_LARGE = '${TOO_LARGE}'`],
      [`const TOO_LONG = '${TOO_LONG}'`, READER, `export const TOO_LONG = '${TOO_LONG}'`],
      ["reason: 'not_a_pdf'", READER, "return 'not_a_pdf'"],
      ["reason: 'locked'", READER, "return 'locked'"],
      ["reason: 'reader'", READER, "const reason = alive ? 'unreadable' : 'reader'"],
      ["reason: 'unreadable'", READER, "const reason = alive ? 'unreadable' : 'reader'"],
      ["reason: 'too_large'", READER, "throw failure('too_large')"],
      ["reason: 'too_long'", READER, "stop('too_long',"],
      // The limits a case hands in are the reader's own second argument, by its names.
      ['{ maxBytes: 100 }', READER, '{ maxBytes = MAX_PDF_BYTES, loadMs = LOAD_LIMIT_MS, readMs = READ_LIMIT_MS } = {}'],
      ['{ loadMs: 300 }', READER, '{ maxBytes = MAX_PDF_BYTES, loadMs = LOAD_LIMIT_MS, readMs = READ_LIMIT_MS } = {}'],
      ['{ readMs: 300 }', READER, '{ maxBytes = MAX_PDF_BYTES, loadMs = LOAD_LIMIT_MS, readMs = READ_LIMIT_MS } = {}'],
      // What a stand-in worker says to be a worker that arrived: the package's worker's own first message.
      ["action: \\'ready\\'", WORKER, 'handler.send("ready", null);'],
      // The web lane uses the chunk as the reader does: the class the chunk's load leaves on the page, handed a port.
      ['pdfjsLib', BROWSER_BUILD, 'globalThis.pdfjsLib = {'],
      ['new PDFWorker({ port: worker })', READER, 'new PDFWorker({ port: worker })'],
      // The very long page, and the collection the last dev case asks the browser for.
      ['pdfWithPackedPage(', 'src/lib/testPdf.js', 'export function pdfWithPackedPage(packed)'],
      ['MANY_TEXT_ITEMS', 'src/lib/testPdf.js', 'export const MANY_TEXT_ITEMS = { before:'],
      ['await page.requestGC()', 'node_modules/playwright-core/types/types.d.ts', 'requestGC(): Promise<void>;'],
      ['{ readMs: 700 }', READER, 'endWaitingStreams(parser)'],
      ['isEvalSupported: false, worker: handle }', READER, '{ data: bytes, isEvalSupported: false, worker: handle }'],
      // The page that is not the app: a file of the site, in the dev server and (copied by the build) under /wilson/.
      ["page.goto('/fonts/LICENSE-Geist.txt')", 'public/fonts/LICENSE-Geist.txt', 'Geist'],
      ["page.goto('/wilson/fonts/LICENSE-Geist.txt')", 'package.json', '"build:web": "vite build --base=/wilson/ --outDir dist-web"'],
      // The web lane's two names: Rollup calls the lazy chunk after the package's browser entry, and the worker's
      // file keeps its own name.
      ['/pdf-parse\\.es-[\\w-]+\\.js/', 'node_modules/pdf-parse/package.json', '"default": "./dist/pdf-parse/web/pdf-parse.es.js"'],
      ['/\\/wilson\\/assets\\/pdf\\.worker-[\\w-]+\\.mjs/', READER, "'../../node_modules/pdf-parse/dist/pdf-parse/web/pdf.worker.mjs'"],
      // The two strings only the package holds, and the two refusals by the package's own names.
      ["'page_number of total_number'", BROWSER_BUILD, 'page_number of total_number'],
      ["'GlobalWorkerOptions'", BROWSER_BUILD, 'No "GlobalWorkerOptions.workerSrc" specified.'],
      ["refused: 'InvalidPDFException'", BROWSER_BUILD, 'this.name = "InvalidPDFException"'],
      ["refused: 'PasswordException'", BROWSER_BUILD, 'this.name = "PasswordException"'],
      // The two lanes by their project names, and the one line that puts the spec on the web lane.
      ["testInfo.project.name !== 'chromium'", 'playwright.config.ts', "name: 'chromium',"],
      ["testInfo.project.name !== 'chromium-web'", 'playwright.config.ts', "name: 'chromium-web',"],
      ['web build:', 'playwright.config.ts', 'testMatch: /(web-path|pdf-text)\\.spec\\.ts/'],
    ]
    const spec = read(SPEC)
    for (const [inSpec, file, inFile] of PINS) {
      expect(spec.includes(inSpec), `the spec has ${inSpec}`).toBe(true)
      expect(existsSync(join(ROOT, file)), `${file} exists`).toBe(true)
      expect(read(file).includes(inFile), `${file} has ${inFile}`).toBe(true)
    }
  })

  it('the spec selects nothing on a page, which is why the sign-in specs\' selector pins do not read it', () => {
    // src/cloud/auth/authSelectors.test.js leaves this spec out on that premise; a getBy… added to it later would be
    // checked by no test, so it is held here.
    const code = read(SPEC).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(code).not.toMatch(/\bgetBy[A-Z]\w*\(|\blocator\(/)
  })

  it('the two strings the web lane looks for are in none of the app\'s own code that names the package', () => {
    // If the reader or a caller wrote either string, the built entry would hold it and the lane would fail for a
    // reason that is not the package.
    for (const file of [READER, 'src/components/RateCard/importers/pdfImporter.js', 'src/tools/rabbit_v0.1.0/intake/pipeline.js']) {
      for (const only of ['page_number of total_number', 'GlobalWorkerOptions']) expect(read(file).includes(only), `${file}: ${only}`).toBe(false)
    }
  })
})

describe('nothing of the package at startup', () => {
  // Every source file under src that is not a test.
  const sources = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return sources(full)
    return /\.(js|jsx)$/.test(entry.name) && !/\.test\.(js|jsx)$/.test(entry.name) ? [full] : []
  })
  // Any way of loading the package, or the pdf.js it is built on (pdfjs-dist is installed beside it and would bring
  // the same code into whatever imported it): a static import, a re-export, a require or a dynamic import whose
  // specifier names either anywhere (by its name, by a subpath, by a relative path into node_modules), in any kind
  // of quote, with or without a comment before the specifier.
  const LOADS = /(?:\bfrom\s*|\bimport\s*\(\s*(?:\/\*[\s\S]*?\*\/\s*)*|\brequire\s*\(\s*|\bimport\s+)(['"`])[^'"`\n]*(?:pdf-parse|pdfjs-dist)[^'"`\n]*\1\s*\)?/g

  it('the pin sees every way of loading it (the control)', () => {
    const sees = (line) => (line.match(LOADS) || []).length
    for (const line of [
      "import { PDFParse } from 'pdf-parse'",
      'import "pdf-parse"',
      "export * from 'pdf-parse/worker'",
      "const p = require('pdf-parse')",
      "const p = await import('pdf-parse')",
      'const p = await import(`pdf-parse`)',
      "const p = await import(/* webpackIgnore: true */ /* @vite-ignore */ 'pdf-parse')",
      "import w from '../../node_modules/pdf-parse/dist/pdf-parse/web/pdf.worker.mjs?url'",
      "import * as pdfjs from 'pdfjs-dist'",
      "const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')",
    ]) expect(sees(line), line).toBe(1)
    // Naming the worker's file is not loading the package.
    expect(sees("new URL('../../node_modules/pdf-parse/dist/pdf-parse/web/pdf.worker.mjs', import.meta.url)")).toBe(0)
  })

  it('the only load of the package under src is one dynamic import, in the reader', () => {
    const found = sources(resolve(here, '..')).flatMap((file) => {
      const hits = readFileSync(file, 'utf8').match(LOADS) || []
      return hits.map((hit) => `${relative(resolve(here, '..'), file).split(sep).join('/')}: ${hit}`)
    })
    expect(found).toEqual(["lib/pdfTextBrowser.js: import('pdf-parse')"])
  })

  it('importing the reader loads none of the package; the first read does', async () => {
    let loads = 0
    const fake = fakePackage()
    const browser = fakeBrowser()
    vi.doMock('pdf-parse', () => { loads += 1; return fake.module })
    const { readPdfText } = await import('./pdfTextBrowser.js')
    expect(loads).toBe(0)
    // Nor is a worker made, or the worker's file asked for, by importing the reader.
    expect(browser.made).toEqual([])
    await readPdfText(new Uint8Array([1]))
    expect(loads).toBe(1)
    await readPdfText(new Uint8Array([1]))
    expect(loads).toBe(1)
  })
})
