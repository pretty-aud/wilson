// =============================================================================
// useDueReminders — the pet shows a person's due reminders while the app is
// open, until their Slack is linked (then a reminder comes by direct message
// instead). A reminder is the person's own: `reminders` lets its owner alone
// read it, and Done writes its `done_at`.
//
// It reads when the app opens and every few minutes. Where the table is not
// there yet, it shows nothing. Where the Slack link function is not there
// yet, no link can exist, so it shows them. Any other failure of that call
// leaves the list as it was: a linked person must not get the reminder twice.
// An answer that lands after the person signed out or changed is dropped.
// On the dev fixtures (dev builds only) the fixtures' store answers
// (the fixtures' assistantFixtures.js).
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../cloud/auth/supabaseClient'
import { devFixtures, devFixturesActive } from '../dev/devFixtures'

// Dev fixtures (dev builds only): the person's reminders come from the fixtures' store. With the fixtures on and
// it missing (they failed to load) there is nothing to read, and nothing is sent.
const remindersClient = () => (import.meta.env.DEV && devFixtures()?.assistant?.client) || (import.meta.env.DEV && devFixturesActive() ? null : supabase)

export const REMINDER_CHECK_MS = 5 * 60 * 1000
const SHOWN_AT_ONCE = 5
/** The codes of a function the database does not have (PostgREST's and Postgres's). */
const NO_SUCH_FUNCTION = new Set(['PGRST202', '42883'])

/**
 * @param {object} p
 * @param {boolean} p.enabled      signed in on the cloud store
 * @param {string|null} p.userId   whose reminders (a change of person drops what was read)
 * @param {object} [p.client]      tests: a fake of the Supabase client
 * @param {() => number} [p.now]
 */
export function useDueReminders({ enabled, userId, client = remindersClient(), now = Date.now, everyMs = REMINDER_CHECK_MS }) {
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
    if (!enabled || !userId || !clientRef.current) { setDue([]); return }
    try {
      // Slack linked: the reminder goes to the person's direct messages, not here.
      const link = await clientRef.current.rpc('slack_identity_mine')
      if (mine !== seq.current) return
      if (link?.error) {
        if (!NO_SUCH_FUNCTION.has(String(link.error.code || ''))) return
      } else if (Array.isArray(link?.data) && link.data.some((r) => r?.state === 'linked')) {
        setDue([])
        return
      }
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
    if (!clientRef.current) return
    try {
      await clientRef.current.from('reminders').update({ done_at: new Date(nowRef.current()).toISOString() }).eq('id', id)
    } catch { /* read again later */ }
  }, [])

  return { due, done }
}
