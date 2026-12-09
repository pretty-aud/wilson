// =============================================================================
// One project's payment figures, for its payments editor. Pure.
//
// The Pipeline's own figures across projects come from its one calculations
// file; these are the same rules for one project's list, until the editor
// reads them from there too:
//   Scheduled    every payment's amount
//   Invoiced     the amounts with an invoice date
//   Paid         the amounts with a paid date
//   Outstanding  invoiced and not yet paid; never negative
//   Overdue      not paid, and due before today (the person's own date)
// =============================================================================

const amountOf = (p) => {
  const n = Number(p?.amount)
  return Number.isFinite(n) && n > 0 ? n : 0
}
const cents = (n) => Math.round(n * 100) / 100

/** Today as the person's calendar says it: 'YYYY-MM-DD'. */
export function localToday(now = new Date()) {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** Not paid, and due before today. */
export function isOverdue(payment, today) {
  return !payment?.paid_on && typeof payment?.due === 'string' && payment.due !== '' && payment.due < today
}

export function paymentTotals(payments) {
  let scheduled = 0, invoiced = 0, paid = 0, outstanding = 0
  for (const p of payments || []) {
    const a = amountOf(p)
    scheduled += a
    if (p.invoiced_on) invoiced += a
    if (p.paid_on) paid += a
    if (p.invoiced_on && !p.paid_on) outstanding += a
  }
  return { scheduled: cents(scheduled), invoiced: cents(invoiced), paid: cents(paid), outstanding: cents(Math.max(0, outstanding)) }
}

/**
 * The bar's three parts as shares of `whole` (the bid budget, or what is
 * scheduled when that is larger or there is no bid budget): Paid, Invoiced
 * and not paid, then the rest Scheduled. Each 0 to 100; together at most 100.
 */
export function paymentBar(payments, bidBudget) {
  let paid = 0, invoicedOnly = 0, scheduledOnly = 0
  for (const p of payments || []) {
    const a = amountOf(p)
    if (p.paid_on) paid += a
    else if (p.invoiced_on) invoicedOnly += a
    else scheduledOnly += a
  }
  const sum = paid + invoicedOnly + scheduledOnly
  const bid = Number(bidBudget)
  const whole = Math.max(sum, Number.isFinite(bid) && bid > 0 ? bid : 0)
  if (whole <= 0) return { paid: 0, invoiced: 0, scheduled: 0 }
  const share = (n) => Math.round((n / whole) * 1000) / 10
  return { paid: share(paid), invoiced: share(invoicedOnly), scheduled: share(scheduledOnly) }
}
