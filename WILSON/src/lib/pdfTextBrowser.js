// =============================================================================
// pdfTextBrowser.js — the browser's PDF text reader (F14, 2026-11-30;
// OUTSTANDING F13-01), given its limits on 2026-12-01 (F14-02 and F14-06, at
// her word "Do it now").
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
// round on 21 hand-built PDFs and by review round 1 on 120: this reader in
// Chromium and the desktop's in Node gave the same text, the same page count
// and the same refusal for each.
//
// What it throws about a PDF or about itself is always a PdfTextError, and
// its message is plain words fit to show as they are; the package's own detail
// goes to the console and is never shown. A file that is not a PDF and a
// locked one are refused in the desktop's two sentences, letter for letter (a
// renderer file cannot share a constant with a CommonJS module under
// electron/ without a build step, so the words are repeated here and
// src/lib/pdfTextBrowser.test.js fails when the two differ). The one thing
// that is not a PdfTextError: a file the browser itself cannot hand over
// (gone, or not allowed) is thrown as the browser threw it, for the caller.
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
// web builds. Always the same origin as the page. Do NOT write that path
// inside a Worker constructor: Vite would then bundle the 2 MB file as a
// worker chunk of its own making. It is made in a statement of its own.
//
// 🚨 Every read makes its own Worker here and ends it here, whatever the read
// came to (F14-02). Left to itself pdf.js makes the worker and keeps no handle
// to a load that failed, so a refused file's worker stayed until the page was
// reloaded with what it held (MEASURED before this: 16 MB a small refusal, 250
// MB after a locked 200 MiB file). pdf.js is handed this module's worker as a
// port instead, through the one class that takes one, PDFWorker; the package's
// module does not export that class, and loading its browser build leaves it
// on the page (globalThis.pdfjsLib), where it is taken once as the load ends.
// With a worker handed in, pdf.js never makes one, never needs the worker's
// address, and never falls back to reading on the page's own thread.
//
// The limits, each said in words when it stops a file (the numbers are the
// three constants below; the callers pass none):
// - SIZE. A file over MAX_PDF_BYTES is refused before the reader reads a byte
//   of it and before the reader is fetched (the rate card hands over the
//   file as it was chosen, so nothing of it is read at all; intake's wizard
//   has already read every file it is given into memory by then, which is
//   older than this module). Why a limit at all, when an honest PDF
//   of any size reads cheaply: a file that pdf.js has to search for its
//   objects (damaged, cut short, or not a PDF) costs memory by its size, and
//   by 25 times its size where it has long runs with no line break (MEASURED
//   by review round 1 before the limit: 64 MiB of one letter 1,555 MB, 128
//   MiB of zeros 3,177 MB, 200 MiB of zeros 4,425 MB and the tab gone). Under
//   the limit the worst kind found is survived and given back (MEASURED with
//   this reader: 99 MiB of one letter behind a PDF header, refused in 6.3 s
//   at a peak of 2,582 MB, the page back at 38 MB ten seconds later). The
//   desktop's route stops a file at 37.5 MiB, by accident and without words
//   (F13-13).
// - THE READER'S OWN CODE. The package is waited for no longer than
//   LOAD_LIMIT_MS, and so is each worker's code (a worker shows life with its
//   first message). One that has not arrived, or a worker whose start fails,
//   is said as the reader that could not be loaded; the next read makes a new
//   worker, so nothing of that is kept until a reload.
// - THE READ. A read that has not answered READ_LIMIT_MS after its worker
//   showed life is ended and said as one that took more than that. It stops
//   a damaged or a crafted PDF, and also an honest one that is very long
//   (MEASURED by the two reviews: on a quiet PC 15,000 pages of 40 lines read
//   in 27.6 s and 16,000 are stopped; on a busy one 10,000 took 23.7 s.
//   pdf.js finds each page by walking a flat list of pages from its top, so
//   the time grows with the square of the page count. The desktop's route
//   has no clock: 20,000 pages of 5 lines take its reader 37.8 s). A worker
//   that fails in the middle of a read ends the read as unreadable, where
//   the read was left unanswered for ever.
//
// MEASURED in Chromium 147, in the dev server and in both builds, by the design
// round, review round 1 and, with this reader against the built site, on
// 2026-12-01 (what each leaves open is in OUTSTANDING, F14):
// - Under Vitest none of this runs: the dynamic import resolves to the
//   package's Node build, which says so itself (isNodeJS) and keeps its own
//   worker on its own thread; only the size limit is the same there.
// - Nothing is left by a read, whatever it came to. Forty refused files: the
//   page's own memory 36 MB before and 40 MB after, no worker left (before
//   this it was 54 MB and 655 MB, forty workers left). A read stopped 1.5 s
//   into a page of a million text items: 3 MB on the page's heap afterwards
//   (155 MB for good, until this module ended pdf.js's waiting stream: see
//   endWaitingStreams). What a worker held is given back some seconds after
//   it is ended, not at once (up to ten seconds for 2.5 GB). One more way a
//   read could stay, found by the review: an error made inside the worker's
//   own error listener kept the Worker for as long as the error was kept, so
//   that end is said from a turn of its own (the listener below says why).
// - A worker that cannot start (its file blocked, a 404, a wrong content
//   type, the site's shell answered in its place after a redeploy) fails that
//   read in words within 1 to 34 ms, and the very next read works once the
//   file can be had, with no reload.
// - When the package's chunk cannot be fetched (offline, a page left open
//   across a redeploy), every read fails at once and KEEPS failing until the
//   page is reloaded: Chromium does not fetch a failed module again. Hence
//   "reload the page" in the sentence.
// - The reading runs in the worker and the page stays responsive: 2,000
//   pages of 40 lines (6 MB) read in 1.2 s, no gap over 7 ms on the page.
// - The time limit does not bound memory. A crafted small PDF can still take
//   gigabytes before READ_LIMIT_MS is up (196 KB inflating to 64 MiB of text
//   items: 3.4 to 6.5 s as the PC's load varies, and 768 MB; 0.8 MB to 256
//   MiB: 16 s and 2.5 GB), most of it on the page's own heap, and the page is
//   held for up to 0.2 s at a time.
// - The bytes of a Uint8Array or ArrayBuffer handed in are consumed when they
//   are a whole buffer (the array is empty afterwards); a File or Blob is
//   read here and can be handed in again.
// - Nothing is fetched from anywhere but the site, and with isEvalSupported
//   off no code is ever made from a PDF's contents.
// - Loading the package leaves four globals on the page (pdfjs, pdfjsLib,
//   _pdfjsTestingUtils and core-js's own store), and its core-js replaces
//   globalThis.DOMException and wraps Function.prototype.toString.
// =============================================================================

