// =============================================================================
// chatFiles — the files a person attaches in the pet's chat box.
//
// A file is read and checked here (the kinds, sizes and words come from the one
// limits file, supabase/functions/_shared/chatFileLimits.ts), then uploaded on
// its own, with the person's own session, into WILSON's private bucket
// (assistant-files, migration 0168). From then on it travels as a reference
// only, { ref, name, type, size }: its bytes never ride inside a chat request.
//
// A chip's states: reading, uploading, ready, refused (never uploaded, never
// sent), failed (with Try again). Send waits while any chip is reading or
// uploading.
//
// On the dev fixtures (dev builds only) the bucket and the sweep are the
// fixtures' in-memory ones (the fixtures' assistantFixtures.js).
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../cloud/auth/supabaseClient'
import { callEdgeFunction } from '../cloud/edgeFunctions'
import { devFixtures, devFixturesActive } from '../dev/devFixtures'
import {
  CHAT_FILES_BUCKET, CHAT_FILE_LIMITS, chatFileKind, chatFileKindOfBytes, chatFilePath,
  chatFileRefusal, chatFilesRefusal, chatFileWords,
} from '../../supabase/functions/_shared/chatFileLimits.ts'

const newId = () => globalThis.crypto.randomUUID()

// Dev fixtures (dev builds only): the in-memory bucket and sweep stand in for the cloud's. With the fixtures on
// and them missing (they failed to load) there is no bucket and no sweep, and nothing is sent.
const fixtureChat = () => (import.meta.env.DEV && devFixtures()?.assistant) || null
const noSweep = async () => ({ ok: false, status: 0, code: 'network', data: null, words: null })
const chatClient = () => fixtureChat()?.client || (import.meta.env.DEV && devFixturesActive() ? null : supabase)
const sweepCall = () => fixtureChat()?.call || (import.meta.env.DEV && devFixturesActive() ? noSweep : callEdgeFunction)

/** The sentence for an upload that did not land. */
export function uploadFailedWords(name) {
  return `${name} could not be uploaded.`
}

/**
 * Read one file the way the chat box takes it: its kind (by name, then by its
 * first bytes for a PDF or a picture, so a mislabelled file is read as what it
 * is), and a text file's length in characters, since the turn reads the text
 * files of a message only up to a length together. Answers { refused } or
 * { kind, chars } (chars null for a PDF or a picture).
 */
export async function readChatFile(file) {
  const name = String(file?.name || 'This file')
  const size = Number(file?.size)
  const refused = chatFileRefusal({ name, type: file?.type, size })
  if (refused) return { refused }
  let kind = chatFileKind(name, file?.type)
  if (kind.cls !== 'text') {
    const head = new Uint8Array(await file.slice(0, 16).arrayBuffer())
    const seen = chatFileKindOfBytes(head)
    if (!seen) return { refused: { code: 'wrong_kind', message: chatFileWords().wrongKind(name) } }
    kind = seen
    if (kind.cls === 'image' && size > CHAT_FILE_LIMITS.imageBytes) {
      return { refused: { code: 'image_too_large', message: chatFileWords().imageTooLarge(name) } }
    }
  }
  // A "text" file whose first bytes hold a NUL is not text (a picture named .txt).
  if (kind.cls === 'text' && size > 0) {
    const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer())
    if (head.includes(0)) return { refused: { code: 'wrong_kind', message: chatFileWords().wrongKind(name) } }
  }
  // Counted as the server counts it: the decoded text's length.
  const chars = kind.cls === 'text' ? (size > 0 ? (await file.text()).length : 0) : null
  return { kind, chars }
}

/**
 * Upload one checked file into the person's own folder. Answers its path, or
 * throws an Error whose message is the sentence to show.
 */
export async function uploadChatFile({ userId, conversation, file, kind, client = chatClient() }) {
  const name = String(file?.name || 'This file')
  let path
  try { path = chatFilePath(userId, conversation, newId(), kind) } catch { throw new Error(chatFileWords().signedOut) }
  // storage-js sends a File as a multipart part typed by the File itself and
  // ignores contentType for it, and browsers type files their own way (a .csv
  // from a machine with Excel arrives as application/vnd.ms-excel). So the
  // body is the file's bytes under the kind's own type, which the bucket and
  // its write rule expect.
  const body = typeof file?.slice === 'function' ? file.slice(0, file.size, kind.type) : file
  let answer
  try {
    answer = await client.storage.from(CHAT_FILES_BUCKET).upload(path, body, {
      contentType: kind.type, upsert: false, cacheControl: '0',
    })
  } catch {
    throw new Error(uploadFailedWords(name))
  }
  if (answer?.error) {
    const status = Number(answer.error.statusCode || answer.error.status)
    if (status === 413) throw new Error(chatFileWords().tooLarge(name))
    // A refusal by the bucket's write rule: say so plainly when it is the day's cap.
    if (status === 403 || status === 400) {
      try {
        const { data } = await client.rpc('assistant_files_today')
        if (Number(data) >= CHAT_FILE_LIMITS.dayFiles) throw new Error(chatFileWords().dayFull)
      } catch (err) {
        if (err?.message === chatFileWords().dayFull) throw err
      }
    }
    throw new Error(uploadFailedWords(name))
  }
  return path
}

