// =============================================================================
// useNotesPage — one notes page (the assistant's track, build 5): read it,
// keep what the person types, save it, and merge when someone else saved
// first, so that two writers never overwrite each other.
//
// ONE SAVE LOOP PER PAGE. The page's state and its save loop live in a
// session kept for the page's key (who, which page) for as long as the app
// runs, not in a component. A panel that closes with unsaved words goes on
// saving them; a panel that opens again on the page shows the same session
// (the words still being saved, or the ones a failed save kept) and never
// starts a second loop beside the first, which would save the same words
// twice. A page with nothing pending is read afresh when it opens.
//
//   Saving   1.2 seconds after the last key, and at once when the box is
//            left or the panel closed (flush), through `save(baseRevision,
//            body)`, which saves only while the page is still at
//            baseRevision. Words typed while a save is out wait for the
//            1.2 seconds again: saves are not sent back to back.
//   Merging  a refused save brings back the newer page. Its text and this
//            window's are merged from the text both started from (merge3)
//            and saved again on top of the newer revision, up to four times
//            in a row before it says so. The merged words are drawn at once,
//            so a key pressed next lands on them; a key that still met the
//            old words is merged onto the new ones.
//   Lost answers  a save whose answer never came (the network failed) may
//            have been stored. If a later save is refused with exactly those
//            words, they are this window's own, taken as the base, not
//            merged as someone else's.
//   Live     refresh() reads the page again when it changed elsewhere, and
//            takes it only if it is newer than what this window has, while
//            nothing is unsaved or saving.
//
// The save line's four words (her plan): Saved, Not saved yet, Saving, Not
// saved (with what failed, and Try again).
// =============================================================================

import { useCallback, useEffect, useLayoutEffect, useReducer } from 'react'
import { flushSync } from 'react-dom'
import { diffHunks, merge3, splitLines } from './notesMerge'
import { NotesError } from './notesErrors'

export const SAVE_DELAY_MS = 1200
const MAX_CONFLICTS = 4
const MAX_ROUNDS = 12

export const SAVE_WORDS = Object.freeze({
  saved: 'Saved',
  dirty: 'Not saved yet',
  saving: 'Saving',
  failed: 'Not saved',
})

// The sessions, by page key, for this run of the app: never written to disk.
const sessions = new Map()

/** Tests only. */
export function __resetNotesDrafts() {
  for (const s of sessions.values()) clearTimeout(s.timer)
  sessions.clear()
}

function sessionFor(key) {
  let s = sessions.get(key)
  if (!s) {
    s = {
      key,
      status: 'new', // new | loading | ready | error | absent
      loadError: null,
      text: '',
      shown: '', // what the text box last drew
      base: '',
      revision: 0,
      meta: { revision: 0, updatedAt: null, updatedBy: null },
      saveState: 'saved',
      saveError: null,
      saving: false,
      pending: null, // a save asked for while one was out: 'timer' or 'flush'
      timer: null,
      uncertain: new Set(), // words sent whose answer never came
      loadSeq: 0,
      saveSeq: 0,
      load: null,
      save: null,
      views: new Set(),
      carets: new Map(), // each view's way to keep its own caret, by view
    }
    sessions.set(key, s)
  }
  return s
}

// The words a lost save sent, found inside a newer page: every line with words
// that it added to the base is there, in order. Then it was stored, and
// someone saved on top of it.
function keptIn(base, sent, newer) {
  const b = splitLines(sent)
  const added = []
  for (const h of diffHunks(splitLines(base), b)) {
    for (let i = h.bStart; i < h.bEnd; i++) if (b[i].trim() !== '') added.push(b[i])
  }
  if (!added.length) return false
  const n = splitLines(newer)
  let at = 0
  for (const line of added) {
    while (at < n.length && n[at] !== line) at++
    if (at === n.length) return false
    at++
  }
  return true
}

// The last few lost saves are enough to know one's own words again.
const MAX_UNCERTAIN = 4

