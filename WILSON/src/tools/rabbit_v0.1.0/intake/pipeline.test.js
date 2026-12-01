// =============================================================================
// pipeline.test.js — R.A.B.B.I.T.'s intake (intake/pipeline.js, runIngestion):
// what it reads from a PDF, and what it says about a file it could not read.
//
// F14 (2026-11-30; OUTSTANDING F13-01 and F13-02). No test called runIngestion
// before this file (some forty mock it away).
//
// 1. Intake reads a PDF in the browser. Where there is no desktop server the
//    PDF branch warned in the console and read the file as empty, so the AI
//    was sent nothing from it. It reads through src/lib/pdfTextBrowser.js now,
//    the same reader as the rate card's import; the desktop still asks its
//    route.
//
// 2. Intake says what it could not read (item 3). Every core file's result
//    carries `unread_reason`: null when its words were read, else one plain
//    sentence. The run goes on with the other files; it tells the files so
//    far as each is done (so the toast can name one while the run is still
//    going, and after the AI step fails); it fails in words when no core file
//    gave any text, where it answered an empty breakdown as a finished one;
//    and a file with no text is never put to the classifier.
//
// The AI is a stand-in (cloud/aiProxy's callAI): it answers the classifier
// with a kind and each chunk with one phase named after the call, so a test
// can see which words were sent and that the breakdown was built from them.
// The PDFs are built here (src/lib/testPdf.js) and handed over as the wizard
// hands a file over: a descriptor holding a base64 data URL. The package's
// Node build stands in for its browser build, as in
// src/lib/pdfTextBrowser.test.js; FIRST_LOAD_MS for the same reason as there.
// =============================================================================

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { pdfOf, pdfWithSecondPageMissing } from '../../../lib/testPdf.js'

const FIRST_LOAD_MS = 30_000

// The AI: every call kept; the classifier answers `kind`, a chunk answers one phase.
const ai = vi.hoisted(() => ({ calls: [], kind: 'brief', fail: null }))
vi.mock('../../../cloud/aiProxy', () => ({
  callAI: async (body) => {
    ai.calls.push(body)
    if (ai.fail) throw new Error(ai.fail)
    if (String(body.system).startsWith('Classify the document')) return { content: [{ type: 'text', text: ai.kind }] }
    const envelope = {
      phases: [{ name: `Phase from call ${ai.calls.length}`, rationale: 'named in the chunk', approx_start_offset_days: null }],
      assets: [], tasks: [], budget_lines: [], risks: [], open_questions: [],
    }
    return { content: [{ type: 'text', text: JSON.stringify(envelope) }] }
  },
}))
// Which host intake believes it is on, and what the desktop's route would answer.
const host = vi.hoisted(() => ({ desktop: false, asked: [], answer: null }))
vi.mock('../../../lib/localData', () => ({ hasLocalServer: () => host.desktop }))
vi.mock('../../../lib/localServerFetch.js', () => ({
  localFetch: async (url, init) => { host.asked.push({ url, init }); return host.answer() },
}))
// The real reader, watched: what it is handed is kept. Since 2026-12-01 that is the file itself (a Blob), which the
// reader reads after checking its size, and a Blob can be read again afterwards.
const reader = vi.hoisted(() => ({ given: [] }))
vi.mock('../../../lib/pdfTextBrowser.js', async (importOriginal) => {
  const real = await importOriginal()
  return { ...real, readPdfText: vi.fn((...args) => { reader.given.push(args); return real.readPdfText(...args) }) }
})

// The Word reader, real, behind the one difference between its two builds. Intake hands it `{ arrayBuffer }`, which
// its BROWSER build takes (the one Vite gives the app); under Vitest the package's Node build loads, which takes
// `{ buffer }` and answers "Could not find file in options" to anything else (MEASURED: a good .docx then fails like
// a damaged one, for the wrong reason). This hands the same bytes over the way the Node build takes them.
vi.mock('mammoth', async (importOriginal) => {
  const real = await importOriginal()
  const mammoth = real.default ?? real
  return { default: { ...mammoth, extractRawText: ({ arrayBuffer }) => mammoth.extractRawText({ buffer: Buffer.from(arrayBuffer) }) } }
})

