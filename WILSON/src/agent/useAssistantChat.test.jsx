/** @vitest-environment jsdom */
// The pet's conversation with the assistant, against a fake server and a fake
// bucket: what a turn's request carries (references, never a file), what is
// refused before it is sent, Undo as one call, the answer that arrives after
// its asker has gone, and what the screen is told. No model is called.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, act, waitFor, cleanup } from '@testing-library/react'

vi.mock('../cloud/edgeFunctions', () => ({ callEdgeFunction: vi.fn() }))
vi.mock('../cloud/auth/supabaseClient', () => ({ supabase: {} }))
vi.mock('../tools/otter_v0.3.1/petKnowledge', () => ({ retrieveOtterKnowledge: vi.fn(async () => ({ block: '' })) }))
vi.mock('../tools/otter_v0.3.1/adapters', () => ({ otterFetch: vi.fn() }))

import { useAssistantChat, historyFor, openItemFor, CHAT_WORDS } from './useAssistantChat'
import { savedWords } from './ChatBoxParts'
import { readChatFile } from './chatFiles'

afterEach(cleanup)

const U = '0f8a4c2e-1b3d-4e5f-8a9b-0c1d2e3f4a5b'
const SECRET = 'SECRET-CONTENT-OF-THE-BRIEF-4471'

function pdf(name = 'brief.pdf', size = 1200) {
  const f = new File([`%PDF-1.7
${SECRET}`], name, { type: 'application/pdf' })
  Object.defineProperty(f, 'size', { value: size })
  return f
}

/** A fake server: each turn answers the next queued done line (or a refusal). */
function fakeServer() {
  const calls = []
  const queue = []
  let release = null
  const sendTurn = vi.fn((body) => {
    calls.push(body)
    const next = queue.shift() || { ok: true, done: { turn: `t${calls.length}`, text: 'Done.', changes: [], undo: null } }
    if (next === 'hold') return new Promise((r) => { release = () => r({ ok: true, done: { turn: 'late', text: 'Late answer.', changes: [] } }) })
    return Promise.resolve(next)
  })
  return { calls, queue, sendTurn, releaseHeld: () => release?.() }
}

function setup({ server = fakeServer(), files = {}, ctx = {}, undo } = {}) {
  const uploads = []
  const deps = {
    sendTurn: server.sendTurn,
    undoTurn: undo || vi.fn(async () => ({ ok: true, data: { text: 'Took back 1 change.', undone: [] } })),
    knowledge: vi.fn(async () => []),
    sweep: vi.fn(),
    removeFiles: vi.fn(),
    files: {
      read: files.read || readChatFile,
      upload: files.upload || (async ({ file, kind, conversation }) => { uploads.push(file); return `${U}/${conversation}/6d3a1e2f-7b8c-4d9e-8f0a-1b2c3d4e5f60${kind.ext[0]}` }),
      remove: files.remove || vi.fn(),
    },
  }
  const personChangesRef = { current: 0 }
  const contextRef = { current: { page: 'home', adapterMode: 'supabase', ...ctx } }
  const hook = renderHook(() => useAssistantChat({ enabled: true, userId: U, personChangesRef, contextRef, deps }))
  return { hook, server, deps, uploads, personChangesRef, contextRef }
}

