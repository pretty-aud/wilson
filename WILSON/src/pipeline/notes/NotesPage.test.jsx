/** @vitest-environment jsdom */
// =============================================================================
// NotesPage.test.jsx — one notes page, read and written (build 5): it saves
// after 1.2 seconds without typing and on leaving the box; two writers never
// overwrite each other (a save from a stale revision merges and tries again,
// and neither text is lost); a failed save keeps the text, says "Not saved"
// and offers Try again; Escape saves and never throws typing away; what was
// typed and not saved survives the panel closing. Over the in-memory store,
// which saves only at the right revision, as the database's note_save does.
// =============================================================================

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent, act } from '@testing-library/react'
import { NotesPage } from './NotesPage'
import { __resetNotesDrafts, SAVE_DELAY_MS } from './useNotesPage'
import { createMemoryNotesApi } from './memoryNotesApi'

const P = '11111111-1111-4111-8111-111111111111'

function mountPage(store, props = {}) {
  const { api } = store
  return render(
    <NotesPage
      key="p"
      pageKey={`test:${P}:shared`}
      load={() => api.readPage({ page: 'project', id: P, kind: 'shared' })}
      save={(baseRevision, body) => api.savePage({ page: 'project', id: P, kind: 'shared', baseRevision, body })}
      label="Notes"
      nameOf={(id) => ({ 'u-me': 'Sam', 'u-lee': 'Lee' }[id] || null)}
      {...props}
    />,
  )
}
const box = () => screen.getByRole('textbox', { name: 'Notes' })
const type = (text) => fireEvent.change(box(), { target: { value: text } })
const saves = (store) => store.calls.filter((c) => c[0] === 'savePage')