/** Remove the person's own files from the bucket. Best effort: the sweep takes what is left once it is a day old. */
export async function deleteChatFiles(refs, client = chatClient()) {
  const list = (refs || []).filter(Boolean)
  if (!list.length) return
  try { await client.storage.from(CHAT_FILES_BUCKET).remove(list) } catch { /* the sweep's */ }
}

let lastSweep = -Infinity
/**
 * Ask the server to remove chat files that turned a day old, at most once an
 * hour from one window. Fire and forget: nothing waits on it.
 */
export function pingChatFilesSweep({ now = Date.now(), call = sweepCall() } = {}) {
  if (now - lastSweep < 60 * 60 * 1000) return false
  lastSweep = now
  Promise.resolve(call('assistant-files-sweep', {}, { timeoutMs: 30000 })).catch(() => {})
  return true
}

/**
 * The chips of the message being written.
 *
 * @param {object} p
 * @param {string|null} p.userId        the signed-in person (the bucket's first folder)
 * @param {string} p.conversation       the conversation's uuid
 * @param {boolean} p.enabled           false: nothing is taken (signed out, switched off)
 * @param {object} [p.deps]             tests: { read, upload, remove }
 */
export function useChatFiles({ userId, conversation, enabled, deps }) {
  const read = deps?.read ?? readChatFile
  const upload = deps?.upload ?? uploadChatFile
  const remove = deps?.remove ?? deleteChatFiles
  const [chips, setChips] = useState([])
  const chipsRef = useRef([])
  const set = useCallback((next) => {
    chipsRef.current = typeof next === 'function' ? next(chipsRef.current) : next
    setChips(chipsRef.current)
  }, [])
  const patch = useCallback((id, p) => set((list) => list.map((c) => (c.id === id ? { ...c, ...p } : c))), [set])
  const alive = (id) => chipsRef.current.some((c) => c.id === id)

  const send = useCallback(async (chip) => {
    patch(chip.id, { status: 'uploading', message: '' })
    try {
      const ref = await upload({ userId, conversation, file: chip.file, kind: chip.kind })
      if (!alive(chip.id)) { remove([ref]); return } // removed while it was on its way
      patch(chip.id, { status: 'ready', ref })
    } catch (err) {
      if (alive(chip.id)) patch(chip.id, { status: 'failed', message: err?.message || uploadFailedWords(chip.name) })
    }
  }, [userId, conversation, upload, remove, patch])

  const add = useCallback((fileList) => {
    if (!enabled) return
    for (const file of Array.from(fileList || [])) {
      const chip = { id: newId(), file, name: String(file?.name || 'file'), size: Number(file?.size) || 0, status: 'reading', message: '', chars: null }
      const live = chipsRef.current.filter((c) => c.status !== 'refused')
      const tooMany = chatFilesRefusal([...live, chip])
      if (tooMany) {
        set((list) => [...list, { ...chip, status: 'refused', message: tooMany.message }])
        continue
      }
      set((list) => [...list, chip])
      ;(async () => {
        let got
        try { got = await read(file) } catch { got = { refused: { message: uploadFailedWords(chip.name) } } }
        if (!alive(chip.id)) return
        if (got.refused || !got.kind) {
          patch(chip.id, { status: 'refused', message: got.refused?.message || chatFileWords().wrongKind(chip.name) })
          return
        }
        const chars = Number.isFinite(got.chars) ? got.chars : null
        const ready = { ...chip, kind: got.kind, chars }
        patch(chip.id, { kind: got.kind, chars })
        await send(ready)
      })()
    }
  }, [enabled, read, send, set, patch])

  const removeChip = useCallback((id) => {
    const chip = chipsRef.current.find((c) => c.id === id)
    set((list) => list.filter((c) => c.id !== id))
    if (chip?.ref) remove([chip.ref])
  }, [remove, set])

  const retry = useCallback((id) => {
    const chip = chipsRef.current.find((c) => c.id === id)
    if (chip?.status === 'failed' && chip.kind) send(chip)
  }, [send])

  /** The ready files' references for the message being sent; their chips leave the box. Null while any is busy. */
  const take = useCallback(() => {
    const list = chipsRef.current
    if (list.some((c) => c.status === 'reading' || c.status === 'uploading')) return null
    const ready = list.filter((c) => c.status === 'ready')
    set(list.filter((c) => c.status !== 'ready'))
    return ready.map((c) => ({ ref: c.ref, name: c.name, type: c.kind.type, size: c.size }))
  }, [set])

  /** Empty the box; an uploaded file waiting in it is removed from the bucket. */
  const clear = useCallback(({ keepInBucket = false } = {}) => {
    const refs = chipsRef.current.map((c) => c.ref).filter(Boolean)
    set([])
    if (!keepInBucket) remove(refs)
  }, [remove, set])

  // Signed out or switched off: the box empties (its uploads stay for the sweep: the session may be gone).
  useEffect(() => { if (!enabled) clear({ keepInBucket: true }) }, [enabled, clear])

  const busy = chips.some((c) => c.status === 'reading' || c.status === 'uploading')
  const ready = chips.some((c) => c.status === 'ready')
  return { chips, add, remove: removeChip, retry, take, clear, busy, ready }
}