describe('what a turn carries', () => {
  it('a file goes by reference only: never its bytes, never a File, in the request', async () => {
    const { hook, server, uploads } = setup()
    act(() => hook.result.current.files.add([pdf()]))
    await waitFor(() => expect(hook.result.current.files.ready).toBe(true))
    expect(uploads).toHaveLength(1)
    await act(() => hook.result.current.send('Read this'))
    const body = server.calls[0]
    expect(body.files).toEqual([{ ref: expect.stringMatching(new RegExp(`^${U}/`)), name: 'brief.pdf', type: 'application/pdf', size: 1200 }])
    expect(JSON.stringify(body)).not.toContain(SECRET)
    const walk = (v) => (v && typeof v === 'object' ? (v instanceof Blob ? [v] : Object.values(v).flatMap(walk)) : [])
    expect(walk(body)).toEqual([])
    expect(body.conversation).toBe(hook.result.current.conversation)
    expect(body.message).toBe('Read this')
  })

  it('a refused file is never uploaded and never sent', async () => {
    const { hook, server, uploads } = setup()
    act(() => hook.result.current.files.add([new File(['x'], 'plan.zip', { type: 'application/zip' })]))
    await waitFor(() => expect(hook.result.current.files.chips[0]?.status).toBe('refused'))
    expect(hook.result.current.files.chips[0].message).toBe('plan.zip is not a PDF, an image (PNG, JPEG, GIF or WebP) or a text file.')
    expect(uploads).toHaveLength(0)
    await act(() => hook.result.current.send('hi'))
    expect(server.calls[0].files).toEqual([])
  })

  it('a sixth file waiting in one message is refused with the limits file\'s words', async () => {
    const { hook, uploads } = setup()
    act(() => hook.result.current.files.add([1, 2, 3, 4, 5, 6].map((n) => pdf(`f${n}.pdf`))))
    await waitFor(() => expect(hook.result.current.files.chips.filter((c) => c.status === 'ready')).toHaveLength(5))
    const sixth = hook.result.current.files.chips.find((c) => c.name === 'f6.pdf')
    expect(sixth).toMatchObject({ status: 'refused', message: 'At most five files can go with one message.' })
    expect(uploads).toHaveLength(5)
  })

  it('Send works with a file and no text: the message is the file names, and the person sees the file listed', async () => {
    const { hook, server } = setup()
    act(() => hook.result.current.files.add([pdf('zenith-brief.pdf')]))
    await waitFor(() => expect(hook.result.current.files.ready).toBe(true))
    await act(() => hook.result.current.send(''))
    expect(server.calls[0].message).toBe('zenith-brief.pdf')
    expect(hook.result.current.messages[0]).toMatchObject({ role: 'user', content: '', files: [{ name: 'zenith-brief.pdf' }] })
  })

  it('Send waits while a file is still on its way', async () => {
    let finish
    const { hook, server } = setup({ files: { upload: () => new Promise((r) => { finish = r }) } })
    act(() => hook.result.current.files.add([pdf()]))
    await waitFor(() => expect(hook.result.current.files.busy).toBe(true))
    let sent
    await act(async () => { sent = await hook.result.current.send('now?') })
    expect(sent).toBe(false)
    expect(server.calls).toHaveLength(0)
    finish(`${U}/c/x.pdf`)
  })

  it('names what is open, and carries earlier messages as text, a reply with its turn', async () => {
    const { hook, server } = setup({ ctx: { page: 'rabbit', rabbitProjectId: 'p-1' } })
    await act(() => hook.result.current.send('first'))
    await act(() => hook.result.current.send('second'))
    expect(server.calls[1].open).toEqual({ kind: 'projects', id: 'p-1' })
    expect(server.calls[1].history).toEqual([{ role: 'user', text: 'first' }, { role: 'assistant', text: 'Done.', turn: 't1' }])
  })
})

