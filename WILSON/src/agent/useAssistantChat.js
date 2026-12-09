// =============================================================================
// useAssistantChat — the pet's conversation with the assistant on the server.
//
// The assistant acts, then reports. Under a reply that changed something,
// "3 changes saved. Undo" takes the whole turn back with one call (a second
// press does nothing). Before a delete, and before more than ten changes from
// a file, the reply waits for a yes in the next message: its card's buttons
// send that message. A turn that stopped itself offers Continue. The screen
// on view reloads what changed.
//
// An answer belongs to the person who asked: if they sign out or another
// person signs in while it is on its way (App counts that in
// personChangesRef), it is dropped, and the host calls reset().
// =============================================================================

import { useCallback, useRef, useState } from 'react'
import { sendTurn, undoTurn, ASSISTANT_WORDS } from './assistantClient'
import { useChatFiles, deleteChatFiles, pingChatFilesSweep } from './chatFiles'
import { chatFileWords } from '../../supabase/functions/_shared/chatFileLimits.ts'
import { withTimeout } from '../cloud/auth/withTimeout'
import { retrieveOtterKnowledge } from '../tools/otter_v0.3.1/petKnowledge'
import { otterFetch } from '../tools/otter_v0.3.1/adapters'

const newId = () => globalThis.crypto.randomUUID()

/** The contract's bounds on what a turn's request carries. */
const HISTORY_MAX = 30
const TEXT_MAX = 20000
const MATERIAL_MAX = 12000
const KNOWLEDGE_TIMEOUT_MS = 8000

export const CHAT_WORDS = Object.freeze({
  needsCloud: 'The assistant works with your company\'s cloud workspace. Switch R.A.B.B.I.T. to the Supabase adapter (App settings, Storage) to use it.',
  undoing: 'Taking it back...',
  tooLong: `That message is over ${TEXT_MAX.toLocaleString('en-US')} characters. Make it shorter, or attach it as a file.`,
  lateReply: (quote) => `The reply to "${quote}" came after New session.`,
  lateCut: (quote) => `The reply to "${quote}" stopped after New session, and some changes may have been made. Check what changed before asking again.`,
})

/**
 * A reply that arrives after New session: the turn may still have changed
 * things. What it saved stays on screen with its Undo, as a note of the box's
 * own that never goes into the new conversation's history; anything else of
 * it is dropped.
 */
function lateNote(r, message) {
  const chars = Array.from(String(message || ''))
  const quote = chars.length > 60 ? `${chars.slice(0, 60).join('')}...` : chars.join('')
  if (r?.ok) {
    const d = r.done || {}
    const changes = Array.isArray(d.changes) ? d.changes : []
    if (!changes.length) return null
    return { id: newId(), role: 'assistant', local: true, content: CHAT_WORDS.lateReply(quote), changes, undo: d.undo && d.undo.turn ? d.undo : null }
  }
  if (r?.code === 'broken' || r?.code === 'timeout') {
    return { id: newId(), role: 'assistant', local: true, content: CHAT_WORDS.lateCut(quote) }
  }
  return null
}

/** What is open on screen, for "this project": R.A.B.B.I.T.'s project, or a Pipeline panel. */
export function openItemFor({ page, rabbitProjectId, pipelineItem } = {}) {
  if (page === 'rabbit' && rabbitProjectId) return { kind: 'projects', id: rabbitProjectId }
  if (page === 'dashboard' && pipelineItem?.id && (pipelineItem.kind === 'projects' || pipelineItem.kind === 'clients')) {
    return { kind: pipelineItem.kind, id: pipelineItem.id }
  }
  return null
}

/**
 * The earlier messages as the request carries them: text only, newest last,
 * bounded. An assistant reply keeps its `turn`, which "what did you change"
 * and "undo that" on the server look up.
 */
export function historyFor(messages) {
  return messages
    .filter((m) => !m.local && (m.role === 'user' || m.role === 'assistant'))
    .map((m) => ({ role: m.role, text: String(m.sentText ?? m.content ?? ''), turn: m.role === 'assistant' ? m.turn : null }))
    .filter((m) => m.text.trim())
    .slice(-HISTORY_MAX)
    .map((m) => ({
      role: m.role,
      text: m.text.length > TEXT_MAX ? m.text.slice(0, TEXT_MAX) : m.text,
      ...(m.turn ? { turn: m.turn } : {}),
    }))
}

