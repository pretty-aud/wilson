// =============================================================================
// useNotesPage — one notes page in one window (the assistant's track, build 5):
// read it, keep what the person types, save it, and merge when someone else
// saved first, so that two writers never overwrite each other.
//
//   Saving   after 1.2 seconds without typing, and at once when the text box
//            is left (flush), through the caller's `save(baseRevision, body)`,
//            which saves only while the page is still at baseRevision.
//   Merging  a refused save brings back the newer page. Its text and this
//            window's are merged from the text both started from (merge3:
//            changes in different places both land; on the same lines both
//            are kept) and saved again on top of the newer revision, up to
//            four times in a row before it says so.
//   Never lost  what was typed and not saved stays in this window, and in a
//            draft kept for the session under the page's key: closing the
//            panel, or a failed save, does not lose it, and the page opens
//            with it again and saves it.
//
// One page per mounted instance: the caller gives the component a React key
// for the page, so a different page is a fresh instance and nothing of one
// page's save can land in another's.
//
// The save line's four words (her plan): Saved, Not saved yet, Saving, Not
// saved (with what failed, and Try again).
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import { merge3 } from './notesMerge'
import { NotesError } from './notesErrors'

export const SAVE_DELAY_MS = 1200
const MAX_CONFLICTS = 4
const MAX_ROUNDS = 12

// Unsaved text by page key, for this session only: never written to disk.
const drafts = new Map()

/** Tests only. */
export function __resetNotesDrafts() { drafts.clear() }

export const SAVE_WORDS = Object.freeze({
  saved: 'Saved',
  dirty: 'Not saved yet',
  saving: 'Saving',
  failed: 'Not saved',
})

