/** @vitest-environment jsdom */
// =============================================================================
// IngestionToast.test.jsx — the intake toast names every core file intake got
// no text from, each with why (F14, 2026-11-30; OUTSTANDING F13-02).
//
// The pipeline keeps the reason on each file's result (`unread_reason`:
// intake/pipeline.js, pinned by intake/pipeline.test.js) and tells the files
// so far as each is done; the toast shows them in a kit Banner between its
// header and its body. What this pins: the count, each file's name and its
// sentence as it is, for every sentence intake can give; in each phase
// (running, ready, failed); from the files told so far, or from a finished
// run's result when no list was told; nothing at all when every file was
// read, or when the run carries no list (the toast as it was).
//
// A file of its own because the toast had no test of what it says: its one
// other mount (views/rabbitScenesRender.test.jsx, R1-01) pins its layer, and
// state/volatileState.rerender.test.jsx counts what a tick of a clean run
// draws (eight components: no Banner, which this file's last cases hold too).
// =============================================================================
import { describe, it, expect, vi, afterEach } from 'vitest'
import React from 'react'
import { render, screen, cleanup, within } from '@testing-library/react'

const rabbit = vi.hoisted(() => ({ current: null }))
vi.mock('../state/RabbitProvider', () => ({ useRabbit: () => rabbit.current }))
// The pipeline is imported for its sentences only; its AI seam would start the sign-in client.
vi.mock('../../../cloud/aiProxy', () => ({ callAI: vi.fn() }))

const { default: IngestionToast } = await import('./IngestionToast')
const pipeline = await import('../intake/pipeline')
const reader = await import('../../../lib/pdfTextBrowser.js')
const { NO_WORDS_IN_PDF, NO_WORDS, WORD_FILE_NOT_OPENED, POWERPOINT_NOT_OPENED, FILE_NOT_READ, pdfNotReadByRoute } = pipeline
const { NOT_A_PDF, LOCKED, READER_NOT_LOADED, UNREADABLE, TOO_LARGE, TOO_LONG } = reader

// A spy on the console is put back whatever the case did, so a failed case never mutes the ones after it.
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const file = (name, unread_reason = null, more = {}) => ({ file_id: `id-${name}`, file_name: name, document_kind: 'treatment', chunk_count: unread_reason ? 0 : 2, unread_reason, ...more })
const mount = (ingestionRun) => {
  rabbit.current = { ingestionRun, cancelBackgroundIngestion: vi.fn(), dismissBackgroundIngestion: vi.fn() }
  return render(<IngestionToast />)
}
const banner = () => document.querySelector('[data-unread-files]')
// The lines under the count: one a file, "name: sentence".
const lines = () => [...banner().querySelectorAll('.break-words')].map((el) => el.textContent)