/**
 * @param {object} p
 * @param {boolean} p.enabled          the new road is on (the switch) and someone is signed in
 * @param {string|null} p.userId
 * @param {{current:number}} p.personChangesRef  App's count of sign-outs and changes of person
 * @param {{current:object}} p.contextRef  { page, rabbitProjectId, adapterMode, reloadActiveProject, pipelineItem }
 * @param {boolean} [p.cloud]          false while R.A.B.B.I.T. is on a store other than the cloud
 * @param {object} [p.deps]            tests: { sendTurn, undoTurn, files, knowledge, sweep, removeFiles }
 */
export function useAssistantChat({ enabled, userId, personChangesRef, contextRef, cloud = true, deps }) {
  const turn = deps?.sendTurn ?? sendTurn
  const undoCall = deps?.undoTurn ?? undoTurn
  const knowledge = deps?.knowledge ?? defaultKnowledge
  const sweep = deps?.sweep ?? pingChatFilesSweep
  const removeFiles = deps?.removeFiles ?? deleteChatFiles

  const [conversation, setConversation] = useState(newId)
  const conversationRef = useRef(conversation)
  conversationRef.current = conversation
  const [messages, setMessagesState] = useState([])
  const messagesRef = useRef([])
  const setMessages = useCallback((next) => {
    messagesRef.current = typeof next === 'function' ? next(messagesRef.current) : next
    setMessagesState(messagesRef.current)
  }, [])
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [blocked, setBlocked] = useState(null)
  // An admin switched attached files off: the paperclip says so; the chat goes on.
  const [filesOff, setFilesOff] = useState(null)
  const sentRefsRef = useRef([])

  const files = useChatFiles({ userId, conversation, enabled: enabled && !!userId && cloud && !blocked && !filesOff, deps: deps?.files })

  const patch = useCallback((id, p) => setMessages((list) => list.map((m) => (m.id === id ? { ...m, ...p } : m))), [setMessages])
  const say = useCallback((content, extra = {}) => setMessages((list) => [...list, { id: newId(), role: 'assistant', content, local: true, ...extra }]), [setMessages])

  // The kinds that are not live (scenes, shots, levels, experiences) are
  // reloaded here when their project is the one open in R.A.B.B.I.T.; the
  // others reach every open screen through the app's live updates.
  const reloadWhatChanged = useCallback((projects) => {
    const ctx = contextRef?.current || {}
    const ids = (projects || []).filter(Boolean)
    if (ctx.rabbitProjectId && ids.includes(ctx.rabbitProjectId)) {
      Promise.resolve(ctx.reloadActiveProject?.()).catch(() => {})
    }
  }, [contextRef])

  /**
   * Send one message. A typed message takes the files waiting in the box; a
   * button's answer (yes, no, continue, what changed) is sent with `withFiles:
   * false` and leaves them where they are. `onAccepted` runs the moment the
   * message joins the conversation (the host empties its text box).
   */
  const send = useCallback(async (raw, { onAccepted, withFiles = true } = {}) => {
    if (!enabled || busyRef.current) return false
    const text = String(raw ?? '').trim()
    if (withFiles && files.busy) return false
    if (!text && !(withFiles && files.ready)) return false
    const ctx = contextRef?.current || {}
    if (!cloud || (ctx.adapterMode && ctx.adapterMode !== 'supabase')) { say(CHAT_WORDS.needsCloud); return false }
    if (text.length > TEXT_MAX) { say(CHAT_WORDS.tooLong); return false }

    const attached = withFiles ? (files.take() || []) : []
    if (!text && attached.length === 0) return false
    const asked = personChangesRef.current
    const conv = conversationRef.current
    // An answer belongs to its asker and to its conversation: a sign-out, a
    // change of person or New session while it is on its way drops it.
    const gone = () => personChangesRef.current !== asked || conversationRef.current !== conv
    const history = historyFor(messagesRef.current)
    const message = text || attached.map((f) => f.name).join(', ')
    const userMsg = { id: newId(), role: 'user', content: text, sentText: message, files: attached.map((f) => ({ name: f.name })) }
    setMessages((list) => [...list, userMsg])
    onAccepted?.()
    sentRefsRef.current.push(...attached.map((f) => f.ref))
    if (history.length === 0) sweep()
    busyRef.current = true
    setBusy(true)
    try {
      const material = await knowledge(text)
      if (gone()) return false
      const body = {
        conversation: conv,
        message,
        history,
        files: attached,
        open: openItemFor(ctx),
        ...(material.length ? { material } : {}),
      }
      const r = await turn(body)
      if (personChangesRef.current !== asked) return false
      if (conversationRef.current !== conv) {
        const late = lateNote(r, message)
        if (late) setMessages((list) => [...list, late])
        if (r.ok) reloadWhatChanged(r.done?.reload)
        return false
      }
      if (!r.ok) {
        const cut = r.code === 'broken' || r.code === 'timeout'
        if (cut) {
          // A stream cut before its done line: the server stopped mid-turn, so it
          // may have changed things. The note stays in the conversation, with
          // the turn's id when the stream gave one, so the next question can
          // ask what that turn changed.
          setMessages((list) => [...list, { id: newId(), role: 'assistant', content: r.message, checkChanges: true, turn: r.turn || null }])
          return false
        }
        patch(userMsg.id, { local: true })
        if (r.code === 'assistant_off' || r.code === 'not_a_member') setBlocked(r.message)
        if (r.code === 'files_off') { setFilesOff(r.message); files.clear() }
        say(r.message)
        return false
      }
      const d = r.done || {}
      const reply = {
        id: newId(), role: 'assistant',
        content: String(d.text || '').trim() || (d.error ? '' : ASSISTANT_WORDS.server_error),
        turn: d.turn || null,
        changes: Array.isArray(d.changes) ? d.changes : [],
        warnings: Array.isArray(d.warnings) ? d.warnings.filter((w) => w?.code === 'predecessor_unfinished') : [],
        undo: d.undo && d.undo.turn ? d.undo : null,
        pending: d.pending || null,
        actions: Array.isArray(d.actions) ? d.actions.filter((a) => a?.type === 'open_dog') : [],
        more: !!d.more,
        errorText: '',
      }
      // The server's text already says what went wrong when it can: not twice.
      const em = d.error ? (d.error.message || ASSISTANT_WORDS.server_error) : ''
      if (em && !String(d.text || '').includes(em)) reply.errorText = em
      setMessages((list) => [...list, reply])
      reloadWhatChanged(d.reload)
      return true
    } finally {
      if (!gone()) {
        busyRef.current = false
        setBusy(false)
      }
    }
  }, [enabled, cloud, files, contextRef, personChangesRef, knowledge, turn, sweep, say, patch, setMessages, reloadWhatChanged])

  const undo = useCallback(async (messageId) => {
    const msg = messagesRef.current.find((m) => m.id === messageId)
    if (!msg?.undo?.turn || msg.undoState) return false // one call for the whole turn; a second press does nothing
    const asked = personChangesRef.current
    patch(messageId, { undoState: { busy: true, text: CHAT_WORDS.undoing } })
    const r = await undoCall(msg.undo.turn)
    if (personChangesRef.current !== asked) return false
    if (r.ok) {
      patch(messageId, { undoState: { done: true, text: String(r.data?.text || '').trim() } })
      reloadWhatChanged([...new Set((r.data?.undone || []).map((c) => c.project).filter(Boolean))])
      return true
    }
    // Nothing reached the server: the press may be tried again. Any answer of the server's stands.
    const again = r.code === 'network' || r.code === 'session_stalled'
    patch(messageId, { undoState: again ? null : { failed: true, text: r.message }, undoError: again ? r.message : '' })
    return false
  }, [undoCall, patch, personChangesRef, reloadWhatChanged])

  /** New session: a new conversation; its files leave the bucket; an answer still on its way is dropped. */
  const clear = useCallback(() => {
    removeFiles(sentRefsRef.current.splice(0))
    files.clear()
    setMessages([])
    setBlocked(null)
    setFilesOff(null)
    const next = newId()
    conversationRef.current = next
    setConversation(next)
    busyRef.current = false
    setBusy(false)
    sweep()
  }, [files, removeFiles, setMessages, sweep])

  /** The person signed out or changed: drop everything without touching the bucket (the sweep's). */
  const reset = useCallback(() => {
    sentRefsRef.current = []
    files.clear({ keepInBucket: true })
    setMessages([])
    setBlocked(null)
    setFilesOff(null)
    busyRef.current = false
    setBusy(false)
    const next = newId()
    conversationRef.current = next
    setConversation(next)
  }, [files, setMessages])

  const attachBlocked = !enabled || !userId ? chatFileWords().signedOut : (!cloud ? CHAT_WORDS.needsCloud : (blocked || filesOff))
  return { messages, busy, blocked, attachBlocked, send, undo, clear, reset, note: say, files, conversation }
}

/** The lessons on this computer that bear on the question, as one piece of material. Never throws. */
async function defaultKnowledge(question) {
  if (!question) return []
  try {
    const k = await withTimeout(retrieveOtterKnowledge({ question, fetchImpl: otterFetch }), KNOWLEDGE_TIMEOUT_MS, 'reading your courses')
    const text = String(k?.block || '').trim()
    return text ? [{ title: 'Lessons on this computer', text: text.slice(0, MATERIAL_MAX) }] : []
  } catch {
    return []
  }
}
