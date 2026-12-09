// The chat box's two calls to the assistant, against a fake server: a turn
// streams one JSON object per line and ends in one `done`; a refusal is a
// plain JSON answer; Undo is one plain call. No model is called anywhere.
import { describe, it, expect, vi } from 'vitest'

vi.mock('../cloud/edgeFunctions', () => ({ callEdgeFunction: vi.fn() }))
vi.mock('../cloud/auth/supabaseClient', () => ({ supabase: {} }))

import { sendTurn, undoTurn, ASSISTANT_FUNCTION, ASSISTANT_WORDS, TURN_SILENCE_MS } from './assistantClient'

/** A fake raw answer: status, content type, and a body of lines streamed in uneven pieces. */
function streamed(lines, { status = 200, type = 'application/x-ndjson', cut = 7 } = {}) {
  const text = lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n'
  const bytes = new TextEncoder().encode(text)
  const body = new ReadableStream({
    start(c) {
      for (let i = 0; i < bytes.length; i += cut) c.enqueue(bytes.slice(i, i + cut))
      c.close()
    },
  })
  return { ok: status >= 200 && status < 300, status, headers: { get: (h) => (h.toLowerCase() === 'content-type' ? type : null) }, body, json: async () => JSON.parse(text) }
}
const answering = (res) => vi.fn(async () => ({ ok: true, status: res.status, res }))