const pipeline = await import('./pipeline.js')
const { runIngestion, NO_WORDS_IN_PDF, NO_WORDS, WORD_FILE_NOT_OPENED, POWERPOINT_NOT_OPENED, FILE_NOT_READ, pdfNotReadByRoute } = pipeline
const { readPdfText, PdfTextError, NOT_A_PDF, LOCKED, UNREADABLE, READER_NOT_LOADED, TOO_LARGE, TOO_LONG, MAX_PDF_BYTES } = await import('../../../lib/pdfTextBrowser.js')

// A core file as the wizard's first step hands it over (views/intake/IntakePrepare.jsx).
const dataUrlOf = (bytes, type) => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`
const coreFile = (name, bytes, type = 'application/pdf') => ({
  id: `id-${name}`, name, size_bytes: bytes.length, mimeType: type, dataUrl: dataUrlOf(bytes, type), is_core_definer: true,
})
// The words sent to the AI for analysis, one entry a chunk (the classifier's question is not among them).
const analysed = () => ai.calls.filter((c) => !String(c.system).startsWith('Classify the document')).map((c) => c.messages[0].content)
const classified = () => ai.calls.filter((c) => String(c.system).startsWith('Classify the document'))

// A script's first line, so the kind is settled by the text and no classifier is asked.
const SCRIPT_PAGES = [['INT. LIGHTHOUSE - NIGHT', 'Mara climbs the stairs.'], ['EXT. CLIFF - DAWN', 'The storm breaks.']]
const SCRIPT_TEXT = 'INT. LIGHTHOUSE - NIGHT\nMara climbs the stairs.\n\nEXT. CLIFF - DAWN\nThe storm breaks.'

beforeEach(() => {
  ai.calls = []
  ai.kind = 'brief'
  ai.fail = null
  host.desktop = false
  host.asked = []
  host.answer = null
  reader.given = []
  readPdfText.mockClear()
})

describe('intake reads a PDF in the browser', () => {
  it('a PDF core file\'s words reach the AI, read in the page by the same reader as the rate card\'s import', async () => {
    const bytes = pdfOf(SCRIPT_PAGES)
    const out = await runIngestion({ projectId: 'p1', files: [coreFile('script.pdf', bytes)] })
    // Read by the browser's reader, handed the file itself and nothing else (its limits are its own); the file holds
    // the PDF's own bytes; no route was asked (there is none).
    expect(readPdfText).toHaveBeenCalledTimes(1)
    expect(reader.given[0]).toHaveLength(1)
    expect(reader.given[0][0]).toBeInstanceOf(Blob)
    expect(Buffer.from(await reader.given[0][0].arrayBuffer()).equals(Buffer.from(bytes))).toBe(true)
    expect(host.asked).toEqual([])
    // Both pages' words, a blank line between, no marker line, in what the AI was sent.
    const sent = analysed().join('\n')
    for (const line of SCRIPT_TEXT.split('\n').filter(Boolean)) expect(sent).toContain(line)
    expect(sent).not.toMatch(/-- \d+ of \d+ --/)
    // And the breakdown was built from it.
    expect(out.files).toHaveLength(1)
    expect(out.files[0]).toMatchObject({ file_id: 'id-script.pdf', file_name: 'script.pdf', document_kind: 'script' })
    expect(out.files[0].chunk_count).toBeGreaterThan(0)
    expect(out.chunks.map((c) => c.raw_text).join('\n')).toContain('Mara climbs the stairs.')
    expect(out.breakdown.phases.length).toBeGreaterThan(0)
  }, FIRST_LOAD_MS)

  it('a File is read as a descriptor is', async () => {
    const file = Object.assign(new File([pdfOf(SCRIPT_PAGES)], 'script.pdf', { type: 'application/pdf' }), { is_core_definer: true })
    const out = await runIngestion({ projectId: 'p1', files: [file] })
    expect(readPdfText).toHaveBeenCalledTimes(1)
    expect(analysed().join('\n')).toContain('The storm breaks.')
    expect(out.files[0].chunk_count).toBeGreaterThan(0)
  }, FIRST_LOAD_MS)

  it('the desktop still asks its route with the file as a data URL, and never the browser\'s reader', async () => {
    host.desktop = true
    host.answer = () => new Response(JSON.stringify({ name: 'script.pdf', text: SCRIPT_TEXT, numPages: 2 }), { status: 200 })
    const file = coreFile('script.pdf', pdfOf(SCRIPT_PAGES))
    const out = await runIngestion({ projectId: 'p1', files: [file] })
    expect(host.asked).toHaveLength(1)
    expect(host.asked[0].url).toBe('/api/extract-pdf')
    expect(JSON.parse(host.asked[0].init.body)).toEqual({ name: 'script.pdf', dataUrl: file.dataUrl })
    expect(readPdfText).not.toHaveBeenCalled()
    expect(analysed().join('\n')).toContain('Mara climbs the stairs.')
    expect(out.files[0].chunk_count).toBeGreaterThan(0)
  })
})

describe('intake says what it could not read', () => {
  // The Word and PowerPoint branches read their file through a FileReader; node has none, so this one does what a
  // browser's does with a Blob. Without it both would fail for the wrong reason, before the file was ever opened.
  class FileReaderOfBlobs {
    readAsArrayBuffer(blob) {
      blob.arrayBuffer().then((bytes) => { this.result = bytes; this.onload() }, (err) => { this.error = err; this.onerror() })
    }
  }
  beforeAll(() => { vi.stubGlobal('FileReader', FileReaderOfBlobs) })
  afterAll(() => { vi.unstubAllGlobals() })
  // What intake writes to the console about a file it could not read is not this file's to print.
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => { vi.restoreAllMocks() })

  const text = (name, words) => coreFile(name, new TextEncoder().encode(words), 'text/plain')
  const reasons = (out) => out.files.map((f) => [f.file_name, f.unread_reason])
  const SCRIPT = 'INT. LIGHTHOUSE - NIGHT\nMara climbs the stairs.'
  // A zip with these entries, as bytes.
  const zipOf = async (entries) => {
    const JSZip = (await import('jszip')).default
    const zip = new JSZip()
    for (const [path, body] of Object.entries(entries)) zip.file(path, body)
    return zip.generateAsync({ type: 'uint8array' })
  }
  const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'

  it('each core file no text came from is named with why, and the breakdown goes on with the others (browser)', async () => {
    const out = await runIngestion({
      projectId: 'p1',
      files: [
        coreFile('script.pdf', pdfOf(SCRIPT_PAGES)),
        coreFile('locked.pdf', pdfOf([['Secret 1250']], { password: true })),
        coreFile('renamed.pdf', new TextEncoder().encode('Role, Day rate\nProducer, 1250\n')),
        coreFile('scan.pdf', pdfOf([[]])),
        text('empty.txt', '  \n\n '),
        coreFile('broken.pdf', pdfWithSecondPageMissing()),
      ],
    })
    expect(reasons(out)).toEqual([
      ['script.pdf', null],
      ['locked.pdf', LOCKED],
      ['renamed.pdf', NOT_A_PDF],
      ['scan.pdf', NO_WORDS_IN_PDF],
      ['empty.txt', NO_WORDS],
      ['broken.pdf', UNREADABLE],
    ])
    // It went on: the one file that was read is what the AI was sent, and what the breakdown was built from.
    expect(out.files.map((f) => f.chunk_count > 0)).toEqual([true, false, false, false, false, false])
    expect(analysed().join('\n')).toContain('Mara climbs the stairs.')
    expect(analysed().join('\n')).not.toMatch(/Secret|Producer/)
    expect(out.breakdown.phases.length).toBeGreaterThan(0)
    // No file was put to the classifier: the script is settled by its text, the others have none.
    expect(classified()).toEqual([])
  }, FIRST_LOAD_MS)

  it('the desktop says the same, from its route: the words of a 4xx, the status of anything else', async () => {
    host.desktop = true
    const answers = {
      'script.pdf': () => new Response(JSON.stringify({ text: SCRIPT_TEXT, numPages: 2 }), { status: 200 }),
      'locked.pdf': () => new Response(JSON.stringify({ error: LOCKED }), { status: 422 }),
      'renamed.pdf': () => new Response(JSON.stringify({ error: NOT_A_PDF }), { status: 422 }),
      'scan.pdf': () => new Response(JSON.stringify({ text: '', numPages: 1 }), { status: 200 }),
      'broken.pdf': () => new Response(JSON.stringify({ error: 'extract-pdf failed' }), { status: 500 }),
      'odd.pdf': () => new Response('not json', { status: 400 }),
    }
    host.answer = () => answers[JSON.parse(host.asked.at(-1).init.body).name]()
    const out = await runIngestion({ projectId: 'p1', files: Object.keys(answers).map((name) => coreFile(name, pdfOf([['x']]))) })
    expect(reasons(out)).toEqual([
      ['script.pdf', null],
      ['locked.pdf', LOCKED],
      ['renamed.pdf', NOT_A_PDF],
      ['scan.pdf', NO_WORDS_IN_PDF],
      ['broken.pdf', 'This PDF could not be read (extract-pdf 500).'],
      ['odd.pdf', 'This PDF could not be read (extract-pdf 400).'],
    ])
    expect(pdfNotReadByRoute(500)).toBe('This PDF could not be read (extract-pdf 500).')
    expect(readPdfText).not.toHaveBeenCalled()
    expect(analysed().join('\n')).toContain('Mara climbs the stairs.')
  })

  it('an answer that is not text at all names the file and does not stop the run (review round 1)', async () => {
    // Not reachable with today's route, which answers a string or nothing. Before the fix the number went on to the
    // next line that reads the text and the whole run stopped there ("rawText.slice is not a function"), the other
    // file lost with it.
    host.desktop = true
    const answers = {
      'odd.pdf': () => new Response(JSON.stringify({ text: 42, numPages: 1 }), { status: 200 }),
      'script.pdf': () => new Response(JSON.stringify({ text: SCRIPT_TEXT, numPages: 2 }), { status: 200 }),
    }
    host.answer = () => answers[JSON.parse(host.asked.at(-1).init.body).name]()
    const out = await runIngestion({ projectId: 'p1', files: Object.keys(answers).map((name) => coreFile(name, pdfOf([['x']]))) })
    expect(reasons(out)).toEqual([['odd.pdf', FILE_NOT_READ], ['script.pdf', null]])
    expect(out.files.map((f) => f.chunk_count > 0)).toEqual([false, true])
    expect(analysed().join('\n')).toContain('Mara climbs the stairs.')
  })

  it('the reader not loading is said in the reader\'s own words', async () => {
    readPdfText.mockImplementationOnce(async () => { throw new PdfTextError('reader', new TypeError('Failed to fetch dynamically imported module')) })
    const out = await runIngestion({ projectId: 'p1', files: [coreFile('brief.pdf', pdfOf([['x']])), text('script.txt', SCRIPT)] })
    expect(reasons(out)).toEqual([['brief.pdf', READER_NOT_LOADED], ['script.txt', null]])
  })

  it('a read the reader had to stop, and a PDF over its size limit, are each named with the reader\'s sentence, and the run goes on', async () => {
    // The first PDF's read is stopped by the reader's clock (a stand-in for that one call; the rest is the real reader).
    readPdfText.mockImplementationOnce(async () => { throw new PdfTextError('too_long', new Error('the read was stopped after 30000 ms')) })
    // The second is a File that says it is 100 MB and one byte (no test needs to hold one): the reader asks its size
    // before anything else and reads none of it. 🚨 What this shows is the READER reading nothing. It is not intake
    // sparing the memory: the wizard hands a file over as a data URL it has already read whole when the file was
    // chosen (views/intake/IntakePrepare.jsx; MEASURED by the review, 101 MiB: a string of 141 million characters,
    // then 1.4 s back to a Blob, and only then this refusal). A File is the shape that lets a test see the reader's
    // own part; OUTSTANDING F14-27 has the wizard's.
    const big = Object.assign(new File([pdfOf(SCRIPT_PAGES)], 'deck.pdf', { type: 'application/pdf' }), { is_core_definer: true })
    Object.defineProperty(big, 'size', { value: MAX_PDF_BYTES + 1 })
    const read = vi.spyOn(big, 'arrayBuffer')
    const out = await runIngestion({ projectId: 'p1', files: [coreFile('slow.pdf', pdfOf([['x']])), big, text('script.txt', SCRIPT)] })
    expect(reasons(out)).toEqual([['slow.pdf', TOO_LONG], ['deck.pdf', TOO_LARGE], ['script.txt', null]])
    expect(reader.given.at(-1)).toEqual([big])
    expect(read).not.toHaveBeenCalled()
    expect(analysed().join('\n')).toContain('Mara climbs the stairs.')
  })

  it('a Word or PowerPoint file that does not open says so; one that opens is read', async () => {
    const docx = await zipOf({
      '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      'word/document.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>INT. KITCHEN - DAY</w:t></w:r></w:p><w:p><w:r><w:t>A kettle boils.</w:t></w:r></w:p></w:body></w:document>',
    })
    const pptx = await zipOf({ 'ppt/slides/slide1.xml': '<p:sld><a:t>Opening titles over black</a:t></p:sld>' })
    const garbage = new TextEncoder().encode('this is not a zip file at all')
    const out = await runIngestion({
      projectId: 'p1',
      files: [
        coreFile('bad.docx', garbage, DOCX), coreFile('bad.pptx', garbage, PPTX), coreFile('good.docx', docx, DOCX), coreFile('good.pptx', pptx, PPTX),
        // Review round 1: a zip that opens but holds no slide is not a PowerPoint file (a Word file renamed, any other
        // zip), and was said to have no words in it. A real one whose slides are pictures only has none.
        coreFile('renamed.pptx', docx, PPTX),
        coreFile('other.pptx', await zipOf({ 'readme.txt': 'hello' }), PPTX),
        coreFile('pictures.pptx', await zipOf({ 'ppt/slides/slide1.xml': '<p:sld><p:pic/></p:sld>' }), PPTX),
        // Round 2: a real deck with no slide in it opens; it has no words.
        coreFile('no-slides.pptx', await zipOf({ 'ppt/presentation.xml': '<p:presentation/>' }), PPTX),
      ],
    })
    expect(reasons(out)).toEqual([
      ['bad.docx', WORD_FILE_NOT_OPENED],
      ['bad.pptx', POWERPOINT_NOT_OPENED],
      ['good.docx', null],
      ['good.pptx', null],
      ['renamed.pptx', POWERPOINT_NOT_OPENED],
      ['other.pptx', POWERPOINT_NOT_OPENED],
      ['pictures.pptx', NO_WORDS],
      ['no-slides.pptx', NO_WORDS],
    ])
    expect(analysed().join('\n')).toContain('A kettle boils.')
    expect(analysed().join('\n')).toContain('Opening titles over black')
  }, FIRST_LOAD_MS)

  it('a file whose bytes cannot be had is named with a fixed sentence, and no library\'s own message is shown', async () => {
    const ghost = (name) => ({ id: `id-${name}`, name, is_core_definer: true })
    const out = await runIngestion({ projectId: 'p1', files: [ghost('ghost.pdf'), ghost('ghost.xyz'), ghost('ghost.txt'), text('script.txt', SCRIPT)] })
    expect(reasons(out)).toEqual([['ghost.pdf', FILE_NOT_READ], ['ghost.xyz', FILE_NOT_READ], ['ghost.txt', FILE_NOT_READ], ['script.txt', null]])
  })

  it('tells the files so far as each is done: a copy each time, before any chunk is analysed', async () => {
    const told = []
    const out = await runIngestion({
      projectId: 'p1',
      files: [text('one.txt', SCRIPT), coreFile('locked.pdf', pdfOf([['Secret']], { password: true })), text('two.txt', SCRIPT)],
      onProgress: (p) => told.push({ ...p, aiCallsSoFar: ai.calls.length }),
    })
    const files = told.filter((p) => p.files)
    expect(files.map((p) => p.files.map((f) => f.unread_reason))).toEqual([[null], [null, LOCKED], [null, LOCKED, null]])
    // Each report is its own array (the provider keeps what it is told; a list that grew under it would never draw).
    expect(new Set(files.map((p) => p.files)).size).toBe(3)
    expect(files.at(-1).files).toEqual(out.files)
    // All three were told before the AI was asked anything, and before any chunk's progress.
    expect(files.map((p) => p.aiCallsSoFar)).toEqual([0, 0, 0])
    expect(told.findIndex((p) => 'chunksDone' in p)).toBeGreaterThan(told.lastIndexOf(files.at(-1)))
  }, FIRST_LOAD_MS)

  it('no core file gave any text: the run fails in words, after telling which, and the AI is never asked', async () => {
    const told = []
    const one = await runIngestion({
      projectId: 'p1', files: [coreFile('locked.pdf', pdfOf([['Secret']], { password: true }))], onProgress: (p) => told.push(p),
    }).then(() => null, (e) => e)
    expect(one).toBeInstanceOf(Error)
    // One file: its name and its sentence, as the toast's list says it. (A lead-in said it twice for the fixed
    // sentences: "ghost.xyz could not be read. This file could not be read." Review round 1.)
    expect(one.message).toBe(`locked.pdf: ${LOCKED}`)
    expect(told).toEqual([{ files: [{ file_id: 'id-locked.pdf', file_name: 'locked.pdf', document_kind: 'treatment', chunk_count: 0, unread_reason: LOCKED }] }])
    const ghost = await runIngestion({ projectId: 'p1', files: [{ id: 'id-ghost.xyz', name: 'ghost.xyz', is_core_definer: true }] }).then(() => null, (e) => e)
    expect(ghost.message).toBe('ghost.xyz: This file could not be read.')

    const several = await runIngestion({
      projectId: 'p1', files: [coreFile('locked.pdf', pdfOf([['Secret']], { password: true })), coreFile('scan.pdf', pdfOf([[]])), text('empty.md', '')],
    }).then(() => null, (e) => e)
    expect(several.message).toBe('None of the 3 files could be read, so there is nothing to break down.')
    expect(ai.calls).toEqual([])
  }, FIRST_LOAD_MS)

  it('a file that could not be read is already told when the AI then fails for every chunk', async () => {
    vi.useFakeTimers()
    try {
      ai.fail = 'ai_not_configured'
      const told = []
      const run = runIngestion({
        projectId: 'p1', files: [text('script.txt', SCRIPT), { id: 'id-ghost.pdf', name: 'ghost.pdf', is_core_definer: true }], onProgress: (p) => told.push(p),
      }).then(() => null, (e) => e)
      await vi.runAllTimersAsync()
      const err = await run
      expect(err.message).toBe('AI analysis failed for every chunk — ai_not_configured')
      expect(told.filter((p) => p.files).at(-1).files.map((f) => [f.file_name, f.unread_reason])).toEqual([['script.txt', null], ['ghost.pdf', FILE_NOT_READ]])
    } finally {
      vi.useRealTimers()
    }
  })

  it('after a cancel nothing more is told', async () => {
    host.desktop = true
    const controller = new AbortController()
    // The run is cancelled while its first file is being read.
    host.answer = () => { controller.abort(); return new Response(JSON.stringify({ text: SCRIPT_TEXT, numPages: 2 }), { status: 200 }) }
    const told = []
    const err = await runIngestion({
      projectId: 'p1', files: [coreFile('one.pdf', pdfOf([['x']])), coreFile('two.pdf', pdfOf([['x']]))], signal: controller.signal, onProgress: (p) => told.push(p),
    }).then(() => null, (e) => e)
    expect(err.message).toBe('aborted')
    expect(told).toEqual([])
    expect(host.asked).toHaveLength(1)
  })

  it('a file with no text is never put to the classifier; a file with text whose kind is not plain still is', async () => {
    ai.kind = 'brief'
    const out = await runIngestion({
      projectId: 'p1', files: [coreFile('plain.pdf', pdfOf([['Hello there, this is a document.']])), coreFile('scan.pdf', pdfOf([[]]))],
    })
    expect(classified()).toHaveLength(1)
    expect(classified()[0].messages[0].content).toContain('Hello there')
    expect(out.files.map((f) => [f.file_name, f.document_kind, f.unread_reason])).toEqual([
      ['plain.pdf', 'brief', null],
      // Its extension's hint, as the classifier's fallback has always been.
      ['scan.pdf', 'treatment', NO_WORDS_IN_PDF],
    ])
  }, FIRST_LOAD_MS)
})