beforeEach(() => { __resetNotesDrafts() })
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('NotesPage — reading and writing one page', () => {
  it('an empty page opens ready to write, with "Write here"', async () => {
    const store = createMemoryNotesApi()
    mountPage(store)
    await waitFor(() => expect(box()).toBeTruthy())
    expect(box().getAttribute('placeholder')).toBe('Write here')
  })

  it('a page with words reads as markdown, with Edit; Edit opens the box', async () => {
    const store = createMemoryNotesApi()
    store.otherSaves('project', P, 'shared', '# Zenith\n\n- kickoff **Monday**')
    mountPage(store)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Zenith' })).toBeTruthy())
    expect(screen.getByText('Monday').tagName).toBe('STRONG')
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByText(/^Saved by Lee, /)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(box().value).toBe('# Zenith\n\n- kickoff **Monday**')
  })

  it('a picture in a page is drawn as its link, never loaded', async () => {
    const store = createMemoryNotesApi()
    store.otherSaves('project', P, 'shared', 'Mood board: ![the reference still](https://example.com/still.png)')
    const { container } = mountPage(store)
    await waitFor(() => expect(screen.getByText('the reference still')).toBeTruthy())
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByText('the reference still').closest('a').getAttribute('href')).toBe('https://example.com/still.png')
  })

  it('saves 1.2 seconds after the last key, not before, and says so', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const store = createMemoryNotesApi()
    mountPage(store)
    await waitFor(() => expect(box()).toBeTruthy())
    type('Billboard wants the cut by Friday')
    expect(screen.getByText('Not saved yet')).toBeTruthy()
    await act(async () => { vi.advanceTimersByTime(SAVE_DELAY_MS - 100) })
    expect(saves(store)).toHaveLength(0)
    await act(async () => { vi.advanceTimersByTime(200) })
    await waitFor(() => expect(saves(store)).toHaveLength(1))
    expect(saves(store)[0]).toEqual(['savePage', 'project', P, 'shared', 0, 'Billboard wants the cut by Friday'])
    await waitFor(() => expect(screen.getByText(/^Saved by Sam, /)).toBeTruthy())
    expect(store.pageText('project', P, 'shared')).toBe('Billboard wants the cut by Friday')
  })

  it('leaving the box saves at once', async () => {
    const store = createMemoryNotesApi()
    mountPage(store)
    await waitFor(() => expect(box()).toBeTruthy())
    type('Acme: call back on Tuesday')
    fireEvent.blur(box())
    await waitFor(() => expect(store.pageText('project', P, 'shared')).toBe('Acme: call back on Tuesday'))
  })

  it('two writers: a save from a stale revision merges with the newer page and saves again; neither text is lost', async () => {
    const store = createMemoryNotesApi()
    store.otherSaves('project', P, 'shared', 'Billboard: kickoff call went well.')
    mountPage(store)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    // Lee saves while Sam types.
    store.otherSaves('project', P, 'shared', 'Billboard: kickoff call went well.\n\nLee: invoice 2 goes out on the 15th.')
    type('Billboard: kickoff call went well.\n\nSam: they want the cut by Friday.')
    fireEvent.blur(box())
    await waitFor(() => expect(screen.getByText(/^Saved by Sam, /)).toBeTruthy())
    const page = store.pageText('project', P, 'shared')
    expect(page).toContain('Lee: invoice 2 goes out on the 15th.')
    expect(page).toContain('Sam: they want the cut by Friday.')
    expect(box().value).toBe(page)
    // The refused save, then the merged one on top of Lee's revision.
    expect(saves(store).map((c) => c[4])).toEqual([1, 2])
  })

  it('CONTROL: without the merge a stale save is refused and only the newer page remains (the store is strict)', async () => {
    const store = createMemoryNotesApi()
    store.otherSaves('project', P, 'shared', 'one')
    store.otherSaves('project', P, 'shared', 'two')
    const res = await store.api.savePage({ page: 'project', id: P, kind: 'shared', baseRevision: 1, body: 'mine' })
    expect(res.saved).toBe(false)
    expect(store.pageText('project', P, 'shared')).toBe('two')
  })

  it('a failed save keeps the text, says "Not saved" with what failed, and Try again saves it', async () => {
    const store = createMemoryNotesApi()
    let fail = true
    const save = vi.fn(async (rev, body) => {
      if (fail) throw new Error('Could not reach the database, so the request was not sent.')
      return store.api.savePage({ page: 'project', id: P, kind: 'shared', baseRevision: rev, body })
    })
    mountPage(store, { save })
    await waitFor(() => expect(box()).toBeTruthy())
    type('Zenith: budget agreed')
    fireEvent.blur(box())
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Not saved: Could not reach the database'))
    expect(box().value).toBe('Zenith: budget agreed')
    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(store.pageText('project', P, 'shared')).toBe('Zenith: budget agreed'))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('Escape saves and closes the box; it never puts back the text the box had when focused', async () => {
    const store = createMemoryNotesApi()
    store.otherSaves('project', P, 'shared', 'first line')
    mountPage(store)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.focus(box())
    type('first line\nsecond line')
    fireEvent.keyDown(box(), { key: 'Escape' })
    await waitFor(() => expect(store.pageText('project', P, 'shared')).toBe('first line\nsecond line'))
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByText(/second line/)).toBeTruthy()
  })

  it('what was typed and not saved survives the page closing, and is saved when it opens again', async () => {
    const store = createMemoryNotesApi()
    let fail = true
    const save = (rev, body) => (fail
      ? Promise.reject(new Error('offline'))
      : store.api.savePage({ page: 'project', id: P, kind: 'shared', baseRevision: rev, body }))
    const first = mountPage(store, { save })
    await waitFor(() => expect(box()).toBeTruthy())
    type('Acme: send the deck')
    first.unmount()
    await new Promise((r) => setTimeout(r, 10))
    fail = false
    mountPage(store, { save })
    await waitFor(() => expect(store.pageText('project', P, 'shared')).toBe('Acme: send the deck'))
  })

  it('someone saved elsewhere (a live event): the page reads itself again, quietly, when nothing here is unsaved', async () => {
    const store = createMemoryNotesApi()
    store.otherSaves('project', P, 'shared', 'Billboard: first')
    const view = mountPage(store, { live: 0 })
    await waitFor(() => expect(screen.getByText('Billboard: first')).toBeTruthy())
    store.otherSaves('project', P, 'shared', 'Billboard: first\n\nLee: second')
    view.rerender(
      <NotesPage key="p" pageKey={`test:${P}:shared`} live={1} label="Notes"
        load={() => store.api.readPage({ page: 'project', id: P, kind: 'shared' })}
        save={(baseRevision, body) => store.api.savePage({ page: 'project', id: P, kind: 'shared', baseRevision, body })} />,
    )
    await waitFor(() => expect(screen.getByText('Lee: second')).toBeTruthy())
  })

  it('…but never over text typed here and not yet saved: the next save merges instead', async () => {
    const store = createMemoryNotesApi()
    store.otherSaves('project', P, 'shared', 'base')
    const props = {
      pageKey: `test:${P}:shared`, label: 'Notes',
      load: () => store.api.readPage({ page: 'project', id: P, kind: 'shared' }),
      save: (baseRevision, body) => store.api.savePage({ page: 'project', id: P, kind: 'shared', baseRevision, body }),
    }
    const view = render(<NotesPage key="p" live={0} {...props} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    type('base\nmine')
    store.otherSaves('project', P, 'shared', 'base\ntheirs')
    view.rerender(<NotesPage key="p" live={1} {...props} />)
    await new Promise((r) => setTimeout(r, 20))
    expect(box().value).toBe('base\nmine')
    fireEvent.blur(box())
    await waitFor(() => expect(store.pageText('project', P, 'shared')).toBe('base\ntheirs\nmine'))
  })

  it('each key starts the 1.2 seconds again: one save, of the last words', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const store = createMemoryNotesApi()
    mountPage(store)
    await waitFor(() => expect(box()).toBeTruthy())
    type('A')
    await act(async () => { vi.advanceTimersByTime(1000) })
    type('Ac')
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(saves(store)).toHaveLength(0)
    await act(async () => { vi.advanceTimersByTime(300) })
    await waitFor(() => expect(saves(store)).toHaveLength(1))
    expect(saves(store)[0][5]).toBe('Ac')
  })

  it('closing the panel saves what was typed, without opening it again', async () => {
    const store = createMemoryNotesApi()
    const view = mountPage(store)
    await waitFor(() => expect(box()).toBeTruthy())
    type('Zenith: grade on Monday')
    view.unmount()
    await waitFor(() => expect(store.pageText('project', P, 'shared')).toBe('Zenith: grade on Monday'))
  })

  it('a save that came back without its text keeps the words that were sent, never empty ones', async () => {
    const store = createMemoryNotesApi()
    const save = async (baseRevision, body) => {
      const res = await store.api.savePage({ page: 'project', id: P, kind: 'shared', baseRevision, body })
      return { saved: res.saved, revision: res.revision, updatedAt: res.updatedAt, updatedBy: res.updatedBy, body: null }
    }
    mountPage(store, { save })
    await waitFor(() => expect(box()).toBeTruthy())
    type('Billboard: deck sent')
    fireEvent.blur(box())
    await waitFor(() => expect(store.pageText('project', P, 'shared')).toBe('Billboard: deck sent'))
    await waitFor(() => expect(screen.getByText(/^Saved by/)).toBeTruthy())
    expect(box().value).toBe('Billboard: deck sent')
  })
})