describe('a turn', () => {
  it('posts action turn to assistant-chat in raw mode and answers the done line', async () => {
    const done = { type: 'done', turn: 't-1', text: 'Done.', changes: [{ kind: 'tasks', id: 'k', action: 'updated', label: 'Rigging' }], undo: { turn: 't-1', count: 1 }, more: false, error: null }
    const call = answering(streamed([{ type: 'ping' }, { type: 'step', tool: 'update_item', ok: true }, done]))
    const steps = []
    const r = await sendTurn({ conversation: 'c', message: 'hi' }, { call, onStep: (s) => steps.push(s.tool) })
    expect(call).toHaveBeenCalledTimes(1)
    const [name, body, opts] = call.mock.calls[0]
    expect(name).toBe(ASSISTANT_FUNCTION)
    expect(body).toEqual({ action: 'turn', conversation: 'c', message: 'hi' })
    expect(opts.raw).toBe(true)
    expect(r.ok).toBe(true)
    expect(r.done.turn).toBe('t-1')
    expect(r.done).not.toHaveProperty('type')
    expect(steps).toEqual(['update_item'])
  })

  it('a line split across pieces, and a last line without its newline, are read', async () => {
    const res = streamed([{ type: 'ping' }, { type: 'done', turn: 't', text: 'x'.repeat(500) }], { cut: 3 })
    const r = await sendTurn({}, { call: answering(res) })
    expect(r.ok).toBe(true)
    expect(r.done.text).toHaveLength(500)
  })

  it('a refusal before the turn shows the server\'s own sentence', async () => {
    const res = { ok: false, status: 403, headers: { get: () => 'application/json' }, json: async () => ({ error: 'assistant_off', message: 'Switched off here.' }) }
    const r = await sendTurn({}, { call: answering(res) })
    expect(r).toEqual({ ok: false, status: 403, code: 'assistant_off', message: 'Switched off here.' })
  })

  it('a refusal with no sentence gets the contract\'s', async () => {
    const res = { ok: false, status: 413, headers: { get: () => 'application/json' }, json: async () => ({ error: 'too_large' }) }
    const r = await sendTurn({}, { call: answering(res) })
    expect(r.message).toBe(ASSISTANT_WORDS.too_large)
  })

  it('a reply that ends without its done line is said to have broken off, never taken as done', async () => {
    const r = await sendTurn({}, { call: answering(streamed([{ type: 'ping' }, { type: 'step', tool: 'x', ok: true }])) })
    expect(r).toMatchObject({ ok: false, code: 'broken' })
    expect(r.message).toBe('The server stopped before the reply finished, and some changes may have been made. Check what changed before asking again.')
  })

  it('a done line that arrived is the answer even when the connection breaks after it', async () => {
    const done = { type: 'done', turn: 't-7', text: 'Saved.', changes: [{ kind: 'tasks', id: 'a' }], undo: { turn: 't-7', count: 1 } }
    const bytes = new TextEncoder().encode(JSON.stringify({ type: 'ping' }) + '\n' + JSON.stringify(done) + '\n')
    let sent = false
    const body = new ReadableStream({
      pull(c) {
        if (!sent) { sent = true; c.enqueue(bytes); return }
        c.error(new Error('connection reset'))
      },
    })
    const res = { ok: true, status: 200, headers: { get: () => 'application/x-ndjson' }, body }
    const r = await sendTurn({}, { call: answering(res) })
    expect(r.ok).toBe(true)
    expect(r.done.turn).toBe('t-7')
  })

  it('a stream silent for a minute has stopped: it says so instead of waiting ten', async () => {
    vi.useFakeTimers()
    try {
      const ping = new TextEncoder().encode(JSON.stringify({ type: 'ping' }) + '\n')
      let sent = false
      // One ping, then the line stays open and says nothing (a dropped network).
      const body = new ReadableStream({ pull(c) { if (!sent) { sent = true; c.enqueue(ping); return undefined } return new Promise(() => {}) } })
      const res = { ok: true, status: 200, headers: { get: () => 'application/x-ndjson' }, body }
      const pending = sendTurn({}, { call: answering(res) })
      await vi.advanceTimersByTimeAsync(TURN_SILENCE_MS - 1000)
      let settled = false
      pending.then(() => { settled = true })
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(2000)
      const r = await pending
      expect(r).toMatchObject({ ok: false, code: 'timeout' })
      expect(r.message).toMatch(/some changes may have been made/)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a reply cut before its done line reports the turn id a line carried', async () => {
    const r = await sendTurn({}, { call: answering(streamed([{ type: 'ping', turn: 't-cut' }, { type: 'step', tool: 'x', ok: true }])) })
    expect(r).toMatchObject({ ok: false, code: 'broken', turn: 't-cut' })
  })

  it('a 2xx that is not a stream of lines is not a reply', async () => {
    const r = await sendTurn({}, { call: answering(streamed(['<html>'], { type: 'text/html' })) })
    expect(r).toMatchObject({ ok: false, code: 'bad_answer' })
  })

  it('no call at all (signed out, network) says so', async () => {
    const call = vi.fn(async () => ({ ok: false, status: 401, code: 'unauthorized' }))
    const r = await sendTurn({}, { call })
    expect(r).toMatchObject({ ok: false, code: 'unauthorized', message: ASSISTANT_WORDS.unauthorized })
  })
})

describe('Undo', () => {
  it('is one plain call naming the turn, and answers the server\'s words', async () => {
    const call = vi.fn(async () => ({ ok: true, status: 200, data: { turn: 'u-1', undone: [], kept: [], text: 'Took back 2 changes.' } }))
    const r = await undoTurn('t-1', { call })
    expect(call).toHaveBeenCalledTimes(1)
    expect(call.mock.calls[0][0]).toBe(ASSISTANT_FUNCTION)
    expect(call.mock.calls[0][1]).toEqual({ action: 'undo', turn: 't-1' })
    expect(call.mock.calls[0][2].raw).toBeUndefined()
    expect(r).toEqual({ ok: true, data: { turn: 'u-1', undone: [], kept: [], text: 'Took back 2 changes.' } })
  })

  it('a second Undo of the same turn is the server\'s 409, said in its words', async () => {
    const call = vi.fn(async () => ({ ok: false, status: 409, code: 'already_undone', data: { error: 'already_undone', message: 'That was already taken back.' } }))
    const r = await undoTurn('t-1', { call })
    expect(r).toMatchObject({ ok: false, code: 'already_undone', message: 'That was already taken back.' })
  })
})