const dirty = (s) => s.text !== s.base
const notify = (s) => { for (const draw of s.views) draw() }

function setMeta(s, page) {
  s.meta = { revision: page.revision, updatedAt: page.updatedAt ?? null, updatedBy: page.updatedBy ?? null }
}

function setSaveState(s, state, error = null) {
  s.saveState = state
  s.saveError = error
  notify(s)
}

// Words that did not come from the keyboard (a merge, the page as stored, a
// newer page): drawn at once, so the next key lands on them.
function replace(s, next) {
  if (next === s.text) return
  // Each view keeps its own caret; only the one being written in moves it.
  for (const keep of s.carets.values()) keep?.(s.text, next)
  s.text = next
  if (s.views.size) flushSync(() => notify(s))
}

function schedule(s) {
  clearTimeout(s.timer)
  s.timer = setTimeout(() => { s.timer = null; runSave(s, 'timer') }, SAVE_DELAY_MS)
}

async function runSave(s, how = 'flush') {
  if (how === 'flush') { clearTimeout(s.timer); s.timer = null }
  if (s.saving) {
    s.pending = how === 'flush' || s.pending === 'flush' ? 'flush' : 'timer'
    return
  }
  if (!dirty(s)) {
    if (s.saveState !== 'saved') setSaveState(s, 'saved')
    return
  }
  if (typeof s.save !== 'function') return
  s.saving = true
  setSaveState(s, 'saving')
  try {
    let conflicts = 0
    for (let round = 0; round < MAX_ROUNDS && dirty(s); round++) {
      const sent = s.text
      s.saveSeq++
      let res
      try {
        res = await s.save(s.revision, sent)
      } catch (err) {
        // No answer from the database (the network): the words may be stored.
        if (err?.code == null && !err?.absent) {
          s.uncertain.delete(sent)
          s.uncertain.add(sent)
          if (s.uncertain.size > MAX_UNCERTAIN) s.uncertain.delete(s.uncertain.values().next().value)
        }
        throw err
      }
      if (res?.saved) {
        s.uncertain.clear()
        const stored = typeof res.body === 'string' ? res.body : sent
        s.base = stored
        s.revision = res.revision
        setMeta(s, res)
        if (s.text === sent) replace(s, stored)
        // Typed while it saved: the 1.2 seconds decide, unless the panel is shut.
        if (dirty(s) && s.views.size) break
        continue
      }
      if (typeof res?.body !== 'string') throw new NotesError('The page came back without its text. Try again.')
      const newer = res.body
      if (s.uncertain.has(newer)) {
        // This window's own earlier save, whose answer was lost: the base now.
        s.uncertain.clear()
        s.base = newer
        s.revision = res.revision
        setMeta(s, res)
        continue
      }
      // Someone saved first: merge from the text both started from. A lost
      // save of ours found inside their page is where theirs started.
      const ours = [...s.uncertain].reverse().find((u) => keptIn(s.base, u, newer))
      if (ours != null) s.uncertain.clear()
      conflicts++
      const merged = merge3(ours ?? s.base, s.text, newer)
      s.base = newer
      s.revision = res.revision
      setMeta(s, res)
      replace(s, merged)
      if (conflicts >= MAX_CONFLICTS && dirty(s)) {
        throw new NotesError('Someone else keeps saving this page. Your text is kept here: try again.')
      }
    }
    setSaveState(s, dirty(s) ? 'dirty' : 'saved')
    // Typed while it saved: that key's own 1.2 seconds still run, or ran out
    // meanwhile (saved at once below); never started again from the answer.
    if (dirty(s) && !s.timer && !s.pending) schedule(s)
  } catch (err) {
    setSaveState(s, 'failed', err?.message || String(err))
  } finally {
    s.saving = false
    const pending = s.pending
    s.pending = null
    if (dirty(s)) {
      // The last key's 1.2 seconds ran out during the save: no more waiting.
      const quiet = pending === 'timer' && !s.timer
      if (pending === 'flush' || (!s.views.size && s.saveState !== 'failed')) runSave(s, 'flush')
      else if (quiet && s.saveState !== 'failed') runSave(s, 'timer')
      else if (quiet) schedule(s)
    }
    notify(s)
  }
}