describe('after the answer', () => {
  it('Undo is one call for the whole turn; a second press does nothing', async () => {
    const server = fakeServer()
    server.queue.push({ ok: true, done: { turn: 't-9', text: 'Moved two tasks.', changes: [{ kind: 'tasks', id: 'a', project: 'p' }, { kind: 'tasks', id: 'b', project: 'p' }], undo: { turn: 't-9', count: 2 } } })
    let answer
    const undo = vi.fn(() => new Promise((r) => { answer = r }))
    const { hook } = setup({ server, undo })
    await act(() => hook.result.current.send('move them'))
    const reply = hook.result.current.messages[1]
    expect(reply.undo).toEqual({ turn: 't-9', count: 2 })
    let first, second
    act(() => { first = hook.result.current.undo(reply.id); second = hook.result.current.undo(reply.id) })
    await act(async () => { answer({ ok: true, data: { text: 'Took back 2 changes.', undone: [] } }); await first; await second })
    expect(undo).toHaveBeenCalledTimes(1)
    expect(undo).toHaveBeenCalledWith('t-9')
    expect(hook.result.current.messages[1].undoState).toEqual({ done: true, text: 'Took back 2 changes.' })
    await act(() => hook.result.current.undo(reply.id))
    expect(undo).toHaveBeenCalledTimes(1)
  })

  it('a reply that offers no Undo has none to press', async () => {
    const { hook, deps } = setup()
    await act(() => hook.result.current.send('just asking'))
    const reply = hook.result.current.messages[1]
    expect(reply.undo).toBeNull()
    await act(() => hook.result.current.undo(reply.id))
    expect(deps.undoTurn).not.toHaveBeenCalled()
  })

  it('Undo never claims success: the server\'s refusal is what the person reads', async () => {
    const server = fakeServer()
    server.queue.push({ ok: true, done: { turn: 't-2', text: 'Made a payment.', changes: [{ kind: 'project_payments', id: 'x', project: 'p' }], undo: { turn: 't-2', count: 1 } } })
    const undo = vi.fn(async () => ({ ok: false, code: 'already_undone', message: 'That was already taken back.' }))
    const { hook } = setup({ server, undo })
    await act(() => hook.result.current.send('add it'))
    await act(() => hook.result.current.undo(hook.result.current.messages[1].id))
    expect(hook.result.current.messages[1].undoState).toEqual({ failed: true, text: 'That was already taken back.' })
  })

  it('an answer arriving after its asker signed out is dropped', async () => {
    const server = fakeServer()
    server.queue.push('hold')
    const { hook, personChangesRef } = setup({ server })
    let pending
    act(() => { pending = hook.result.current.send('what is due?') })
    await waitFor(() => expect(server.calls).toHaveLength(1))
    act(() => { personChangesRef.current += 1; hook.result.current.reset() })
    await act(async () => { server.releaseHeld(); await pending })
    expect(hook.result.current.messages).toEqual([])
    expect(JSON.stringify(hook.result.current.messages)).not.toContain('Late answer')
  })

  it('New session while an answer is on its way drops it, and Send is free again', async () => {
    const server = fakeServer()
    server.queue.push('hold')
    const { hook } = setup({ server })
    let pending
    act(() => { pending = hook.result.current.send('first conversation') })
    await waitFor(() => expect(server.calls).toHaveLength(1))
    act(() => hook.result.current.clear())
    expect(hook.result.current.busy).toBe(false)
    await act(async () => { server.releaseHeld(); await pending })
    expect(hook.result.current.messages).toEqual([])
    await act(() => hook.result.current.send('second conversation'))
    expect(server.calls[1].conversation).not.toBe(server.calls[0].conversation)
    expect(server.calls[1].history).toEqual([])
  })

  it('a reply that lands after New session keeps what it saved on screen, with its Undo, outside the new conversation', async () => {
    const server = fakeServer()
    let release
    const moved = Array.from({ length: 25 }, (_, i) => ({ kind: 'tasks', id: `t${i}`, project: 'p' }))
    server.sendTurn.mockImplementationOnce((body) => {
      server.calls.push(body)
      return new Promise((r) => { release = () => r({ ok: true, done: { turn: 't-old', text: 'Marked 25 tasks done.', changes: moved, undo: { turn: 't-old', count: 25 } } }) })
    })
    const undo = vi.fn(async () => ({ ok: true, data: { text: 'Took back 25 changes.', undone: [] } }))
    const { hook } = setup({ server, undo })
    let pending
    act(() => { pending = hook.result.current.send('mark all Billboard tasks done') })
    await waitFor(() => expect(server.calls).toHaveLength(1))
    act(() => hook.result.current.clear())
    await act(async () => { release(); await pending })
    const note = hook.result.current.messages.at(-1)
    expect(note).toMatchObject({ role: 'assistant', local: true, content: 'The reply to "mark all Billboard tasks done" came after New session.', undo: { turn: 't-old', count: 25 } })
    expect(note.changes).toHaveLength(25)
    await act(() => hook.result.current.undo(note.id))
    expect(undo).toHaveBeenCalledWith('t-old')
    await act(() => hook.result.current.send('hello'))
    expect(server.calls[1].history).toEqual([])
  })

  it('a reply cut off after New session says changes may have been made; a sign-out drops it whole', async () => {
    const server = fakeServer()
    let release
    server.sendTurn.mockImplementationOnce((body) => {
      server.calls.push(body)
      return new Promise((r) => { release = () => r({ ok: false, status: 200, code: 'broken', message: 'x', turn: 't-cut' }) })
    })
    const { hook, personChangesRef } = setup({ server })
    let pending
    act(() => { pending = hook.result.current.send('rename every shot') })
    await waitFor(() => expect(server.calls).toHaveLength(1))
    act(() => hook.result.current.clear())
    await act(async () => { release(); await pending })
    expect(hook.result.current.messages).toEqual([expect.objectContaining({
      local: true,
      content: 'The reply to "rename every shot" stopped after New session, and some changes may have been made. Check what changed before asking again.',
    })])
    // The same late reply after a change of person: nothing of it is shown.
    act(() => hook.result.current.clear())
    server.sendTurn.mockImplementationOnce((body) => {
      server.calls.push(body)
      return new Promise((r) => { release = () => r({ ok: true, done: { turn: 't-a', text: 'Done.', changes: [{ kind: 'tasks', id: 'a', project: 'p' }], undo: { turn: 't-a', count: 1 } } }) })
    })
    act(() => { pending = hook.result.current.send('person A asks') })
    await waitFor(() => expect(server.calls).toHaveLength(2))
    personChangesRef.current += 1
    act(() => hook.result.current.reset())
    await act(async () => { release(); await pending })
    expect(hook.result.current.messages).toEqual([])
  })

  it('a message of files only is in the next turn\'s history as their names', async () => {
    const { hook, server } = setup()
    act(() => hook.result.current.files.add([pdf('zenith-brief.pdf')]))
    await waitFor(() => expect(hook.result.current.files.ready).toBe(true))
    await act(() => hook.result.current.send(''))
    await act(() => hook.result.current.send('what does it say?'))
    expect(server.calls[1].history).toEqual([{ role: 'user', text: 'zenith-brief.pdf' }, { role: 'assistant', text: 'Done.', turn: 't1' }])
    expect(server.calls[1].files).toEqual([])
  })

  it('the screen on view reloads what changed', async () => {
    const reload = vi.fn()
    const server = fakeServer()
    server.queue.push({ ok: true, done: { turn: 't', text: 'Added a shot.', changes: [{ kind: 'shots', id: 's', project: 'p-1' }], reload: ['p-1'] } })
    const { hook } = setup({ server, ctx: { page: 'rabbit', rabbitProjectId: 'p-1', reloadActiveProject: reload } })
    await act(() => hook.result.current.send('add a shot'))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('an earlier reply keeps its turn in the next request\'s history ("what did you change", "undo that")', async () => {
    const server = fakeServer()
    server.queue.push({ ok: true, done: { turn: 't-41', text: 'Moved the shoot.', changes: [{ kind: 'tasks', id: 'a', project: 'p' }] } })
    const { hook } = setup({ server })
    await act(() => hook.result.current.send('move the shoot'))
    await act(() => hook.result.current.send('undo that'))
    expect(server.calls[1].history).toEqual([{ role: 'user', text: 'move the shoot' }, { role: 'assistant', text: 'Moved the shoot.', turn: 't-41' }])
  })

  it('a button\'s answer leaves the files waiting in the box where they are', async () => {
    const server = fakeServer()
    server.queue.push({ ok: true, done: { turn: 't', text: 'Delete the draft?', changes: [], pending: { kind: 'delete', label: 'Draft', count: 1 } } })
    const { hook, uploads } = setup({ server })
    await act(() => hook.result.current.send('delete the draft'))
    act(() => hook.result.current.files.add([pdf('next-question.pdf')]))
    await waitFor(() => expect(hook.result.current.files.ready).toBe(true))
    await act(() => hook.result.current.send('yes', { withFiles: false }))
    expect(server.calls[1]).toMatchObject({ message: 'yes', files: [] })
    expect(hook.result.current.files.chips).toHaveLength(1)
    expect(uploads).toHaveLength(1)
  })

  it('a message over 20,000 characters is not sent, and says why', async () => {
    const { hook, server } = setup()
    await act(() => hook.result.current.send('x'.repeat(20001)))
    expect(server.calls).toHaveLength(0)
    expect(hook.result.current.messages.at(-1).content).toBe(CHAT_WORDS.tooLong)
  })

  it('the server\'s error sentence is shown once, not twice', async () => {
    const server = fakeServer()
    server.queue.push({ ok: true, done: { turn: 't', text: 'The AI service is busy. Try again in a minute.', changes: [], error: { code: 'model_unavailable', message: 'The AI service is busy. Try again in a minute.' } } })
    const { hook } = setup({ server })
    await act(() => hook.result.current.send('hello'))
    expect(hook.result.current.messages.at(-1).errorText).toBe('')
  })

  it('a delete or a plan waits for a yes, sent as the next message', async () => {
    const server = fakeServer()
    server.queue.push({ ok: true, done: { turn: 't', text: 'Delete Billboard\'s draft? Say yes.', changes: [], pending: { kind: 'delete', label: 'Draft', count: 1 } } })
    const { hook } = setup({ server })
    await act(() => hook.result.current.send('delete the draft'))
    expect(hook.result.current.messages[1].pending).toMatchObject({ kind: 'delete' })
    await act(() => hook.result.current.send('yes'))
    expect(server.calls[1].message).toBe('yes')
  })
})

describe('a reply the server cut off', () => {
  it('is never an empty reply: it says changes may have been made and offers to ask what changed', async () => {
    const server = fakeServer()
    server.queue.push({ ok: false, status: 200, code: 'broken', turn: 't-cut', message: 'The server stopped before the reply finished, and some changes may have been made. Check what changed before asking again.' })
    const { hook } = setup({ server })
    await act(() => hook.result.current.send('rename every shot'))
    const last = hook.result.current.messages.at(-1)
    expect(last).toMatchObject({ role: 'assistant', checkChanges: true, turn: 't-cut' })
    expect(last.local).toBeUndefined()
    expect(last.content).toMatch(/some changes may have been made/)
    expect(hook.result.current.busy).toBe(false)
    // "What changed?" carries the cut turn's id in its history, so the server can answer.
    await act(() => hook.result.current.send('What did you change in the reply that stopped?', { withFiles: false }))
    expect(server.calls[1].history.at(-1)).toMatchObject({ role: 'assistant', turn: 't-cut' })
  })
})

describe('when the assistant cannot be used', () => {
  it('switched off: the server\'s sentence, and the paperclip greyed with it', async () => {
    const server = fakeServer()
    server.queue.push({ ok: false, status: 403, code: 'assistant_off', message: 'The assistant is switched off for this company. An admin can switch it on in Settings.' })
    const { hook } = setup({ server })
    await act(() => hook.result.current.send('hello'))
    expect(hook.result.current.messages.at(-1)).toMatchObject({ role: 'assistant', local: true, content: expect.stringMatching(/switched off/) })
    expect(hook.result.current.attachBlocked).toMatch(/switched off/)
    expect(historyFor(hook.result.current.messages)).toEqual([])
  })

  it('attached files switched off: only the paperclip is greyed, with the server\'s sentence; the chat goes on', async () => {
    const server = fakeServer()
    server.queue.push({ ok: false, status: 403, code: 'files_off', message: 'An admin has switched attached files off for the assistant.' })
    const { hook } = setup({ server })
    act(() => hook.result.current.files.add([pdf('brief.pdf')]))
    await waitFor(() => expect(hook.result.current.files.ready).toBe(true))
    await act(() => hook.result.current.send('read this'))
    expect(hook.result.current.attachBlocked).toBe('An admin has switched attached files off for the assistant.')
    expect(hook.result.current.blocked).toBeNull()
    act(() => hook.result.current.files.add([pdf('again.pdf')]))
    expect(hook.result.current.files.chips).toEqual([])
    await act(() => hook.result.current.send('then just tell me what is due'))
    expect(server.calls[1]).toMatchObject({ message: 'then just tell me what is due', files: [] })
  })

  it('a store other than the cloud: one sentence, and no call', async () => {
    const { hook, server } = setup({ ctx: { adapterMode: 'local' } })
    await act(() => hook.result.current.send('hello'))
    expect(server.calls).toHaveLength(0)
    expect(hook.result.current.messages.at(-1).content).toBe(CHAT_WORDS.needsCloud)
  })

  it('R.A.B.B.I.T. on another store: the paperclip says why, and takes nothing', async () => {
    const server = fakeServer()
    const upload = vi.fn()
    const deps = { sendTurn: server.sendTurn, files: { read: readChatFile, upload, remove: vi.fn() }, knowledge: async () => [], sweep: vi.fn(), removeFiles: vi.fn() }
    const { result } = renderHook(() => useAssistantChat({ enabled: true, userId: U, personChangesRef: { current: 0 }, contextRef: { current: {} }, cloud: false, deps }))
    expect(result.current.attachBlocked).toBe(CHAT_WORDS.needsCloud)
    act(() => result.current.files.add([pdf()]))
    expect(result.current.files.chips).toEqual([])
    await act(() => result.current.send('hello'))
    expect(server.calls).toHaveLength(0)
    expect(upload).not.toHaveBeenCalled()
  })

  it('signed out: nothing is sent, and the paperclip says why', async () => {
    const server = fakeServer()
    const personChangesRef = { current: 0 }
    const contextRef = { current: {} }
    const deps = { sendTurn: server.sendTurn, files: { read: vi.fn(), upload: vi.fn(), remove: vi.fn() }, knowledge: async () => [], sweep: vi.fn(), removeFiles: vi.fn() }
    const { result } = renderHook(() => useAssistantChat({ enabled: false, userId: null, personChangesRef, contextRef, deps }))
    await act(() => result.current.send('hello'))
    act(() => result.current.files.add([pdf()]))
    expect(server.calls).toHaveLength(0)
    expect(result.current.files.chips).toEqual([])
    expect(result.current.attachBlocked).toBe('Sign in to your workspace to attach files.')
  })
})

describe('small parts', () => {
  it('words and choices', () => {
    expect(savedWords(1)).toBe('1 change saved.')
    expect(savedWords(3)).toBe('3 changes saved.')
    expect(openItemFor({ page: 'dashboard', pipelineItem: { kind: 'clients', id: 'c' } })).toEqual({ kind: 'clients', id: 'c' })
    expect(openItemFor({ page: 'home', rabbitProjectId: 'p' })).toBeNull()
    const long = 'x'.repeat(25000)
    expect(historyFor([{ role: 'user', content: long }])[0].text).toHaveLength(20000)
    expect(historyFor(Array.from({ length: 40 }, (_, i) => ({ role: 'user', content: `m${i}` })))).toHaveLength(30)
  })
})
