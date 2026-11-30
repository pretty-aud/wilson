// =============================================================================
// pdfTextBrowser.js — the browser's PDF text reader (F14, 2026-11-30;
// OUTSTANDING F13-01).
//
// Where there is no desktop server (hasLocalServer() false) nothing read a
// PDF's text: the rate card's PDF importer said the import ran in the desktop
// app only, and R.A.B.B.I.T.'s intake read every PDF as empty. Both callers'
// browser branch reads through this module now
// (components/RateCard/importers/pdfImporter.js; rabbit's intake/pipeline.js).
// The desktop is untouched: it keeps asking its local server's
// POST /api/extract-pdf (electron/pdfText.cjs).
//
// What it answers is what that route answers: { text, numPages }, the text
// being the pages' own words in page order with a blank line between pages
// and nothing else. Called its own way the package writes a marker line after
// every page ("-- 1 of 2 --"; measured in its browser build too), so the pages
// are joined here, exactly as the route joins them. MEASURED by the design
// round on 21 hand-built PDFs: this reader in Chromium and the desktop's in
// Node gave the same text, the same page count and the same refusal for each.
//
// What it throws is always a PdfTextError, and its message is plain words fit
// to show as they are; the package's own detail goes to the console and is
// never shown. A file that is not a PDF and a locked one are refused in the
// desktop's two sentences, letter for letter (a renderer file cannot share a
// constant with a CommonJS module under electron/ without a build step, so
// the words are repeated here and src/lib/pdfTextBrowser.test.js fails when
// the two differ).
//
// 🚨 The package loads on the first read, never at startup: the one load of it
// under src/ is the dynamic import below, so nothing of it is in the main
// chunk (a source pin in the test, and the built entry read in
// tests/e2e/pdf-text.spec.ts). Vite resolves it to the package's BROWSER build
// (pdf.js 5.4.296 inside), which becomes a chunk of its own: 521,094 bytes.
//
// 🚨 The worker is a file of the site. The package's exports give its worker
// no importable path (its "./worker" export is the Node helper), so the worker
// is named by a relative path into the installed package, in the one form
// Vite takes everywhere: in the dev server it is served from node_modules; in
// both builds it is emitted once, as it is (assets/pdf.worker-<hash>.mjs,
// 2,076,112 bytes), under ./ in the desktop's build and under /wilson/ in the
// web builds. Always the same origin as the page: pdf.js would wrap another
// origin's worker in a blob, and none is ever named. Do NOT write that path
// inside a Worker constructor: Vite would then bundle the 2 MB file as a
// worker chunk of its own making.
//
// MEASURED in Chromium 147, in the dev server and in both builds, by the design
// round and review round 1 (what each leaves open is in OUTSTANDING, F14):
// - Under Vitest none of this runs: the dynamic import resolves to the
//   package's Node build, which says so itself (isNodeJS) and keeps its own
//   worker, so the worker is named only where the package runs in a browser.
// - When the worker's code cannot be had at all (its file blocked, offline, a
//   wrong content type, a page left open across a redeploy), or the package's
//   chunk cannot be fetched, every read fails at once and KEEPS failing until
//   the page is reloaded: the browser does not fetch a failed module again,
//   and pdf.js keeps its failed worker. Hence "reload the page" in the
//   sentence. The package's own message is the only sign of the worker's case.
// - 🚨 When only the Worker cannot be made and its file can still be imported
//   (a policy against workers, an old browser), pdf.js reads on the page's own
//   thread instead, silently and for the rest of the page's life: the same
//   answers, with the page held while it reads (2,000 pages: one 1.1 s freeze).
// - Otherwise the reading runs in the worker and the page stays responsive:
//   2,000 pages of 40 lines (6 MB) read in 1.3 s, no gap over 21 ms on the page.
// - There is NO limit on size, pages or time here. An honest PDF reads (two
//   pages carrying an unused stream of 1 GiB: 0.1 s); a crafted small one can
//   take tens of seconds and gigabytes; a very large file that is not a PDF
//   at all can end the tab (200 MiB of zeros did); and a worker that dies in
//   the middle of a read leaves the read unanswered. The desktop's route
//   stops a file at 37.5 MiB and has no limit on time either (F13-10, F13-13).
// - The bytes handed in are consumed when they are a whole buffer (an
//   ArrayBuffer, or a Uint8Array over all of one, which is what both callers
//   hand in): the array is empty afterwards, and handing the same one in
//   twice is refused as unreadable.
// - Each read makes a worker and ends it; a REFUSED read leaves its worker,
//   with what that worker held, until the page unloads (about 16 MB for a
//   small file on the built site, three times that on the dev server, and
//   more with the file's size: 250 MB after a 200 MiB locked PDF), because
//   the package keeps no handle to a load that failed (the browser's F13-05).
// - Nothing is fetched from anywhere but the site, and with isEvalSupported
//   off no code is ever made from a PDF's contents.
// - Loading the package leaves four globals on the page (pdfjs, pdfjsLib,
//   _pdfjsTestingUtils and core-js's own store), and its core-js replaces
//   globalThis.DOMException and wraps Function.prototype.toString.
// =============================================================================

