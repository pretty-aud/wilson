// =============================================================================
// A project's money on the deal: Bid budget (what the client pays), Actual
// budget (what it really cost), "Over by ..." when the actual is larger, the
// award chance while the bid is open, and the payment schedule.
//
// 🚨 Drawn ONLY for the project's money audience, by a host that asked
// useMoneyAccess first. Mounting this component IS the money request: it
// reads the deal and the payments, each its own request. Nobody else gets a
// label, a dash or a lock — the host draws nothing.
//
// The two typed numbers are never overwritten by themselves. Where
// R.A.B.B.I.T.'s own figure is known, it sits beside the typed one with "Use
// this", which copies it in. The award chance is never multiplied into a
// figure: "$80,000 at 60%". Amounts are in the project's own currency.
// =============================================================================

import { useEffect, useRef, useState } from 'react'
import { Plus, X } from 'lucide-react'
import { Badge, Button, Field, IconButton, Input, useOptionalToast } from '../../ui'
import { moneyText } from '../ui/moneyList'
import { usePipelineData } from '../data/PipelineDataContext'
import { PIPELINE_UNAVAILABLE_WORDS, wordsOf } from '../data/errors'
import { FIELD_HINT, FIELD_LABEL, isOpenBid } from '../data/fields'
import { overBy, paymentState, paymentTotals } from '../../../supabase/functions/_shared/pipelineCompute.ts'
import { useViewerClock } from '../viewerClock'
import { paymentBar } from './paymentFigures'
import { RabbitFiguresReader } from './rabbitFigures'

const toDraft = (v) => (v == null ? '' : String(v))

export const PAID_AHEAD_WORDS = 'A payment is marked paid on the day it was paid: today or a day before.'

/** The person's own today (YYYY-MM-DD), in their time zone, from its parts (no locale's layout). */
export function todayIn(clock) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: clock?.timeZone || undefined, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(clock?.now ?? new Date())
    const part = (type) => parts.find((p) => p.type === type)?.value
    return `${part('year')}-${part('month')}-${part('day')}`
  } catch {
    return new Date().toISOString().slice(0, 10)
  }
}

/** A number typed in place: saved on Enter or leaving the field; Escape puts it back. */
function NumberField({ label, hint = null, value, onSave, max = null, integer = false, suffix = null }) {
  const [draft, setDraft] = useState(toDraft(value))
  const [editing, setEditing] = useState(false)
  const [problem, setProblem] = useState(null)
  useEffect(() => { if (!editing) setDraft(toDraft(value)) }, [value, editing])
  function commit() {
    const t = draft.trim()
    const n = t === '' ? null : Number(t)
    if (n !== null && (!Number.isFinite(n) || n < 0 || (max != null && n > max))) {
      setProblem(max != null ? `Type a number from 0 to ${max}.` : 'Type a number of 0 or more.')
      setDraft(toDraft(value))
      return
    }
    setProblem(null)
    const next = n == null ? null : (integer ? Math.round(n) : Math.round(n * 100) / 100)
    if (next !== (value ?? null)) onSave(next)
  }
  return (
    <Field label={label} hint={problem || hint}>
      <span className="pipe-number">
        <Input type="number" size="sm" value={draft} onChange={setDraft}
          onFocus={() => setEditing(true)} onBlur={() => setEditing(false)} onCommit={commit}
          min={0} max={max ?? undefined} step={integer ? 1 : 'any'} />
        {suffix}
      </span>
    </Field>
  )
}

/** A payment's date, saved on Enter or leaving it; emptied, it is no date. */
function PaymentDate({ value, onSave, label, max = undefined }) {
  const [draft, setDraft] = useState(toDraft(value))
  const [editing, setEditing] = useState(false)
  useEffect(() => { if (!editing) setDraft(toDraft(value)) }, [value, editing])
  function commit() {
    const next = draft || null
    if (next !== (value || null)) onSave(next)
  }
  return (
    <Input type="date" size="sm" value={draft} onChange={setDraft} aria-label={label} max={max}
      onFocus={() => setEditing(true)} onBlur={() => setEditing(false)} onCommit={commit} />
  )
}

