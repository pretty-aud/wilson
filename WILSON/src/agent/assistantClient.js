// =============================================================================
// assistantClient — the chat box's two calls to the assistant on the server
// (the Edge Function assistant-chat): a turn, which streams, and Undo, which
// does not. The request and the answer are the assistant's contract: a turn's
// body names the conversation, the message, the earlier messages as text, the
// files by reference only, the item open on screen and the lesson text found
// on this computer; the answer is one JSON object per line, ending in exactly
// one `done` line.
//
// `call` is callEdgeFunction unless a test gives a fake server; on the dev
// fixtures (dev builds only) it is the canned assistant
// (the fixtures' assistantFixtures.js), which asks no model.
// =============================================================================

import { callEdgeFunction } from '../cloud/edgeFunctions'
import { devFixtures, devFixturesActive } from '../dev/devFixtures'

export const ASSISTANT_FUNCTION = 'assistant-chat'

// Dev fixtures (dev builds only): the canned assistant answers in place of the server. With the fixtures on and
// no canned assistant (they failed to load) nothing is sent: the road is on there only for the canned one.
const noServer = async () => ({ ok: false, status: 0, code: 'network', data: null, words: null })
const serverCall = () => (import.meta.env.DEV && devFixtures()?.assistant?.call) || (import.meta.env.DEV && devFixturesActive() ? noServer : callEdgeFunction)

/** The browser waits this long for a turn's last line (the server stops itself well before). */
export const TURN_WAIT_MS = 10 * 60 * 1000
/** The server pings every 15 seconds while a turn works: a stream silent this long has stopped. */
export const TURN_SILENCE_MS = 60 * 1000
const UNDO_WAIT_MS = 60 * 1000

/** The server's sentences, for an answer that carries none of its own. */
export const ASSISTANT_WORDS = Object.freeze({
  not_signed_in: 'Sign in to use the assistant.',
  unauthorized: 'Sign in to use the assistant.',
  not_a_member: 'You are not an active member of this company.',
  assistant_off: 'The assistant is switched off for this company. An admin can switch it on in Settings.',
  no_model: 'No model is set for the assistant. An admin can set one in Settings.',
  no_key: 'The company\'s AI key is not working. An admin can check it in Settings.',
  bad_request: 'That message could not be sent.',
  too_large: 'That is too much to send at once. Send fewer or smaller files.',
  file_not_found: 'One of the files is no longer there. Attach it again.',
  turn_not_found: 'There is nothing of yours to take back in that reply.',
  already_undone: 'That was already taken back.',
  server_error: 'Something went wrong on the server. Nothing was changed.',
  session_stalled: 'Could not read your session. Check your connection and try again.',
  network: 'The assistant could not be reached. Check your connection and try again.',
  timeout: 'The assistant did not answer in time, and some changes may have been made. Check what changed before asking again.',
  broken: 'The server stopped before the reply finished, and some changes may have been made. Check what changed before asking again.',
  bad_answer: 'The assistant answered in a way WILSON could not read. Check what changed before asking again.',
})

const say = (code, message) => (typeof message === 'string' && message.trim()) || ASSISTANT_WORDS[code] || ASSISTANT_WORDS.server_error

async function refusalOf(res) {
  let body = null
  try { body = await res.json() } catch { /* not JSON */ }
  const code = typeof body?.error === 'string' ? body.error : `http_${res.status}`
  return { ok: false, status: res.status, code, message: say(code, body?.message) }
}

/** Read one JSON object per line from a streamed answer, calling onLine for each. */
async function readLines(res, onLine, signal) {
  const reader = res.body.getReader()
  // A stop ends the read even where the body does not follow the request's signal.
  const onStop = () => { reader.cancel().catch(() => {}) }
  if (signal?.aborted) onStop()
  else signal?.addEventListener?.('abort', onStop, { once: true })
  try {
    const decoder = new TextDecoder()
    let buf = ''
    const flush = (final) => {
      let nl
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (line) onLine(line)
      }
      if (final && buf.trim()) { onLine(buf.trim()); buf = '' }
    }
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      flush(false)
    }
    buf += decoder.decode()
    flush(true)
  } finally {
    signal?.removeEventListener?.('abort', onStop)
  }
}

/**
 * Send one turn. Answers { ok: true, done } with the `done` line (without its
 * type), or { ok: false, status, code, message, turn }: a refusal before the
 * turn started, or a reply that broke off (with the turn's id when a line
 * carried one). A done line that arrived is the answer even if the connection
 * breaks after it. `onStep` sees each tool step.
 */
export async function sendTurn(body, { signal, onStep, call = serverCall() } = {}) {
  let done = null
  let turnId = null
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), TURN_WAIT_MS)
  let silence = null
  const onOuter = () => stop.abort()
  if (signal) {
    if (signal.aborted) stop.abort()
    else signal.addEventListener('abort', onOuter, { once: true })
  }
  try {
    const r = await call(ASSISTANT_FUNCTION, { action: 'turn', ...body }, { signal: stop.signal, timeoutMs: TURN_WAIT_MS, raw: true })
    if (!r?.ok) return { ok: false, status: r?.status ?? 0, code: r?.code || 'network', message: say(r?.code || 'network') }
    const res = r.res
    const type = res.headers?.get?.('content-type') || ''
    if (!res.ok) return await refusalOf(res)
    if (!type.includes('ndjson') || !res.body) return { ok: false, status: res.status, code: 'bad_answer', message: say('bad_answer') }
    const heard = () => { clearTimeout(silence); silence = setTimeout(() => stop.abort(), TURN_SILENCE_MS) }
    heard()
    await readLines(res, (line) => {
      heard()
      let event
      try { event = JSON.parse(line) } catch { return }
      if (typeof event?.turn === 'string' && event.turn) turnId = turnId || event.turn
      if (event?.type === 'step') onStep?.(event)
      else if (event?.type === 'done' && !done) {
        const { type: _type, ...rest } = event
        done = rest
      }
    }, stop.signal)
    if (!done) return { ok: false, status: res.status, code: stop.signal.aborted ? 'timeout' : 'broken', message: say(stop.signal.aborted ? 'timeout' : 'broken'), turn: turnId }
    return { ok: true, done }
  } catch {
    if (done) return { ok: true, done }
    const code = stop.signal.aborted && !signal?.aborted ? 'timeout' : 'broken'
    return { ok: false, status: 0, code, message: say(code), turn: turnId }
  } finally {
    clearTimeout(timer)
    clearTimeout(silence)
    signal?.removeEventListener?.('abort', onOuter)
  }
}

/**
 * Take back one turn, with one call. Answers { ok: true, data } with the
 * server's { turn, undone, kept, text }, or { ok: false, code, message }.
 */
export async function undoTurn(turn, { call = serverCall() } = {}) {
  const r = await call(ASSISTANT_FUNCTION, { action: 'undo', turn }, { timeoutMs: UNDO_WAIT_MS })
  if (r?.ok && r.data && typeof r.data === 'object') return { ok: true, data: r.data }
  const code = typeof r?.data?.error === 'string' ? r.data.error : (r?.code || 'network')
  return { ok: false, status: r?.status ?? 0, code, message: say(code, r?.data?.message) }
}