export const NOT_A_PDF = 'This file is not a PDF, or it is damaged.'
export const LOCKED = 'This PDF is locked with a password. Save a copy without the password and try again.'
// The browser's own two: the reader's code or its worker did not arrive; and a PDF the package cannot finish.
export const READER_NOT_LOADED = 'The PDF reader could not be loaded. Check your connection, reload the page and try again.'
export const UNREADABLE = 'This PDF could not be read.'

const WORDS = { not_a_pdf: NOT_A_PDF, locked: LOCKED, reader: READER_NOT_LOADED, unreadable: UNREADABLE }

/** The one error this module throws. `message` is plain words, fit to show; `reason` says which of the four. */
export class PdfTextError extends Error {
  constructor(reason, cause) {
    super(WORDS[reason], { cause })
    this.name = 'PdfTextError'
    this.reason = reason
  }
}

// Which of the four an error from the package is.
function reasonOf(err) {
  if (err?.name === 'InvalidPDFException') return 'not_a_pdf'
  if (err?.name === 'PasswordException') return 'locked'
  if (typeof err?.message === 'string' && err.message.startsWith('Setting up fake worker failed')) return 'reader'
  return 'unreadable'
}

// The error to throw for one the package threw. A refusal is the file's own fault and is not logged, as on the
// desktop; anything else is logged here with its detail, which the person never sees.
function failure(reason, err) {
  if (reason === 'reader' || reason === 'unreadable') console.error('[pdf text] the read failed:', err)
  return new PdfTextError(reason, err)
}

let loading = null

// The package's reader class, loaded once and its worker named once. A load that failed is not kept here (whether
// the browser then fetches it again is the browser's to say: Chromium does not).
function loadReader() {
  if (!loading) {
    loading = import('pdf-parse').then(({ PDFParse }) => {
      if (!PDFParse.isNodeJS) {
        PDFParse.setWorker(new URL('../../node_modules/pdf-parse/dist/pdf-parse/web/pdf.worker.mjs', import.meta.url).href)
      }
      return PDFParse
    })
    loading.catch(() => { loading = null })
  }
  return loading
}

/**
 * The words of a PDF, page by page.
 * @param {Uint8Array} bytes  the file's bytes, and only bytes: never an address. A whole buffer is consumed (the
 *   header says when); hand in fresh bytes each time.
 * @returns {Promise<{ text: string, numPages: number }>}
 * @throws {PdfTextError}
 */
export async function readPdfText(bytes) {
  let PDFParse
  try {
    PDFParse = await loadReader()
  } catch (err) {
    throw failure('reader', err)
  }
  let parser = null
  try {
    parser = new PDFParse({ data: bytes, isEvalSupported: false })
    const result = await parser.getText()
    return {
      text: result.pages.map((page) => page.text).join('\n\n'),
      numPages: result.total,
    }
  } catch (err) {
    throw failure(reasonOf(err), err)
  } finally {
    // Ends the read's worker. A destroy that fails changes neither the answer nor the refusal.
    try {
      await parser?.destroy()
    } catch (err) {
      console.error('[pdf text] the reader was not released:', err)
    }
  }
}