async function loadInto(s) {
  const seq = ++s.loadSeq
  s.status = 'loading'
  s.loadError = null
  notify(s)
  try {
    const page = await s.load()
    if (seq !== s.loadSeq) return
    if (s.saving || dirty(s)) {
      // Words typed meanwhile keep the session; their save merges with the page.
      s.status = 'ready'
      notify(s)
      return
    }
    s.base = page.body
    s.text = page.body
    s.revision = page.revision
    setMeta(s, page)
    s.saveState = 'saved'
    s.saveError = null
    s.status = 'ready'
  } catch (err) {
    if (seq !== s.loadSeq) return
    s.loadError = err?.message || String(err)
    s.status = err?.absent ? 'absent' : 'error'
  }
  notify(s)
}

async function refresh(s) {
  if (s.status !== 'ready' || s.saving || dirty(s) || typeof s.load !== 'function') return
  const savesBefore = s.saveSeq
  let page
  try {
    page = await s.load()
  } catch {
    return // a failed quiet read changes nothing; the next save or opening says what failed
  }
  if (s.saving || dirty(s) || s.saveSeq !== savesBefore) return
  if (!(page.revision > s.revision)) return // only a newer page
  s.base = page.body
  s.revision = page.revision
  setMeta(s, page)
  replace(s, page.body)
  notify(s)
}

export function useNotesPage({ pageKey, load, save, onReplace = null }) {
  // The session of the page this view shows now: another page key is
  // another session, never the last page's.
  const s = sessionFor(pageKey)
  const [, draw] = useReducer((n) => n + 1, 0)

  // The newest view's ways to read and save; this view's way to keep its caret.
  useEffect(() => {
    s.load = load
    s.save = save
    if (s.views.has(draw)) s.carets.set(draw, onReplace)
  })

  useLayoutEffect(() => { s.shown = s.text })

  useEffect(() => {
    s.views.add(draw)
    s.carets.set(draw, onReplace)
    if (dirty(s) || s.saving) {
      // Words still being saved, or kept by a failed save: shown, and saved.
      if (s.status !== 'ready') { s.status = 'ready'; notify(s) }
      if (!s.saving) runSave(s, 'flush')
    } else if (s.status === 'ready') {
      // Open already, or opened before: read again quietly, taking only a
      // newer page; another view of it is never blanked.
      refresh(s)
    } else {
      loadInto(s)
    }
    return () => {
      s.views.delete(draw)
      s.carets.delete(draw)
      // Leaving with unsaved words: the session saves them now, alone.
      if (dirty(s)) runSave(s, 'flush')
    }
  }, [s]) // eslint-disable-line react-hooks/exhaustive-deps -- onReplace is kept by the effect above

  const setText = useCallback((value) => {
    let next = String(value ?? '')
    // A key that met words the box had not drawn yet lands on the new ones.
    if (s.shown !== s.text) next = merge3(s.shown, next, s.text)
    s.text = next
    s.shown = next
    if (!dirty(s)) {
      clearTimeout(s.timer)
      s.timer = null
      if (!s.saving) { s.saveState = 'saved'; s.saveError = null }
      notify(s)
      return
    }
    if (!s.saving) { s.saveState = 'dirty'; s.saveError = null }
    notify(s)
    schedule(s)
  }, [s])

  const flush = useCallback(() => { runSave(s, 'flush') }, [s])
  const reload = useCallback(() => loadInto(s), [s])
  const doRefresh = useCallback(() => refresh(s), [s])

  return {
    status: s.status === 'new' ? 'loading' : s.status,
    loadError: s.loadError,
    text: s.text,
    setText,
    meta: s.meta,
    saveState: s.saveState,
    saveError: s.saveError,
    flush,
    retry: flush,
    reload,
    refresh: doRefresh,
  }
}