/** One field of a payment, text or a number, saved on Enter or leaving it. */
function PaymentInput({ value, onSave, type = 'text', label }) {
  const [draft, setDraft] = useState(toDraft(value))
  const [editing, setEditing] = useState(false)
  useEffect(() => { if (!editing) setDraft(toDraft(value)) }, [value, editing])
  function commit() {
    if (type === 'number') {
      const n = Number(draft)
      if (draft.trim() === '' || !Number.isFinite(n) || n < 0) { setDraft(toDraft(value)); return }
      const next = Math.round(n * 100) / 100
      if (next !== Number(value)) onSave(next)
      return
    }
    const next = draft.trim()
    if (next !== (value || '')) onSave(next)
  }
  return (
    <Input type={type} size="sm" value={draft} onChange={setDraft} aria-label={label}
      onFocus={() => setEditing(true)} onBlur={() => setEditing(false)} onCommit={commit}
      min={type === 'number' ? 0 : undefined} step={type === 'number' ? 'any' : undefined} />
  )
}

/**
 * @param {object} p
 * @param {string} p.projectId
 * @param {string} p.currency                   the project's own (budget_currency)
 * @param {string|null} p.stage                 its stage: the award chance shows while the bid is open
 * @param {object|null} [p.budgetProject]       the project's row with its budget settings, for R.A.B.B.I.T.'s figures
 * @param {number} [p.refreshKey]               a live change of the deal or the payments moved it
 * @param {string|null} [p.title]               the project's title, for a refusal said after the panel closed
 */
