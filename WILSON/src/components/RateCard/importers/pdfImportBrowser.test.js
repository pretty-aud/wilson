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
// as they are (not a PDF, locked, a PDF the package cannot finish); a PDF with
// no words still says what it said; and the desktop's branch still asks the
// route and never touches the browser's reader.
//
// A file of its own because the desktop route's test (pdfText.test.js, F13)
// answers hasLocalServer() true for the whole file and is pinned as it is.
// The package's Node build stands in for its browser build under Vitest, as
// in src/lib/pdfTextBrowser.test.js; FIRST_LOAD_MS for the same reason as there.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest'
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
const { readPdfText, NOT_A_PDF, LOCKED, UNREADABLE } = await import('../../../lib/pdfTextBrowser.js')

const fileOf = (bytes, name = 'rates.pdf') => new File([bytes], name, { type: 'application/pdf' })

beforeEach(() => {
  host.desktop = false
  host.asked = []
  host.answer = null
  readPdfText.mockClear()
})

describe('the rate card\'s PDF import in the browser', () => {
  it('reads the rows of both pages, from the words alone, and asks no route', async () => {
    const out = await importPdf(fileOf(pdfOf(TWO_PAGES)), 'USD')
    expect(out.errors).toEqual([])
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
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const out = await importPdf(fileOf(pdfWithSecondPageMissing(), 'broken.pdf'), 'USD')
    expect(out.rows).toEqual([])
    expect(out.errors).toEqual([`PDF text extraction failed: ${UNREADABLE}`])
    vi.restoreAllMocks()
  }, FIRST_LOAD_MS)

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
