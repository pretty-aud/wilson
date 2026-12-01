// =============================================================================
// pdfImportBrowser.test.js — the rate card's PDF import where there is no
// desktop server: the browser (pdfImporter.js, the branch behind
// hasLocalServer() false).
//
// F14 (2026-11-30; OUTSTANDING F13-01): that branch answered "PDF import runs
// in the desktop app only…" for every PDF. It reads the file's words through
// src/lib/pdfTextBrowser.js now and scans them as the desktop's branch scans
// the route's. What this pins: the rows of both pages of a PDF built here, and
// no call to the route (there is none to call); the reader's sentences shown
// as they are (not a PDF, locked, a PDF the package cannot finish, and since
// 2026-12-01 its two limits: too large, took too long); the reader handed the
// file itself, so that one over its size limit is refused before a byte is
// read; a file the browser cannot hand over thrown to the page; a PDF with no
// words still says what it said; and the desktop's branch still asks the
// route and never touches the browser's reader.
//
// A file of its own because the desktop route's test (pdfText.test.js, F13)
// answers hasLocalServer() true for the whole file and is pinned as it is.
// The package's Node build stands in for its browser build under Vitest, as
// in src/lib/pdfTextBrowser.test.js; FIRST_LOAD_MS for the same reason as there.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { pdfOf, TWO_PAGES, pdfWithSecondPageMissing } from '../../../lib/testPdf.js'

const FIRST_LOAD_MS = 30_000

// Which host the importer believes it is on, and what its route would answer.
const host = vi.hoisted(() => ({ desktop: false, asked: [], answer: null }))
vi.mock('../../../lib/localData', () => ({ hasLocalServer: () => host.desktop }))
vi.mock('../../../lib/localServerFetch.js', () => ({
  localFetch: async (url, init) => { host.asked.push({ url, init }); return host.answer() },
}))
// The real reader, watched: the desktop's branch must not call it.
vi.mock('../../../lib/pdfTextBrowser.js', async (importOriginal) => {
  const real = await importOriginal()
  return { ...real, readPdfText: vi.fn(real.readPdfText) }
})

const { importPdf } = await import('./pdfImporter.js')
const { readPdfText, PdfTextError, NOT_A_PDF, LOCKED, UNREADABLE, TOO_LARGE, TOO_LONG, MAX_PDF_BYTES } = await import('../../../lib/pdfTextBrowser.js')

const fileOf = (bytes, name = 'rates.pdf') => new File([bytes], name, { type: 'application/pdf' })

beforeEach(() => {
  host.desktop = false
  host.asked = []
  host.answer = null
  readPdfText.mockClear()
})
// A spy on the console is put back whatever the case did, so a failed case never mutes the ones after it. (The
// watched reader is a vi.fn of the mock's own making, which restoreAllMocks leaves as it is.)
afterEach(() => { vi.restoreAllMocks() })

describe('the rate card\'s PDF import in the browser', () => {
  it('reads the rows of both pages, from the words alone, and asks no route', async () => {
    const file = fileOf(pdfOf(TWO_PAGES))
    const out = await importPdf(file, 'USD')
    expect(out.errors).toEqual([])
    // The reader is handed the file itself and nothing else: its limits are its own.
    expect(readPdfText.mock.calls).toEqual([[file]])
    expect(out.rows.map((r) => [r.role_label, r.day_rate, r.week_rate, r.currency])).toEqual([
      ['Producer', 1250, 5000, 'USD'], ['Director', 2000, null, 'USD'],
      ['Editor', 900, 3600, 'USD'], ['Colorist', 1100, null, 'USD'],
    ])
    // The lines the scan saw: two, a blank line, two. With the package's marker lines it would be eleven.
    expect(out.totalRows).toBe(5)
    expect(host.asked).toEqual([])
    expect(readPdfText).toHaveBeenCalledTimes(1)
  }, FIRST_LOAD_MS)

  it('shows the reader\'s words for a file that is not a PDF, and for a locked one', async () => {
    const notPdf = await importPdf(fileOf(new TextEncoder().encode('Role, Day rate\nProducer, 1250\n')), 'USD')
    expect(notPdf.rows).toEqual([])
    expect(notPdf.errors).toEqual([`PDF text extraction failed: ${NOT_A_PDF}`])
    const locked = await importPdf(fileOf(pdfOf([['Secret 1250']], { password: true }), 'locked.pdf'), 'USD')
    expect(locked.rows).toEqual([])
    expect(locked.errors).toEqual([`PDF text extraction failed: ${LOCKED}`])
  }, FIRST_LOAD_MS)

  it('shows a fixed sentence for a PDF the package cannot finish, and none of its detail', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {}) // put back after each case, below
    const out = await importPdf(fileOf(pdfWithSecondPageMissing(), 'broken.pdf'), 'USD')
    expect(out.rows).toEqual([])
    expect(out.errors).toEqual([`PDF text extraction failed: ${UNREADABLE}`])
  }, FIRST_LOAD_MS)

  it('a file that cannot be read at all is thrown to the page, as on the desktop: the reader sends the browser\'s own error on', async () => {
    const gone = fileOf(pdfOf([['Gaffer 950']]))
    const why = new DOMException('The requested file could not be read.', 'NotReadableError')
    gone.arrayBuffer = async () => { throw why }
    // Not a line of the preview: the very error, thrown.
    expect(await importPdf(gone, 'USD').then(() => null, (e) => e)).toBe(why)
    expect(readPdfText).toHaveBeenCalledTimes(1)
  })

  it('a file over the reader\'s size limit is refused in words in the preview, and not a byte of it is read', async () => {
    // A file of 100 MB and one byte, which no test needs to hold: its name and size are all that is asked of it.
    const big = { name: 'deck.pdf', size: MAX_PDF_BYTES + 1, arrayBuffer: vi.fn(async () => new ArrayBuffer(0)) }
    const out = await importPdf(big, 'USD')
    expect(out.rows).toEqual([])
    expect(out.errors).toEqual([`PDF text extraction failed: ${TOO_LARGE}`])
    expect(big.arrayBuffer).not.toHaveBeenCalled()
    expect(host.asked).toEqual([])
  })

  it('a read the reader had to stop shows its sentence', async () => {
    readPdfText.mockImplementationOnce(async () => { throw new PdfTextError('too_long', new Error('the read was stopped after 30000 ms')) })
    const out = await importPdf(fileOf(pdfOf([['Gaffer 950']])), 'USD')
    expect(out.rows).toEqual([])
    expect(out.errors).toEqual([`PDF text extraction failed: ${TOO_LONG}`])
  })

  it('a PDF with no words in it says what it said before', async () => {
    const out = await importPdf(fileOf(pdfOf([[]]), 'scan.pdf'), 'USD')
    expect(out.rows).toEqual([])
    expect(out.errors).toEqual(['PDF appears to be empty or image-only — heuristic extraction needs selectable text.'])
  }, FIRST_LOAD_MS)

  it('never says the import runs in the desktop app only', async () => {
    const out = await importPdf(fileOf(pdfOf([['Gaffer 950']])), 'USD')
    expect(out.errors.join(' ')).not.toMatch(/desktop app only/i)
    expect(out.rows.map((r) => [r.role_label, r.day_rate])).toEqual([['Gaffer', 950]])
  }, FIRST_LOAD_MS)
})