export function DealMoney({ projectId, currency = 'USD', stage = null, budgetProject = null, refreshKey = 0, title = null }) {
  const data = usePipelineData()
  const toast = useOptionalToast()
  // Overdue and the totals are the calculations file's, on the person's own day.
  const clock = useViewerClock()
  const [deal, setDeal] = useState({ status: 'loading', row: null, error: null })
  const [pays, setPays] = useState({ status: 'loading', rows: [], error: null })
  const money = (v) => moneyText(v, currency)
  // R.A.B.B.I.T.'s bid total and actual cost (the Budget tab's Topsheet), read
  // once for this project; this card is drawn only for the money audience.
  const [rabbitFigures, setRabbitFigures] = useState(null)
  const today = todayIn(clock)

  // The figures as the server last answered them: a refused edit goes back to
  // these, never to another edit's figure that was itself never saved.
  const savedRow = useRef(null)
  const savedPays = useRef({})
  const keepPay = (row) => { if (row?.id) savedPays.current[row.id] = row }
  useEffect(() => {
    let alive = true
    const unread = (err) => (err?.code === 'pipeline_unavailable' ? 'unavailable' : 'failed')
    data.getDeal(projectId).then(
      (row) => { if (alive) { savedRow.current = row; setDeal({ status: 'ready', row, error: null }) } },
      (err) => { if (alive) setDeal({ status: unread(err), row: null, error: wordsOf(err) }) },
    )
    data.listPayments(projectId).then(
      (rows) => { if (alive) { savedPays.current = {}; rows.forEach(keepPay); setPays({ status: 'ready', rows, error: null }) } },
      (err) => { if (alive) setPays({ status: unread(err), rows: [], error: wordsOf(err) }) },
    )
    return () => { alive = false }
  }, [data, projectId, refreshKey])

  // One message per field, so a second refusal never hides the first. A
  // refusal that answers after the panel has closed goes to the app's toast.
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [failures, setFailures] = useState({})
  const clear = (key) => setFailures(f => (key in f ? Object.fromEntries(Object.entries(f).filter(([k]) => k !== key)) : f))
  const say = (key, words) => {
    if (mounted.current) setFailures(f => ({ ...f, [key]: words }))
    else toast?.push({ tone: 'danger', title: title ? `${title}: ${words}` : words, duration: 15000 })
  }

  // A typed number: shown at once. Refused, only that figure goes back, and
  // only while it still holds what this edit sent.
  async function saveDeal(key, value) {
    clear(key)
    setDeal(d => ({ ...d, row: { ...(d.row || { project_id: projectId }), [key]: value } }))
    try {
      const row = await data.saveDeal(projectId, { [key]: value })
      savedRow.current = row
      // Only this figure from the answer: another edit still on its way keeps
      // what was typed in it (a live change reads the whole row again).
      setDeal(d => ({ status: 'ready', row: { ...(d.row || {}), id: row.id, project_id: row.project_id, [key]: row[key] ?? null }, error: null }))
    } catch (err) {
      const back = savedRow.current?.[key] ?? null
      setDeal(d => (d.row && d.row[key] === value ? { ...d, row: { ...d.row, [key]: back } } : d))
      say(key, `${FIELD_LABEL[key]} was not saved: ${wordsOf(err)}`)
    }
  }

  const setPayment = (id, f) => setPays(s => ({ ...s, rows: s.rows.map(r => (r.id === id ? f(r) : r)) }))
  async function savePayment(row, key, value) {
    const slot = `payment:${row.id}:${key}`
    clear(slot)
    // Paid is a day that has come: a date ahead would read as paid and
    // overdue at once (the calculations count a payment from its paid date).
    if (key === 'paid_on' && value && value > today) { say(slot, PAID_AHEAD_WORDS); return }
    setPayment(row.id, r => ({ ...r, [key]: value }))
    try {
      const saved = await data.updatePayment(row.id, { [key]: value })
      keepPay(saved)
      setPayment(row.id, r => ({ ...r, [key]: saved[key] }))
    } catch (err) {
      // Back to the server's last answer, never to an earlier edit of this
      // field that was itself never saved.
      const back = savedPays.current[row.id]?.[key] ?? null
      setPayment(row.id, r => (r[key] === value ? { ...r, [key]: back } : r))
      say(slot, `The payment ${row.label || money(row.amount)} was not saved: ${wordsOf(err)}`)
    }
  }
  async function addPayment() {
    clear('payments')
    try {
      const next = Math.max(-1, ...pays.rows.map(r => Number(r.sort_order) || 0)) + 1
      const row = await data.addPayment(projectId, { label: '', amount: 0, sort_order: next })
      keepPay(row)
      setPays(s => ({ ...s, rows: [...s.rows, row] }))
    } catch (err) {
      say('payments', `The payment was not added: ${wordsOf(err)}`)
    }
  }
  async function removePayment(row) {
    clear('payments')
    try {
      const gone = await data.removePayment(row.id)
      setPays(s => ({ ...s, rows: s.rows.filter(r => r.id !== row.id) }))
      const toastId = toast?.push({
        tone: 'info',
        title: `Removed the payment ${gone.label || money(gone.amount)}.`,
        action: (
          <Button size="sm" variant="ghost" onClick={async () => {
            // Used once: the toast goes, so a second press cannot add it twice.
            toast.dismiss(toastId)
            try {
              const { id, label, amount, due, invoiced_on, paid_on, sort_order } = gone
              const back = await data.addPayment(projectId, { id, label, amount, due, invoiced_on, paid_on, sort_order })
              keepPay(back)
              setPays(s => ({ ...s, rows: [...s.rows, back] }))
            } catch (err) {
              say('payments', `The payment was not put back: ${wordsOf(err)}`)
            }
          }}>Undo</Button>
        ),
      })
    } catch (err) {
      say('payments', `The payment was not removed: ${wordsOf(err)}`)
    }
  }

  if (deal.status === 'loading' || pays.status === 'loading') return <p className="pipe-muted">Loading the deal…</p>
  // A server without the deal tables yet: quiet words, and no field to type in.
  if (deal.status === 'unavailable' || pays.status === 'unavailable') return <p className="pipe-muted">{PIPELINE_UNAVAILABLE_WORDS}</p>
  // A deal that could not be read: no empty fields that look like no figures.
  if (deal.status === 'failed') return <p className="pipe-field-error" role="alert">The deal could not be read: {deal.error}</p>
  const bid = deal.row?.bid_budget ?? null
  const actual = deal.row?.actual_budget ?? null
  const chance = deal.row?.award_chance ?? null
  const open = isOpenBid(stage)
  const over = overBy(bid, actual)
  const rabbitBid = rabbitFigures?.bid ?? null
  const rabbitActual = rabbitFigures?.actual ?? null
  const rows = [...pays.rows].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
  const totals = paymentTotals(rows, clock)
  const bar = paymentBar(totals, bid)

  return (
    <div className="pipe-deal">
      <RabbitFiguresReader projectId={projectId} project={budgetProject} onFigures={setRabbitFigures} />
      <div className="pipe-deal-numbers">
        <div className="pipe-deal-number">
          <NumberField label={FIELD_LABEL.bid_budget} hint={FIELD_HINT.bid_budget} value={bid}
            onSave={(v) => saveDeal('bid_budget', v)} suffix={<span className="pipe-muted">{currency}</span>} />
          {rabbitBid != null && (
            <p className="pipe-rabbit-figure">
              R.A.B.B.I.T. bid total {money(rabbitBid)}
              {Number(rabbitBid) !== Number(bid) && (
                <Button size="sm" variant="ghost" onClick={() => saveDeal('bid_budget', Math.round(Number(rabbitBid) * 100) / 100)}>Use this</Button>
              )}
            </p>
          )}
        </div>
        <div className="pipe-deal-number">
          <NumberField label={FIELD_LABEL.actual_budget} hint={FIELD_HINT.actual_budget} value={actual}
            onSave={(v) => saveDeal('actual_budget', v)} suffix={<span className="pipe-muted">{currency}</span>} />
          {rabbitActual != null && (
            <p className="pipe-rabbit-figure">
              R.A.B.B.I.T. actual cost {money(rabbitActual)}
              {Number(rabbitActual) !== Number(actual) && (
                <Button size="sm" variant="ghost" onClick={() => saveDeal('actual_budget', Math.round(Number(rabbitActual) * 100) / 100)}>Use this</Button>
              )}
            </p>
          )}
        </div>
        {open && (
          <div className="pipe-deal-number">
            <NumberField label={FIELD_LABEL.award_chance} value={chance} max={100} integer
              onSave={(v) => saveDeal('award_chance', v)} suffix={<span className="pipe-muted">%</span>} />
          </div>
        )}
      </div>
      {over != null && <p className="pipe-over">Over by {money(over)}</p>}
      {open && bid != null && chance != null && (
        <p className="pipe-muted">{money(bid)} at {chance}%</p>
      )}

      <div className="pipe-payments">
        <div className="pipe-section-head">
          <span className="pipe-section-title">Payments</span>
          {pays.status === 'ready' && <Button size="sm" variant="ghost" Icon={Plus} onClick={addPayment}>Add payment</Button>}
        </div>
        {pays.status === 'failed' ? (
          <p className="pipe-field-error" role="alert">The payments could not be read: {pays.error}</p>
        ) : rows.length === 0 ? (
          <p className="pipe-muted">No payments scheduled</p>
        ) : (
          <>
            <ul className="pipe-pay-list" aria-label="Payments">
              {rows.map(row => {
                const name = row.label || 'Payment'
                return (
                  <li key={row.id} className="pipe-pay">
                    <div className="pipe-pay-line">
                      <PaymentInput value={row.label} label={`Label of ${name}`} onSave={(v) => savePayment(row, 'label', v)} />
                      <PaymentInput type="number" value={row.amount} label={`Amount of ${name}`} onSave={(v) => savePayment(row, 'amount', v)} />
                      {paymentState(row, clock) === 'overdue' && <Badge className="pipe-overdue">Overdue</Badge>}
                      <IconButton size="sm" Icon={X} title={`Remove the payment ${name}`} onClick={() => removePayment(row)} />
                    </div>
                    <div className="pipe-pay-dates">
                      <Field label={FIELD_LABEL.due}>
                        <PaymentDate value={row.due} label={`Due date of ${name}`} onSave={(v) => savePayment(row, 'due', v)} />
                      </Field>
                      <Field label={FIELD_LABEL.invoiced_on}>
                        <PaymentDate value={row.invoiced_on} label={`Invoice date of ${name}`} onSave={(v) => savePayment(row, 'invoiced_on', v)} />
                      </Field>
                      <Field label={FIELD_LABEL.paid_on}>
                        <PaymentDate value={row.paid_on} label={`Paid date of ${name}`} max={today} onSave={(v) => savePayment(row, 'paid_on', v)} />
                      </Field>
                    </div>
                  </li>
                )
              })}
            </ul>
            <div className="pipe-pay-bar" role="img"
              aria-label={`Paid ${money(totals.paid)}, invoiced ${money(totals.invoiced)}, scheduled ${money(totals.scheduled)}${bid != null ? `, of a bid budget of ${money(bid)}` : ''}`}>
              <span className="pipe-pay-bar-part" data-part="paid" style={{ width: `${bar.paid}%` }} />
              <span className="pipe-pay-bar-part" data-part="invoiced" style={{ width: `${bar.invoiced}%` }} />
              <span className="pipe-pay-bar-part" data-part="scheduled" style={{ width: `${bar.scheduled}%` }} />
            </div>
            <p className="pipe-pay-totals">
              Invoiced {money(totals.invoiced)} · Paid {money(totals.paid)} · Outstanding {money(totals.outstanding)}
            </p>
          </>
        )}
      </div>
      {Object.entries(failures).map(([key, words]) => <p key={key} className="pipe-field-error" role="alert">{words}</p>)}
    </div>
  )
}