export function useNotesPage({ pageKey, load, save, onReplace = null }) {
  const [status, setStatus] = useState('loading') // loading | ready | error | absent
  const [loadError, setLoadError] = useState(null)
  const [text, setTextState] = useState('')
  const [meta, setMeta] = useState({ revision: 0, updatedAt: null, updatedBy: null })
  const [saveState, setSaveState] = useState('saved')
  const [saveError, setSaveError] = useState(null)

  const textRef = useRef('')
  const baseRef = useRef('')
  const revRef = useRef(0)
  const savingRef = useRef(false)
  const againRef = useRef(false)
  const timerRef = useRef(null)
  const mountedRef = useRef(true)
  const loadRef = useRef(load)
  const saveRef = useRef(save)
  const replaceRef = useRef(onReplace)
  const runSaveRef = useRef(null)
  const loadSeqRef = useRef(0)

  useEffect(() => {
    loadRef.current = load
    saveRef.current = save
    replaceRef.current = onReplace
  })

  const keep = useCallback(() => {
    if (textRef.current === baseRef.current) drafts.delete(pageKey)
    else drafts.set(pageKey, { text: textRef.current, base: baseRef.current, revision: revRef.current })
  }, [pageKey])

  // Text that did not come from the keyboard (a merge, the page as stored).
  const replaceText = useCallback((next) => {
    if (next === textRef.current) return
    replaceRef.current?.(textRef.current, next)
    textRef.current = next
    if (mountedRef.current) setTextState(next)
  }, [])

  const noteMeta = useCallback((page) => {
    if (mountedRef.current) setMeta({ revision: page.revision, updatedAt: page.updatedAt ?? null, updatedBy: page.updatedBy ?? null })
  }, [])

  const runSave = useCallback(async () => {
    clearTimeout(timerRef.current)
    timerRef.current = null
    if (savingRef.current) { againRef.current = true; return }
    if (textRef.current === baseRef.current) {
      drafts.delete(pageKey)
      if (mountedRef.current) { setSaveState('saved'); setSaveError(null) }
      return
    }
    savingRef.current = true
    if (mountedRef.current) { setSaveState('saving'); setSaveError(null) }
    try {
      let conflicts = 0
      for (let round = 0; round < MAX_ROUNDS && textRef.current !== baseRef.current; round++) {
        const sent = textRef.current
        const res = await saveRef.current(revRef.current, sent)
        if (res.saved) {
          baseRef.current = res.body
          revRef.current = res.revision
          noteMeta(res)
          // The page as stored, when nothing was typed while it saved.
          if (textRef.current === sent) replaceText(res.body)
          continue
        }
        // Someone saved first: merge from the text both started from.
        conflicts++
        const merged = merge3(baseRef.current, textRef.current, res.body)
        baseRef.current = res.body
        revRef.current = res.revision
        noteMeta(res)
        replaceText(merged)
        keep()
        if (conflicts >= MAX_CONFLICTS && textRef.current !== baseRef.current) {
          throw new NotesError('Someone else keeps saving this page. Your text is kept here: try again.')
        }
      }
      keep()
      if (mountedRef.current) setSaveState(textRef.current === baseRef.current ? 'saved' : 'dirty')
      if (textRef.current !== baseRef.current && mountedRef.current) {
        timerRef.current = setTimeout(() => runSaveRef.current?.(), SAVE_DELAY_MS)
      }
    } catch (err) {
      keep()
      if (mountedRef.current) {
        setSaveState('failed')
        setSaveError(err?.message || String(err))
      }
    } finally {
      savingRef.current = false
      if (againRef.current) {
        againRef.current = false
        if (textRef.current !== baseRef.current) runSaveRef.current?.()
      }
    }
  }, [pageKey, keep, noteMeta, replaceText])

  useEffect(() => { runSaveRef.current = runSave }, [runSave])

  const reload = useCallback(async () => {
    const seq = ++loadSeqRef.current
    setStatus('loading')
    setLoadError(null)
    try {
      const page = await loadRef.current()
      if (!mountedRef.current || seq !== loadSeqRef.current) return
      const draft = drafts.get(pageKey)
      noteMeta(page)
      if (draft && draft.text !== page.body) {
        // Typed here before and not saved: keep it, and save it now (a merge
        // if the page moved on meanwhile).
        baseRef.current = draft.base
        revRef.current = draft.revision
        textRef.current = draft.text
        setTextState(draft.text)
        setStatus('ready')
        setSaveState('dirty')
        runSaveRef.current?.()
        return
      }
      drafts.delete(pageKey)
      baseRef.current = page.body
      revRef.current = page.revision
      textRef.current = page.body
      setTextState(page.body)
      setSaveState('saved')
      setStatus('ready')
    } catch (err) {
      if (!mountedRef.current || seq !== loadSeqRef.current) return
      setLoadError(err?.message || String(err))
      setStatus(err?.absent ? 'absent' : 'error')
    }
  }, [pageKey, noteMeta])

  useEffect(() => {
    mountedRef.current = true
    reload()
    return () => {
      mountedRef.current = false
      clearTimeout(timerRef.current)
      // Leaving with unsaved text: save it now; the draft keeps it if that fails.
      if (textRef.current !== baseRef.current) {
        keep()
        runSaveRef.current?.()
      }
    }
  }, [reload, keep])

  const setText = useCallback((next) => {
    const value = String(next ?? '')
    textRef.current = value
    setTextState(value)
    keep()
    clearTimeout(timerRef.current)
    timerRef.current = null
    if (value === baseRef.current) {
      if (!savingRef.current) { setSaveState('saved'); setSaveError(null) }
      return
    }
    if (!savingRef.current) { setSaveState('dirty'); setSaveError(null) }
    timerRef.current = setTimeout(() => runSaveRef.current?.(), SAVE_DELAY_MS)
  }, [keep])

  const flush = useCallback(() => runSaveRef.current?.(), [])

  // Someone saved this page elsewhere (a live event): read it again, quietly.
  // Not while this window has unsaved text or is saving: its next save merges.
  const refresh = useCallback(async () => {
    if (status !== 'ready' || savingRef.current || textRef.current !== baseRef.current) return
    try {
      const page = await loadRef.current()
      if (!mountedRef.current || savingRef.current || textRef.current !== baseRef.current) return
      if (page.revision === revRef.current) return
      baseRef.current = page.body
      revRef.current = page.revision
      noteMeta(page)
      replaceText(page.body)
    } catch {
      // A failed quiet read changes nothing; the next save or opening says what failed.
    }
  }, [status, noteMeta, replaceText])

  return {
    status,
    loadError,
    text,
    setText,
    meta,
    saveState,
    saveError,
    flush,
    retry: flush,
    reload,
    refresh,
  }
}