// 100 MB, as a file manager counts it (100 x 2^20 bytes). TOO_LARGE says the number: change them together.
export const MAX_PDF_BYTES = 100 * 2 ** 20
// How long each piece of the reader's code may take to arrive (the package, and then a worker's own code, which
// shows life with its first message), and how long a read may then take. TOO_LONG says the second: change them
// together.
export const LOAD_LIMIT_MS = 60_000
export const READ_LIMIT_MS = 30_000

export const NOT_A_PDF = 'This file is not a PDF, or it is damaged.'
export const LOCKED = 'This PDF is locked with a password. Save a copy without the password and try again.'
// The browser's own: the reader's code or its worker did not arrive; a PDF the package cannot finish; and the limits.
export const READER_NOT_LOADED = 'The PDF reader could not be loaded. Check your connection, reload the page and try again.'
export const UNREADABLE = 'This PDF could not be read.'
export const TOO_LARGE = 'This PDF is too large to read: the limit is 100 MB.'
// "Or very long": the clock also stops an honest PDF of some fifteen thousand pages (fewer on a slower or a busier
// computer; the header has what was measured, and why).
export const TOO_LONG = 'This PDF took more than 30 seconds to read, so it was stopped. It may be damaged, or very long.'

const WORDS = { not_a_pdf: NOT_A_PDF, locked: LOCKED, reader: READER_NOT_LOADED, unreadable: UNREADABLE, too_large: TOO_LARGE, too_long: TOO_LONG }

/** The one error this module makes. `message` is plain words, fit to show; `reason` says which of the six. */
export class PdfTextError extends Error {
  constructor(reason, cause) {
    super(WORDS[reason], { cause })
    this.name = 'PdfTextError'
    this.reason = reason
  }
}

