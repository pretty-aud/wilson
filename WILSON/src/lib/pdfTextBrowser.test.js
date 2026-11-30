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
// desktop's words, a PDF the package cannot finish), and the second half is a
// stand-in for the package (a class with the same four members the reader
// touches) that pins what only a browser build is asked: the worker named
// once, by a path that exists in the installed package, `isEvalSupported`
// off, a load that failed tried again. The browser build itself, with its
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
import { pdfOf, TWO_PAGES, TWO_PAGES_TEXT, pdfWithSecondPageMissing } from './testPdf.js'

const require = createRequire(import.meta.url)
const here = dirname(fileURLToPath(import.meta.url))
const desktop = require('../../electron/pdfText.cjs')

const FIRST_LOAD_MS = 30_000

afterEach(() => {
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

// A stand-in for the package: the four members the reader touches, and a record of how they were used.
function fakePackage({ isNodeJS = false, getText } = {}) {
  const seen = { setWorker: [], options: [], destroyed: 0 }
  class PDFParse {
    static get isNodeJS() { return isNodeJS }
    static setWorker(src) { seen.setWorker.push(src); return src }
    constructor(options) { seen.options.push(options) }
    async getText() { return getText ? getText() : { pages: [{ num: 1, text: 'page one' }, { num: 2, text: 'page two' }], text: 'page one\n-- 1 of 2 --\n\npage two\n-- 2 of 2 --\n\n', total: 2 } }
    async destroy() { seen.destroyed += 1 }
  }
  return { seen, module: { PDFParse } }
}

describe('loading the package (a stand-in for its browser build)', () => {
  beforeEach(() => { vi.resetModules() })

  it('names the worker once, by a path that exists in the installed package, and reads with eval off', async () => {
    const fake = fakePackage()
    vi.doMock('pdf-parse', () => fake.module)
    const { readPdfText } = await import('./pdfTextBrowser.js')
    const bytes = new Uint8Array([1, 2, 3])
    expect(await readPdfText(bytes)).toEqual({ text: 'page one\n\npage two', numPages: 2 })
    expect(await readPdfText(new Uint8Array([4]))).toEqual({ text: 'page one\n\npage two', numPages: 2 })
    // Once, however many reads.
    expect(fake.seen.setWorker).toHaveLength(1)
    const worker = fileURLToPath(fake.seen.setWorker[0])
    expect(relative(resolve(here, '..', '..'), worker).split(sep).join('/')).toBe('node_modules/pdf-parse/dist/pdf-parse/web/pdf.worker.mjs')
    expect(existsSync(worker)).toBe(true)
    expect(statSync(worker).size).toBeGreaterThan(1_000_000)
    // Bytes only, and no code made from a PDF's contents.
    expect(fake.seen.options[0]).toEqual({ data: bytes, isEvalSupported: false })
    // Each read's parser is destroyed.
    expect(fake.seen.destroyed).toBe(2)
  })

  it('leaves the worker alone where the package says it runs under Node (its own default stands)', async () => {
    const fake = fakePackage({ isNodeJS: true })
    vi.doMock('pdf-parse', () => fake.module)
    const { readPdfText } = await import('./pdfTextBrowser.js')
    await readPdfText(new Uint8Array([1]))
    expect(fake.seen.setWorker).toEqual([])
  })

  it('destroys the parser when the read throws, too', async () => {
    const fake = fakePackage({ getText: async () => { throw Object.assign(new Error('Invalid PDF structure.'), { name: 'InvalidPDFException' }) } })
    vi.doMock('pdf-parse', () => fake.module)
    const { readPdfText, NOT_A_PDF } = await import('./pdfTextBrowser.js')
    await expect(readPdfText(new Uint8Array([1]))).rejects.toThrow(NOT_A_PDF)
    expect(fake.seen.destroyed).toBe(1)
  })

  // 🚨 What the second half proves is only that the READER keeps no failed load. Whether a browser then fetches the
  // module again is the browser's: MEASURED, Chromium 147 does not (one request, every later read fails until a
  // reload), which is why the sentence tells the person to reload. Here the stand-in's factory simply runs again.
  it('a package that does not arrive is said in words, and the reader keeps no failed load', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    let arrives = false
    const fake = fakePackage()
    vi.doMock('pdf-parse', () => {
      if (!arrives) throw new TypeError('Failed to fetch dynamically imported module: http://localhost/assets/pdf-parse.es-x.js')
      return fake.module
    })
    const { readPdfText, PdfTextError, READER_NOT_LOADED } = await import('./pdfTextBrowser.js')
    const err = await readPdfText(new Uint8Array([1])).then(() => null, (e) => e)
    expect(err).toBeInstanceOf(PdfTextError)
    expect(err.message).toBe(READER_NOT_LOADED)
    expect(err.reason).toBe('reader')
    expect(logged).toHaveBeenCalledTimes(1)
    arrives = true
    expect(await readPdfText(new Uint8Array([1]))).toEqual({ text: 'page one\n\npage two', numPages: 2 })
  })

  it('nothing but its own error leaves the reader: any other failure is the fixed sentence, its detail logged', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const detail = new TypeError('Cannot read properties of undefined (reading \'getPage\') at C:/somewhere/private')
    const fake = fakePackage({ getText: async () => { throw detail } })
    vi.doMock('pdf-parse', () => fake.module)
    const { readPdfText, PdfTextError, UNREADABLE } = await import('./pdfTextBrowser.js')
    const err = await readPdfText(new Uint8Array([1])).then(() => null, (e) => e)
    expect(err).toBeInstanceOf(PdfTextError)
    expect(err.message).toBe(UNREADABLE)
    expect(err.reason).toBe('unreadable')
    expect(err.message).not.toContain('private')
    expect(logged.mock.calls).toEqual([['[pdf text] the read failed:', detail]])
  })

  it('a parser that cannot be released changes neither the answer nor the refusal', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fake = fakePackage()
    fake.module.PDFParse.prototype.destroy = async () => { throw new Error('worker already gone') }
    vi.doMock('pdf-parse', () => fake.module)
    const { readPdfText, PdfTextError, NOT_A_PDF } = await import('./pdfTextBrowser.js')
    expect(await readPdfText(new Uint8Array([1]))).toEqual({ text: 'page one\n\npage two', numPages: 2 })
    expect(logged).toHaveBeenCalledTimes(1)
    // And the refusal: the file's own sentence still, not the release's failure.
    fake.module.PDFParse.prototype.getText = async () => { throw Object.assign(new Error('Invalid PDF structure.'), { name: 'InvalidPDFException' }) }
    const err = await readPdfText(new Uint8Array([1])).then(() => null, (e) => e)
    expect(err).toBeInstanceOf(PdfTextError)
    expect(err.message).toBe(NOT_A_PDF)
    expect(logged).toHaveBeenCalledTimes(2)
    expect(logged.mock.calls.map((c) => c[0])).toEqual(['[pdf text] the reader was not released:', '[pdf text] the reader was not released:'])
  })

  it('a worker that does not arrive is said in the same words (the package\'s own message is the only sign of it)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    // MEASURED in Chromium with the worker's file blocked (F14): every read rejects with exactly this.
    const fake = fakePackage({ getText: async () => { throw new Error('Setting up fake worker failed: "Failed to fetch dynamically imported module: http://127.0.0.1:4199/wilson/assets/pdf.worker-x.mjs".') } })
    vi.doMock('pdf-parse', () => fake.module)
    const { readPdfText, READER_NOT_LOADED } = await import('./pdfTextBrowser.js')
    const err = await readPdfText(new Uint8Array([1])).then(() => null, (e) => e)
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
    const { NOT_A_PDF, LOCKED, READER_NOT_LOADED } = await freshReader()
    // [in the spec, the file it comes from, in that file]
    const PINS = [
      // The reader, by its served path on the dev server, and the three sentences and reasons it is asked for.
      ["import(/* @vite-ignore */ '/src/lib/pdfTextBrowser.js')", READER, 'export async function readPdfText('],
      [`const NOT_A_PDF = '${NOT_A_PDF}'`, READER, `export const NOT_A_PDF = '${NOT_A_PDF}'`],
      [`const LOCKED = '${LOCKED}'`, READER, `export const LOCKED = '${LOCKED}'`],
      [`const READER_NOT_LOADED = '${READER_NOT_LOADED}'`, READER, `export const READER_NOT_LOADED = '${READER_NOT_LOADED}'`],
      ["reason: 'not_a_pdf'", READER, "return 'not_a_pdf'"],
      ["reason: 'locked'", READER, "return 'locked'"],
      ["reason: 'reader'", READER, "return 'reader'"],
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
    vi.doMock('pdf-parse', () => { loads += 1; return fake.module })
    const { readPdfText } = await import('./pdfTextBrowser.js')
    expect(loads).toBe(0)
    await readPdfText(new Uint8Array([1]))
    expect(loads).toBe(1)
  })
})