// Saves the test answers itself, in the order it chooses (Reviewer A's timings).
function heldSaves(store) {
  const held = []
  const save = (baseRevision, body) => new Promise((resolve, reject) => {
    held.push({
      baseRevision, body, reject,
      answer: async () => resolve(await store.api.savePage({ page: 'project', id: P, kind: 'shared', baseRevision, body })),
    })
  })
  return { held, save }
}

describe('NotesPage — one save loop per page, whatever the timing', () => {
  it('words typed while a save is out wait the 1.2 seconds again: no second save at once', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const store = createMemoryNotesApi()
    const { held, save } = heldSaves(store)
    mountPage(store, { save })
    await waitFor(() => expect(box()).toBeTruthy())
    type('hello')
    fireEvent.blur(box())
    await waitFor(() => expect(held).toHaveLength(1))
    type('hello world')
    await act(async () => { await held[0].answer() })
    await act(async () => { vi.advanceTimersByTime(200) })
    expect(held).toHaveLength(1)
    await act(async () => { vi.advanceTimersByTime(SAVE_DELAY_MS) })
    await waitFor(() => expect(held).toHaveLength(2))
    expect([held[1].baseRevision, held[1].body]).toEqual([1, 'hello world'])
    await act(async () => { await held[1].answer() })
    expect(store.pageText('project', P, 'shared')).toBe('hello world')
  })

  it('a panel opened again while its save is out shows those words and starts no second save: stored once', async () => {
    const store = createMemoryNotesApi()
    const { held, save } = heldSaves(store)
    const first = mountPage(store, { save })
    await waitFor(() => expect(box()).toBeTruthy())
    type('hello world')
    fireEvent.blur(box())
    await waitFor(() => expect(held).toHaveLength(1))
    first.unmount()
    mountPage(store, { save })
    await waitFor(() => expect(screen.getByText('hello world')).toBeTruthy())
    expect(held).toHaveLength(1)
    await act(async () => { await held[0].answer() })
    await waitFor(() => expect(screen.getByText(/^Saved by/)).toBeTruthy())
    expect(held).toHaveLength(1)
    expect(store.pageText('project', P, 'shared')).toBe('hello world')
  })

  it('a save stored but whose answer was lost is this window\'s own: taken as the base, not merged in twice', async () => {
    const store = createMemoryNotesApi()
    store.otherSaves('project', P, 'shared', 'a\nb', 'u-me')
    let lose = true
    const save = async (baseRevision, body) => {
      const res = await store.api.savePage({ page: 'project', id: P, kind: 'shared', baseRevision, body })
      if (lose) { lose = false; throw new Error('Could not reach the database, so the answer was lost.') }
      return res
    }
    mountPage(store, { save })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    type('a\nb\nc')
    fireEvent.blur(box())
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Not saved'))
    expect(store.pageText('project', P, 'shared')).toBe('a\nb\nc')
    type('a\nb\nc d')
    fireEvent.blur(box())
    await waitFor(() => expect(store.pageText('project', P, 'shared')).toBe('a\nb\nc d'))
    expect(box().value).toBe('a\nb\nc d')
  })

  it('a lost save someone then saved on top of: their page is merged from ours, our lines never twice', async () => {
    const store = createMemoryNotesApi()
    store.otherSaves('project', P, 'shared', 'Billboard', 'u-me')
    let lose = true
    const save = async (baseRevision, body) => {
      const res = await store.api.savePage({ page: 'project', id: P, kind: 'shared', baseRevision, body })
      if (lose) { lose = false; throw new Error('Could not reach the database, so the answer was lost.') }
      return res
    }
    mountPage(store, { save })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    type('Billboard\nSam: deck sent\nSam: budget 80k')
    fireEvent.blur(box())
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Not saved'))
    store.otherSaves('project', P, 'shared', 'Billboard\nSam: deck sent\nSam: budget 80k\nLee: invoice out', 'u-lee')
    type('Billboard\nSam: deck sent\nSam: budget 85k')
    fireEvent.blur(box())
    await waitFor(() => expect(store.pageText('project', P, 'shared')).toBe('Billboard\nSam: deck sent\nSam: budget 85k\nLee: invoice out'))
  })

  it('the last key\'s 1.2 seconds ran out while a save was out: the next save goes with the answer, not 1.2 seconds later', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const store = createMemoryNotesApi()
    const { held, save } = heldSaves(store)
    mountPage(store, { save })
    await waitFor(() => expect(box()).toBeTruthy())
    type('hello')
    fireEvent.blur(box())
    await waitFor(() => expect(held).toHaveLength(1))
    type('hello world')
    await act(async () => { vi.advanceTimersByTime(SAVE_DELAY_MS + 300) })
    expect(held).toHaveLength(1)
    await act(async () => { await held[0].answer() })
    await waitFor(() => expect(held).toHaveLength(2), { timeout: 300 })
    expect([held[1].baseRevision, held[1].body]).toEqual([1, 'hello world'])
  })

  it('two views of one page: the one written in keeps its caret through a newer page', async () => {
    const store = createMemoryNotesApi()
    store.otherSaves('project', P, 'shared', 'one\ntwo')
    const props = { pageKey: `test:${P}:shared`, label: 'Notes',
      load: () => store.api.readPage({ page: 'project', id: P, kind: 'shared' }),
      save: (baseRevision, body) => store.api.savePage({ page: 'project', id: P, kind: 'shared', baseRevision, body }) }
    const view = render(<><NotesPage key="a" live={0} {...props} /><NotesPage key="b" live={0} {...props} /></>)
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(2))
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0])
    const area = await screen.findByRole('textbox', { name: 'Notes' })
    area.focus()
    area.setSelectionRange(3, 3)
    store.otherSaves('project', P, 'shared', 'zero\none\ntwo')
    view.rerender(<><NotesPage key="a" live={1} {...props} /><NotesPage key="b" live={1} {...props} /></>)
    await waitFor(() => expect(area.value).toBe('zero\none\ntwo'))
    expect(area.selectionStart).toBe(8)
  })

  it('a second view opening on a page already open: the first is never blanked while it reads', async () => {
    const store = createMemoryNotesApi()
    store.otherSaves('project', P, 'shared', 'one')
    let hold = false
    const reads = []
    const props = { pageKey: `test:${P}:shared`, label: 'Notes',
      load: () => (hold ? new Promise((resolve) => reads.push(resolve)) : store.api.readPage({ page: 'project', id: P, kind: 'shared' })),
      save: (baseRevision, body) => store.api.savePage({ page: 'project', id: P, kind: 'shared', baseRevision, body }) }
    const view = render(<NotesPage key="a" {...props} />)
    await waitFor(() => expect(screen.getByText('one')).toBeTruthy())
    hold = true
    view.rerender(<><NotesPage key="a" {...props} /><NotesPage key="b" {...props} /></>)
    await waitFor(() => expect(reads).toHaveLength(1))
    await waitFor(() => expect(screen.getAllByText('one')).toHaveLength(2))
  })

  it('another page under the same view: its own session; one page\'s words are never saved into the other', async () => {
    const P2 = '55555555-5555-4555-8555-555555555555'
    const store = createMemoryNotesApi()
    store.otherSaves('project', P, 'shared', 'first page')
    store.otherSaves('project', P2, 'shared', 'second page')
    const props = (id) => ({ pageKey: `test:${id}:shared`, label: 'Notes',
      load: () => store.api.readPage({ page: 'project', id, kind: 'shared' }),
      save: (baseRevision, body) => store.api.savePage({ page: 'project', id, kind: 'shared', baseRevision, body }) })
    const view = render(<NotesPage key="same" {...props(P)} />)
    await waitFor(() => expect(screen.getByText('first page')).toBeTruthy())
    view.rerender(<NotesPage key="same" {...props(P2)} />)
    await waitFor(() => expect(screen.getByText('second page')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    type('second page, changed')
    view.rerender(<NotesPage key="same" {...props(P)} />)
    await waitFor(() => expect(store.pageText('project', P2, 'shared')).toBe('second page, changed'))
    await new Promise((r) => setTimeout(r, 30))
    expect(store.pageText('project', P, 'shared')).toBe('first page')
  })

  it('a live read that comes back after a save is older, and is not taken', async () => {
    const store = createMemoryNotesApi()
    store.otherSaves('project', P, 'shared', 'a')
    let holdReads = false
    const reads = []
    const load = () => (holdReads
      ? new Promise((resolve) => reads.push(resolve))
      : store.api.readPage({ page: 'project', id: P, kind: 'shared' }))
    const props = { pageKey: `test:${P}:shared`, label: 'Notes', load,
      save: (baseRevision, body) => store.api.savePage({ page: 'project', id: P, kind: 'shared', baseRevision, body }) }
    const view = render(<NotesPage key="p" live={0} {...props} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy())
    holdReads = true
    view.rerender(<NotesPage key="p" live={1} {...props} />)
    await waitFor(() => expect(reads).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    type('ab')
    fireEvent.blur(box())
    await waitFor(() => expect(store.pageText('project', P, 'shared')).toBe('ab'))
    await act(async () => { reads[0]({ id: null, body: 'a', revision: 1, updatedAt: null, updatedBy: null }) })
    expect(box().value).toBe('ab')
  })

  it('two live reads answered out of order: the newer page stays, the older one is not taken', async () => {
    const store = createMemoryNotesApi()
    store.otherSaves('project', P, 'shared', 'one')
    let holdReads = false
    const reads = []
    const load = () => (holdReads
      ? new Promise((resolve) => reads.push(resolve))
      : store.api.readPage({ page: 'project', id: P, kind: 'shared' }))
    const props = { pageKey: `test:${P}:shared`, label: 'Notes', load,
      save: (baseRevision, body) => store.api.savePage({ page: 'project', id: P, kind: 'shared', baseRevision, body }) }
    const view = render(<NotesPage key="p" live={0} {...props} />)
    await waitFor(() => expect(screen.getByText('one')).toBeTruthy())
    holdReads = true
    view.rerender(<NotesPage key="p" live={1} {...props} />)
    view.rerender(<NotesPage key="p" live={2} {...props} />)
    await waitFor(() => expect(reads).toHaveLength(2))
    await act(async () => { reads[1]({ id: null, body: 'three', revision: 3, updatedAt: null, updatedBy: null }) })
    await waitFor(() => expect(screen.getByText('three')).toBeTruthy())
    await act(async () => { reads[0]({ id: null, body: 'two', revision: 2, updatedAt: null, updatedBy: null }) })
    expect(screen.queryByText('two')).toBeNull()
    expect(screen.getByText('three')).toBeTruthy()
  })

  it('a page written with \\r\\n merges line by line, not as a whole new page', async () => {
    const store = createMemoryNotesApi()
    store.otherSaves('project', P, 'shared', 'Billboard\r\nkickoff Monday\r\nbudget 80k\r\nwrap party')
    mountPage(store)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    store.otherSaves('project', P, 'shared', 'Billboard\r\nkickoff Monday\r\nbudget 90k (Lee)\r\nwrap party')
    type(`${box().value}\nSam: venue booked`)
    fireEvent.blur(box())
    await waitFor(() => expect(store.pageText('project', P, 'shared')).toBe('Billboard\nkickoff Monday\nbudget 90k (Lee)\nwrap party\nSam: venue booked'))
  })
})

describe('NotesPage — read only and absent', () => {
  it('read only: no Edit and no box; an empty page says what it is', async () => {
    const store = createMemoryNotesApi()
    mountPage(store, { canWrite: false, save: null, emptyTitle: 'The assistant has not written anything yet.', label: 'AI memory' })
    await waitFor(() => expect(screen.getByText('The assistant has not written anything yet.')).toBeTruthy())
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
  })

  it('a database without the notes pages says so, and offers no box to type into', async () => {
    const load = async () => { throw Object.assign(new Error('Notes are not on this server yet.'), { absent: true }) }
    render(<NotesPage pageKey="absent" load={load} save={async () => ({})} label="Notes" />)
    await waitFor(() => expect(screen.getByText('Notes are not on this server yet.')).toBeTruthy())
    expect(screen.queryByRole('textbox')).toBeNull()
  })
})