// Which of the six an error from the package is.
function reasonOf(err) {
  if (err?.name === 'InvalidPDFException') return 'not_a_pdf'
  if (err?.name === 'PasswordException') return 'locked'
  // The package's own words when its worker's code cannot be had. Not reachable where this module hands the worker
  // in; kept for the one place the package still makes its own (under Node).
  if (typeof err?.message === 'string' && err.message.startsWith('Setting up fake worker failed')) return 'reader'
  return 'unreadable'
}

// The error to throw. A refusal is the file's own fault and is not logged, as on the desktop; a failure of the
// reader's, or a read it had to stop, is logged here with its detail, which the person never sees.
function failure(reason, detail) {
  if (reason === 'reader' || reason === 'unreadable' || reason === 'too_long') console.error('[pdf text] the read failed:', detail)
  return new PdfTextError(reason, detail)
}

// The worker's address, in a statement of its own (the header says why it is never written inside `new Worker(`).
const workerUrl = () => new URL('../../node_modules/pdf-parse/dist/pdf-parse/web/pdf.worker.mjs', import.meta.url).href

let loading = null

// The package's reader class and, in a browser, the class pdf.js takes a worker through. Loaded once. A load that
// failed is not kept here (whether the browser then fetches it again is the browser's to say: Chromium does not).
function loadReader() {
  if (!loading) {
    loading = import('pdf-parse').then(({ PDFParse }) => ({
      PDFParse,
      PDFWorker: PDFParse.isNodeJS ? null : globalThis.pdfjsLib?.PDFWorker,
    }))
    loading.catch(() => { loading = null })
  }
  return loading
}

// The route's shape: the pages' own words, a blank line between pages, and the page count.
const answerOf = (result) => ({ text: result.pages.map((page) => page.text).join('\n\n'), numPages: result.total })

// A File or Blob (of any realm), as against bytes.
const isFile = (source) => source != null && typeof source.arrayBuffer === 'function' && typeof source.size === 'number'

// Under Node (Vitest: the package's Node build) the package keeps its own worker, on its own thread.
async function readThePackagesWay(PDFParse, bytes) {
  let parser = null
  try {
    parser = new PDFParse({ data: bytes, isEvalSupported: false })
    return answerOf(await parser.getText())
  } catch (err) {
    throw failure(reasonOf(err), err)
  } finally {
    // A destroy that fails changes neither the answer nor the refusal.
    try {
      await parser?.destroy()
    } catch (err) {
      console.error('[pdf text] the reader was not released:', err)
    }
  }
}

// pdf.js takes a page's text from its worker as a stream, and a browser keeps a stream that is still waiting to be
// read alive, with everything it can reach: here the worker, the document and all the text that had arrived. When a
// read is stopped in the middle of a page the worker is gone and will never end that stream, so it is ended here.
// MEASURED (2026-12-01, a heap snapshot: "Pending activities" held the stream's reader): without this, a read
// stopped 1.5 s into a page of a million text items left 155 MB on the page's heap for as long as the page lived;
// with it, 3 MB. 🚨 The three names on the way to the streams are pdf.js's own fields, not its API. If one goes,
// nothing here fails and the memory is held again: the browser case that stops a read in the middle of a page
// (tests/e2e/pdf-text.spec.ts) is what fails then, and a pin in the unit test reads them in the installed build.
function endWaitingStreams(parser) {
  for (const stream of Object.values(parser?.doc?._transport?.messageHandler?.streamControllers ?? {})) {
    try {
      stream.controller.error(new Error('the read was stopped'))
    } catch {
      // That stream had already ended.
    }
    // pdf.js's own mark of a stream that takes no more: a piece still on its way would be dropped, not thrown on.
    stream.isClosed = true
  }
}