describe('the intake toast names the files it could not read', () => {
  it('while the run is going: the count, the file\'s name and its sentence, and the run\'s own line beside it', () => {
    mount({ phase: 'running', chunksDone: 0, chunksTotal: 0, lastLabel: '', fileCount: 2, error: null, result: null, files: [file('script.pdf'), file('locked.pdf', LOCKED)] })
    expect(screen.getByText('Breaking down…')).toBeTruthy()
    expect(within(banner()).getByText('1 file could not be read')).toBeTruthy()
    expect(lines()).toEqual([`locked.pdf: ${LOCKED}`])
    // The file that was read is not named.
    expect(banner().textContent).not.toContain('script.pdf')
    // The kit Banner in its warning tone, which a screen reader is told of; the run's line is still there.
    expect(banner().className).toMatch(/(?:^|\s)ui-banner(?:\s|$)/)
    expect(banner().getAttribute('data-tone')).toBe('warning')
    expect(banner().getAttribute('role')).toBe('alert')
    // Told of what changed, not the whole list again each time a file is added (an alert is atomic unless told).
    expect(banner().getAttribute('aria-atomic')).toBe('false')
    // The count is one piece of text, atomic by itself: when it changes, the whole line has, not its one digit.
    const count = banner().querySelector('[data-unread-count]')
    expect(count.getAttribute('aria-atomic')).toBe('true')
    expect(count.childNodes).toHaveLength(1)
    expect(count.firstChild.nodeType).toBe(3)
    expect(count.firstChild.nodeValue).toBe('1 file could not be read')
    expect(screen.getByText('Extracting 2 files…')).toBeTruthy()
  })

  it('no wider than the window allows, down to a 320 px window (the Banner\'s sentences widen the toast to its full width)', () => {
    mount({ phase: 'running', chunksDone: 0, chunksTotal: 0, fileCount: 1, files: [file('locked.pdf', LOCKED)] })
    const root = banner().parentElement
    expect(root.className).toMatch(/(?:^|\s)fixed(?:\s|$)/)
    // 360 px or the window less its two 16 px margins, whichever is less (jsdom writes the sum its own way round).
    const max = root.style.maxWidth
    expect(max).toMatch(/^min\(360px, /)
    expect(max).toContain('100vw')
    expect(max).toContain('32px')
    expect(root.style.minWidth).toBe('300px')
  })

  it('shows every sentence intake can give, as it is', () => {
    const all = [
      ['renamed.pdf', NOT_A_PDF], ['locked.pdf', LOCKED], ['scan.pdf', NO_WORDS_IN_PDF], ['empty.txt', NO_WORDS],
      ['route.pdf', pdfNotReadByRoute(500)], ['offline.pdf', READER_NOT_LOADED], ['broken.pdf', UNREADABLE],
      ['deck.pdf', TOO_LARGE], ['slow.pdf', TOO_LONG],
      ['bad.docx', WORD_FILE_NOT_OPENED], ['bad.pptx', POWERPOINT_NOT_OPENED], ['ghost.xyz', FILE_NOT_READ],
    ]
    mount({ phase: 'running', chunksDone: 1, chunksTotal: 4, lastLabel: 'Scene 2', fileCount: 13, error: null, result: null, files: [file('read.txt'), ...all.map(([n, why]) => file(n, why))] })
    expect(within(banner()).getByText('12 files could not be read')).toBeTruthy()
    expect(lines()).toEqual(all.map(([n, why]) => `${n}: ${why}`))
    // Twelve sentences, none of them empty and no two the same: a reason that lost its words would show here.
    expect(new Set(all.map(([, why]) => why)).size).toBe(12)
    for (const [, why] of all) expect(why).toMatch(/^[A-Z].+\.$/)
    // And the list above is every sentence there is: each one the pipeline and the reader export as a string, and
    // the route's by its function. A sentence added to either must be added here, or this fails.
    const exported = (module) => Object.values(module).filter((v) => typeof v === 'string')
    expect([...exported(pipeline), ...exported(reader), pdfNotReadByRoute(500)].sort()).toEqual(all.map(([, why]) => why).sort())
  })

  it('when the breakdown is ready: still named, above "Review breakdown"', () => {
    mount({ phase: 'done', chunksDone: 3, chunksTotal: 3, lastLabel: '', fileCount: 2, error: null, result: { files: [file('script.pdf'), file('scan.pdf', NO_WORDS_IN_PDF)] }, files: [file('script.pdf'), file('scan.pdf', NO_WORDS_IN_PDF)] })
    expect(screen.getByText('Breakdown ready')).toBeTruthy()
    expect(lines()).toEqual([`scan.pdf: ${NO_WORDS_IN_PDF}`])
    expect(screen.getByRole('button', { name: /Review breakdown/ })).toBeTruthy()
  })

  it('from a finished run\'s result when no list was told (a run from before the list, or one mounted late)', () => {
    mount({ phase: 'done', chunksDone: 3, chunksTotal: 3, fileCount: 2, result: { files: [file('script.pdf'), file('locked.pdf', LOCKED)] } })
    expect(lines()).toEqual([`locked.pdf: ${LOCKED}`])
  })

  it('when the run failed because none could be read: the failure\'s words, and each file with why', () => {
    const error = 'None of the 2 files could be read, so there is nothing to break down.'
    mount({ phase: 'error', chunksDone: 0, chunksTotal: 0, fileCount: 2, error, result: null, files: [file('locked.pdf', LOCKED), file('renamed.pdf', NOT_A_PDF)] })
    expect(screen.getByText('Breakdown failed')).toBeTruthy()
    expect(screen.getByText(error)).toBeTruthy()
    expect(within(banner()).getByText('2 files could not be read')).toBeTruthy()
    expect(lines()).toEqual([`locked.pdf: ${LOCKED}`, `renamed.pdf: ${NOT_A_PDF}`])
  })

  it('two files of one name are both named, each a line of its own to React (no key said twice)', () => {
    // React says a repeated key on the console and goes on, so the lines alone would not show it.
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    mount({ phase: 'running', chunksDone: 0, chunksTotal: 0, fileCount: 2, files: [file('brief.pdf', LOCKED, { file_id: null }), file('brief.pdf', NOT_A_PDF, { file_id: null })] })
    expect(lines()).toEqual([`brief.pdf: ${LOCKED}`, `brief.pdf: ${NOT_A_PDF}`])
    expect(said).not.toHaveBeenCalled()
  })
})

describe('a run that read everything draws what it drew before', () => {
  it('no Banner when every file was read', () => {
    mount({ phase: 'done', chunksDone: 3, chunksTotal: 3, fileCount: 2, result: { files: [file('a.txt'), file('b.pdf')] }, files: [file('a.txt'), file('b.pdf')] })
    expect(screen.getByText('Breakdown ready')).toBeTruthy()
    expect(banner()).toBeNull()
    expect(document.querySelector('.ui-banner')).toBeNull()
  })

  it('no Banner, and no throw, when the run carries no list and no result', () => {
    for (const run of [
      { phase: 'done', chunksDone: 3, chunksTotal: 3, fileCount: 1 },
      { phase: 'running', chunksDone: 0, chunksTotal: 0, fileCount: 1, result: null },
      { phase: 'error', error: 'Cancelled.', result: null, files: [] },
    ]) {
      mount(run)
      expect(document.querySelector('.ui-banner')).toBeNull()
      cleanup()
    }
  })
})
