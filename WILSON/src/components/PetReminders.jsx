// =============================================================================
// PetReminders: the signed-in person's own reminders that are due, not done
// and not sent, shown in the pet's panel with a Done button. It works with
// no Slack at all: a reminder that Slack delivered is marked sent by the
// timer and leaves this list (once the read carries sent_at); one that was
// not (no Slack, no confirmed link) stays here until it is done.
//
// The reads and the Done are the Pipeline Overview's own (one copy):
// overviewReads.myOpenReminders and overviewReads.setReminderDone. The
// database answers only the person's own rows. Not on the cloud, not signed
// in, or not on this server yet: nothing is shown.
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'

// Loaded when first needed, so the pet does not make a database client by being drawn.
const OVERVIEW_READS = () => import('../pipeline/overview/overviewReads').then((m) => m.overviewReads)

const REFRESH_MS = 5 * 60 * 1000
const NOW = () => Date.now()

/** Due by now, not done, not sent. */
export function dueForPet(rows, nowMs) {
  return (Array.isArray(rows) ? rows : []).filter((r) => {
    if (!r || r.done_at || r.sent_at) return false
    const at = Date.parse(r.due_at || '')
    return Number.isFinite(at) && at <= nowMs
  })
}

export default function PetReminders({ enabled, isDarkPage, reads = null, now = NOW }) {
  const [rows, setRows] = useState([])
  const [busy, setBusy] = useState(null)
  const [words, setWords] = useState(null)
  // Marked done here: an older read that lands after Done never brings one back.
  const finished = useRef(new Set())

  const load = useCallback(async () => {
    try {
      const r = reads ?? await OVERVIEW_READS()
      setRows(dueForPet(await r.myOpenReminders(), now()).filter((x) => !finished.current.has(x.id)))
    } catch {
      setRows([]) // not on this server, or not readable now: the pet says nothing
    }
  }, [reads, now])

  useEffect(() => {
    if (!enabled) { setRows([]); return undefined }
    load()
    const t = setInterval(load, REFRESH_MS)
    return () => clearInterval(t)
  }, [enabled, load])

  const done = async (id) => {
    setBusy(id)
    setWords(null)
    try {
      const r = reads ?? await OVERVIEW_READS()
      await r.setReminderDone(id, new Date(now()).toISOString())
      finished.current.add(id)
      setRows((list) => list.filter((r) => r.id !== id))
    } catch (err) {
      setWords(err?.message || 'The reminder could not be changed.')
    } finally {
      setBusy(null)
    }
  }

  if (!enabled || rows.length === 0) return null
  const tone = isDarkPage
    ? { background: '#1c1917', borderColor: '#f97316', color: '#fdba74' }
    : { background: '#fff7ed', borderColor: '#ea580c', color: '#7c2d12' }
  return (
    <div className="px-3 py-2.5 rounded-control border text-caption font-mono space-y-1.5" style={tone} role="region" aria-label="Your reminders">
      <strong>Due now</strong>
      {rows.map((r) => (
        <div key={r.id} className="flex items-start justify-between gap-2">
          <span className="break-words">{r.body}</span>
          <button
            type="button"
            className="shrink-0 underline"
            disabled={busy === r.id}
            onClick={() => done(r.id)}
          >
            Done
          </button>
        </div>
      ))}
      {words && <p role="alert">{words}</p>}
    </div>
  )
}