// In a browser: one Worker for this read, made here and ended here.
async function readInAWorker({ PDFParse, PDFWorker }, bytes, loadMs, readMs) {
  let worker = null
  let handle = null
  let parser = null
  let timer = null
  let alive = false
  let reading = false
  let over = false
  // Rejects when the read has to be stopped from here: the worker did not start, failed, or took too long. Only a
  // clock or the worker calls `stop`, so never before the read below is waiting on it, and never once it is over.
  let stop
  const stopped = new Promise((_, reject) => { stop = (reason, detail) => { if (!over) reject(failure(reason, new Error(detail))) } })
  try {
    if (typeof PDFWorker !== 'function') throw new Error('the package no longer leaves its PDFWorker on the page')
    const url = workerUrl()
    worker = new Worker(url, { type: 'module' })
    timer = setTimeout(() => stop('reader', `the worker showed no life in ${loadMs} ms`), loadMs)
    // The worker's FIRST message is its code saying it has loaded; the read's own time starts there, once (every
    // later message is the read going on, and must not start the clock again).
    worker.addEventListener('message', () => {
      if (over) return
      alive = true
      clearTimeout(timer)
      timer = setTimeout(() => stop('too_long', `the read was stopped after ${readMs} ms`), readMs)
    }, { once: true })
    worker.addEventListener('error', (event) => {
      // Said here in words, so not also an uncaught error at the page (a worker's own error is one unless the
      // event is cancelled; a file that cannot be had is not such an event, and cancelling it does nothing).
      event?.preventDefault?.()
      const reason = alive ? 'unreadable' : 'reader'
      const detail = `the worker ${alive ? 'failed in the middle of the read' : 'did not start'}: ${event?.message || 'no message'}`
      // 🚨 And said from a turn of its own, never inside this listener: an error made in here keeps the Worker (this
      // listener's receiver, held in the error's stack until the stack is first read), and with it all pdf.js hangs
      // on it, for as long as anyone keeps the error, a console included. MEASURED by the review (2026-12-01): a
      // worker's error in a 6,000-page read, the thrown error kept unread, 15.4 MB held against 2.5 MB.
      queueMicrotask(() => stop(reason, detail))
    })
    handle = new PDFWorker({ port: worker })
    reading = true
    parser = new PDFParse({ data: bytes, isEvalSupported: false, worker: handle })
    return answerOf(await Promise.race([parser.getText(), stopped]))
  } catch (err) {
    // A stop is already this module's error. Before the read began, anything else is the reader failing to be set
    // up (no Worker here, a policy against one); after, it is the package's word on the file.
    throw err instanceof PdfTextError ? err : failure(reading ? reasonOf(err) : 'reader', err)
  } finally {
    // The worker first: whatever the read came to, nothing of it is left running or held. pdf.js's own close would
    // wait on an answer from the worker, so it is not asked for; its handle is released, which cannot wait, and a
    // stream it was still reading is ended.
    over = true
    clearTimeout(timer)
    worker?.terminate()
    try {
      handle?.destroy()
    } catch (err) {
      console.error('[pdf text] the reader was not released:', err)
    }
    endWaitingStreams(parser)
  }
}

/**
 * The words of a PDF, page by page.
 * @param {Blob|Uint8Array|ArrayBuffer} source  the file itself (read here, after its size is checked), or its bytes;
 *   never an address. Bytes that are a whole buffer are consumed: hand in fresh bytes each time.
 * @param {{ maxBytes?: number, loadMs?: number, readMs?: number }} [limits]  for tests; the callers pass none.
 * @returns {Promise<{ text: string, numPages: number }>}
 * @throws {PdfTextError} for anything about the PDF or the reader; a file the browser cannot hand over is thrown
 *   as the browser threw it.
 */
export async function readPdfText(source, { maxBytes = MAX_PDF_BYTES, loadMs = LOAD_LIMIT_MS, readMs = READ_LIMIT_MS } = {}) {
  const file = isFile(source)
  if ((file ? source.size : source?.byteLength) > maxBytes) throw failure('too_large')
  const bytes = file ? new Uint8Array(await source.arrayBuffer()) : source
  // The package, waited for no longer than its limit. A fetch that fails is said by the browser; one that stalls is
  // said by nobody, so the wait is ended here (the load itself goes on, and a later read finds it if it arrives).
  let reader
  let timer = null
  try {
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`the package had not arrived in ${loadMs} ms`)), loadMs) })
    reader = await Promise.race([loadReader(), late])
  } catch (err) {
    throw failure('reader', err)
  } finally {
    clearTimeout(timer)
  }
  return reader.PDFParse.isNodeJS ? readThePackagesWay(reader.PDFParse, bytes) : readInAWorker(reader, bytes, loadMs, readMs)
}
