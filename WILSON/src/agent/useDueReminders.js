// =============================================================================
// useDueReminders — the pet shows a person's due reminders while the app is
// open, until their Slack is linked (then a reminder comes by direct message
// instead). A reminder is the person's own: `reminders` lets its owner alone
// read it, and Done writes its `done_at`.
//
// It reads when the app opens and every few minutes. Where the table or the
// Slack link function is not there yet, it shows nothing rather than guess.
// An answer that lands after the person signed out or changed is dropped.
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../cloud/auth/supabaseClient'

export const REMINDER_CHECK_MS = 5 * 60 * 1000
const SHOWN_AT_ONCE = 5

/**
 * @param {object} p
 * @param {boolean} p.enabled      signed in on the cloud store
 * @param {string|null} p.userId   whose reminders (a change of person drops what was read)
 * @param {object} [p.client]      tests: a fake of the Supabase client
 * @param {() => number} [p.now]
 */
export function useDueReminders({ enabled, userId, client = supabase, now = Date.now, everyMs = REMINDER_CHECK_MS }) {
  const [due, setDue] = useState([])
  const seq = useRef(0)
  // The client and the clock are read through refs: a caller that passes a new
  // function each render must not make every render read again.
  const clientRef = useRef(client)
  clientRef.current = client
  const nowRef = useRef(now)
  nowRef.current = now

  const load = useCallback(async () => {
    const mine = ++seq.current
    if (!enabled || !userId) { setDue([]); return }
    try {
      // Slack linked: the reminder goes to the person's direct messages, not here.
      const link = await clientRef.current.rpc('slack_identity_mine')
      if (mine !== seq.current) return
      if (!link?.error && Array.isArray(link?.data) && link.data.some((r) => r?.state === 'linked')) { setDue([]); return }
      const { data, error } = await clientRef.current.from('reminders')
        .select('id, body, due_at')
        .is('done_at', null)
        .lte('due_at', new Date(nowRef.current()).toISOString())
        .order('due_at', { ascending: true })
        .limit(SHOWN_AT_ONCE)
      if (mine !== seq.current) return
      setDue(!error && Array.isArray(data) ? data : [])
    } catch {
      if (mine === seq.current) setDue([])
    }
  }, [enabled, userId])

  // A different person: the last one's reminders leave the pet at once.
  useEffect(() => { setDue([]) }, [userId])

  useEffect(() => {
    load()
    if (!enabled || !userId) return undefined
    const t = setInterval(load, everyMs)
    return () => { clearInterval(t); seq.current += 1 }
  }, [enabled, userId, load, everyMs])

  /** Done: the reminder leaves the pet at once; a failed write brings it back at the next read. */
  const done = useCallback(async (id) => {
    setDue((list) => list.filter((r) => r.id !== id))
    try {
      await clientRef.current.from('reminders').update({ done_at: new Date(nowRef.current()).toISOString() }).eq('id', id)
    } catch { /* read again later */ }
  }, [])

  return { due, done }
}
