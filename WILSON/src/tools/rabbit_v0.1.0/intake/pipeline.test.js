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
// The AI is a stand-in (cloud/aiProxy's callAI): it answers the classifier
// with a kind and each chunk with one phase named after the call, so a test
// can see which words were sent and that the breakdown was built from them.
// The PDFs are built here (src/lib/testPdf.js) and handed over as the wizard
// hands a file over: a descriptor holding a base64 data URL. The package's
// Node build stands in for its browser build, as in
// src/lib/pdfTextBrowser.test.js; FIRST_LOAD_MS for the same reason as there.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { pdfOf } from '../../../lib/testPdf.js'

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
// The real reader, watched. The bytes it is handed are copied as they arrive: the reader consumes them (the array is
// empty once it has read), so the call's own argument says nothing afterwards.
const reader = vi.hoisted(() => ({ given: [] }))
vi.mock('../../../lib/pdfTextBrowser.js', async (importOriginal) => {
  const real = await importOriginal()
  return { ...real, readPdfText: vi.fn((bytes) => { reader.given.push(Uint8Array.from(bytes)); return real.readPdfText(bytes) }) }
})

const { runIngestion } = await import('./pipeline.js')
const { readPdfText } = await import('../../../lib/pdfTextBrowser.js')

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
    // Read by the browser's reader, from the file's own bytes; no route was asked (there is none).
    expect(readPdfText).toHaveBeenCalledTimes(1)
    expect(reader.given[0]).toBeInstanceOf(Uint8Array)
    expect(Buffer.from(reader.given[0]).equals(Buffer.from(bytes))).toBe(true)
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