describe('the desktop\'s branch is as F13 left it', () => {
  // The importer reads its file as a data URL there; node has no FileReader, so this one does what a browser's does.
  class FileReaderOfBytes {
    readAsDataURL(file) {
      file.arrayBuffer().then((bytes) => {
        this.result = `data:${file.type || 'application/octet-stream'};base64,${Buffer.from(bytes).toString('base64')}`
        this.onload()
      }, (err) => { this.error = err; this.onerror() })
    }
  }

  it('asks the route with the file as a data URL, and never the browser\'s reader', async () => {
    vi.stubGlobal('FileReader', FileReaderOfBytes)
    try {
      host.desktop = true
      host.answer = () => new Response(JSON.stringify({ name: 'rates.pdf', text: 'Producer 1250 5000', numPages: 1 }), { status: 200, headers: { 'content-type': 'application/json' } })
      const bytes = pdfOf([['Producer 1250 5000']])
      const out = await importPdf(fileOf(bytes), 'USD')
      expect(out.errors).toEqual([])
      expect(out.rows.map((r) => [r.role_label, r.day_rate, r.week_rate])).toEqual([['Producer', 1250, 5000]])
      expect(host.asked).toHaveLength(1)
      expect(host.asked[0].url).toBe('/api/extract-pdf')
      expect(host.asked[0].init.method).toBe('POST')
      expect(JSON.parse(host.asked[0].init.body)).toEqual({ name: 'rates.pdf', dataUrl: `data:application/pdf;base64,${Buffer.from(bytes).toString('base64')}` })
      expect(readPdfText).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('a file that cannot be read at all is thrown to the page and no route is asked, as before F14', async () => {
    // The desktop reads its file as a data URL BEFORE the try: review round 1 found the first cut of F14 had moved
    // that read inside it, which turned this throw into a line of the preview.
    class FileReaderThatFails {
      readAsDataURL() { queueMicrotask(() => { this.error = new DOMException('The requested file could not be read.', 'NotReadableError'); this.onerror() }) }
    }
    vi.stubGlobal('FileReader', FileReaderThatFails)
    try {
      host.desktop = true
      host.answer = () => new Response(JSON.stringify({ text: 'Producer 1250' }), { status: 200 })
      await expect(importPdf(fileOf(pdfOf([['Producer 1250']])), 'USD')).rejects.toThrow('The requested file could not be read.')
      expect(host.asked).toEqual([])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('shows the route\'s words for a 4xx and only the status for a 5xx, as before', async () => {
    vi.stubGlobal('FileReader', FileReaderOfBytes)
    try {
      host.desktop = true
      host.answer = () => new Response(JSON.stringify({ error: 'This file is not a PDF, or it is damaged.' }), { status: 422 })
      expect((await importPdf(fileOf(new Uint8Array([1])), 'USD')).errors).toEqual(['PDF text extraction failed: This file is not a PDF, or it is damaged.'])
      host.answer = () => new Response(JSON.stringify({ error: 'extract-pdf failed' }), { status: 500 })
      expect((await importPdf(fileOf(new Uint8Array([1])), 'USD')).errors).toEqual(['PDF text extraction failed: extract-pdf 500'])
      expect(readPdfText).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
