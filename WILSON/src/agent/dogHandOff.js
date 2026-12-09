// =============================================================================
// dogHandOff — the assistant's "Open D.O.G. with this".
//
// The reply's open_dog action carries the context text and the files the
// person attached in the chat (references into their own folder of the
// assistant-files bucket). The chat box brings each file down with the
// person's own session, leaves the hand-off here, and goes to D.O.G., which
// takes it when it is drawn (or at once, if it already is): the text goes into
// its context box, after anything already there, and the files into its
// files. Nothing is generated: the person presses Generate there, with their
// own prompt boxes.
// =============================================================================

import { supabase } from '../cloud/auth/supabaseClient'
import { CHAT_FILES_BUCKET, parseChatFilePath } from '../../supabase/functions/_shared/chatFileLimits.ts'

/** The kinds D.O.G.'s own upload takes (DeckOutlineGenerator.jsx, handleFileUpload). */
const DOG_TAKES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'text/plain', 'text/markdown'])

export const DOG_HANDOFF_EVENT = 'wilson:open-dog'

let waiting = null

/** Leave a hand-off for D.O.G. and tell it, if it is listening. */
export function handOffToDog({ context, files }) {
  waiting = { context: String(context || ''), files: Array.isArray(files) ? files : [] }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(DOG_HANDOFF_EVENT))
}

/** D.O.G. takes the waiting hand-off, once. */
export function takeDogHandOff() {
  const h = waiting
  waiting = null
  return h
}

/** The text D.O.G.'s context box holds after a hand-off: what was there, then the new text. */
export function contextAfterHandOff(before, added) {
  const a = String(added || '').trim()
  if (!a) return before
  const b = String(before || '').trimEnd()
  return b ? `${b}\n\n${a}` : a
}

/**
 * Bring the action's files down as File objects, with the person's own
 * session. Only references in the person's own folder are fetched. Answers
 * { files, missing } with the names that could not be brought.
 */
export async function filesForDog(refs, { userId, client = supabase } = {}) {
  const files = []
  const missing = []
  for (const f of refs || []) {
    const parts = parseChatFilePath(f?.ref)
    const name = String(f?.name || 'file')
    if (!parts || parts.userId !== userId || !DOG_TAKES.has(parts.kind.type)) { missing.push(name); continue }
    try {
      const { data, error } = await client.storage.from(CHAT_FILES_BUCKET).download(f.ref)
      if (error || !data) { missing.push(name); continue }
      files.push(new File([data], name, { type: parts.kind.type }))
    } catch {
      missing.push(name)
    }
  }
  return { files, missing }
}
