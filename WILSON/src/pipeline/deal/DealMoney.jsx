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

import { useCallback, useEffect, useState } from 'react'
import { Plus, X } from 'lucide-react'
import { Badge, Button, Field, IconButton, Input, useOptionalToast } from '../../ui'
import { formatMoney } from '../../tools/rabbit_v0.1.0/components/CurrencyDisplay'
import { usePipelineData } from '../data/PipelineDataContext'
import { wordsOf } from '../data/errors'
import { FIELD_HINT, FIELD_LABEL, isOpenBid } from '../data/fields'
import { overBy, paymentState, paymentTotals } from '../../../supabase/functions/_shared/pipelineCompute.ts'
import { useViewerClock } from '../viewerClock'
import { paymentBar } from './paymentFigures'

const toDraft = (v) => (v == null ? '' : String(v))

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
function PaymentDate({ value, onSave, label }) {
  const [draft, setDraft] = useState(toDraft(value))
  const [editing, setEditing] = useState(false)
  useEffect(() => { if (!editing) setDraft(toDraft(value)) }, [value, editing])
  function commit() {
    const next = draft || null
    if (next !== (value || null)) onSave(next)
  }
  return (
    <Input type="date" size="sm" value={draft} onChange={setDraft} aria-label={label}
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
 * @param {{ bid?: number|null, actual?: number|null }|null} [p.rabbitFigures]  R.A.B.B.I.T.'s own, when known
 * @param {number} [p.refreshKey]               a live change of the deal or the payments moved it
 */
export function DealMoney({ projectId, currency = 'USD', stage = null, rabbitFigures = null, refreshKey = 0 }) {
  const data = usePipelineData()
  const toast = useOptionalToast()
  // Overdue and the totals are the calculations file's, on the person's own day.
  const clock = useViewerClock()
  const [deal, setDeal] = useState({ status: 'loading', row: null, error: null })
  const [pays, setPays] = useState({ status: 'loading', rows: [], error: null })
  const [failure, setFailure] = useState(null)
  const money = (v) => formatMoney(v, currency, { fractionDigits: 0 })

  useEffect(() => {
    let alive = true
    data.getDeal(projectId).then(
      (row) => { if (alive) setDeal({ status: 'ready', row, error: null }) },
      (err) => { if (alive) setDeal({ status: 'failed', row: null, error: wordsOf(err) }) },
    )
    data.listPayments(projectId).then(
      (rows) => { if (alive) setPays({ status: 'ready', rows, error: null }) },
      (err) => { if (alive) setPays({ status: 'failed', rows: [], error: wordsOf(err) }) },
    )
    return () => { alive = false }
  }, [data, projectId, refreshKey])

  // A typed number: shown at once, put back with the reason when refused.
  const saveDeal = useCallback(async (key, value) => {
    const before = deal.row
    setFailure(null)
    setDeal(d => ({ ...d, row: { ...(d.row || { project_id: projectId }), [key]: value } }))
    try {
      const row = await data.saveDeal(projectId, { [key]: value })
      setDeal({ status: 'ready', row, error: null })
    } catch (err) {
      setDeal(d => ({ ...d, row: before }))
      setFailure(`${FIELD_LABEL[key]} was not saved: ${wordsOf(err)}`)
    }
  }, [data, projectId, deal.row])

  const setPayment = (id, f) => setPays(s => ({ ...s, rows: s.rows.map(r => (r.id === id ? f(r) : r)) }))
  async function savePayment(row, key, value) {
    setFailure(null)
    const before = row[key]
    setPayment(row.id, r => ({ ...r, [key]: value }))
    try {
      const saved = await data.updatePayment(row.id, { [key]: value })
      setPayment(row.id, () => saved)
    } catch (err) {
      setPayment(row.id, r => ({ ...r, [key]: before }))
      setFailure(`The payment was not saved: ${wordsOf(err)}`)
    }
  }
  async function addPayment() {
    setFailure(null)
    try {
      const next = Math.max(-1, ...pays.rows.map(r => Number(r.sort_order) || 0)) + 1
      const row = await data.addPayment(projectId, { label: '', amount: 0, sort_order: next })
      setPays(s => ({ ...s, rows: [...s.rows, row] }))
    } catch (err) {
      setFailure(`The payment was not added: ${wordsOf(err)}`)
    }
  }
  async function removePayment(row) {
    setFailure(null)
    try {
      const gone = await data.removePayment(row.id)
      setPays(s => ({ ...s, rows: s.rows.filter(r => r.id !== row.id) }))
      toast?.push({
        tone: 'info',
        title: `Removed the payment ${gone.label || money(gone.amount)}.`,
        action: (
          <Button size="sm" variant="ghost" onClick={async () => {
            try {
              const { id, label, amount, due, invoiced_on, paid_on, sort_order } = gone
              const back = await data.addPayment(projectId, { id, label, amount, due, invoiced_on, paid_on, sort_order })
              setPays(s => ({ ...s, rows: [...s.rows, back] }))
            } catch (err) {
              setFailure(`The payment was not put back: ${wordsOf(err)}`)
            }
          }}>Undo</Button>
        ),
      })
    } catch (err) {
      setFailure(`The payment was not removed: ${wordsOf(err)}`)
    }
  }

  if (deal.status === 'loading' || pays.status === 'loading') return <p className="pipe-muted">Loading the deal…</p>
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
      {deal.status === 'failed' && <p className="pipe-field-error" role="alert">The deal could not be read: {deal.error}</p>}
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
          <Button size="sm" variant="ghost" Icon={Plus} onClick={addPayment}>Add payment</Button>
        </div>
        {pays.status === 'failed' ? (
          <p className="pipe-field-error" role="alert">The payments could not be read: {pays.error}</p>
        ) : rows.length === 0 ? (
          <p className="pipe-muted">No payments scheduled</p>
        ) : (
          <>
            <div className="pipe-pay-grid" role="table" aria-label="Payments">
              <div className="pipe-pay-row pipe-pay-head" role="row">
                <span role="columnheader">{FIELD_LABEL.label}</span>
                <span role="columnheader">{FIELD_LABEL.amount}</span>
                <span role="columnheader">{FIELD_LABEL.due}</span>
                <span role="columnheader">{FIELD_LABEL.invoiced_on}</span>
                <span role="columnheader">{FIELD_LABEL.paid_on}</span>
                <span role="columnheader"><span className="sr-only">Actions</span></span>
              </div>
              {rows.map(row => {
                const name = row.label || 'Payment'
                return (
                  <div key={row.id} className="pipe-pay-row" role="row">
                    <span role="cell"><PaymentInput value={row.label} label={`Label of ${name}`} onSave={(v) => savePayment(row, 'label', v)} /></span>
                    <span role="cell"><PaymentInput type="number" value={row.amount} label={`Amount of ${name}`} onSave={(v) => savePayment(row, 'amount', v)} /></span>
                    <span role="cell" className="pipe-pay-due">
                      <PaymentDate value={row.due} label={`Due date of ${name}`} onSave={(v) => savePayment(row, 'due', v)} />
                      {paymentState(row, clock) === 'overdue' && <Badge className="pipe-overdue">Overdue</Badge>}
                    </span>
                    <span role="cell"><PaymentDate value={row.invoiced_on} label={`Invoice date of ${name}`} onSave={(v) => savePayment(row, 'invoiced_on', v)} /></span>
                    <span role="cell"><PaymentDate value={row.paid_on} label={`Paid date of ${name}`} onSave={(v) => savePayment(row, 'paid_on', v)} /></span>
                    <span role="cell"><IconButton size="sm" Icon={X} title={`Remove the payment ${name}`} onClick={() => removePayment(row)} /></span>
                  </div>
                )
              })}
            </div>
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
      {failure && <p className="pipe-field-error" role="alert">{failure}</p>}
    </div>
  )
}
