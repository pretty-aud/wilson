// =============================================================================
// The payment bar's drawing. Pure.
//
// Every figure is the calculations file's (pipelineCompute.ts: paymentTotals);
// this only turns them into the bar's three parts: Paid, Invoiced and not yet
// paid, then Not invoiced, as shares of the bid budget, or of what is
// scheduled when that is larger or there is no bid budget.
// =============================================================================

/**
 * @param {{ paid: number, outstanding: number, notInvoiced: number, scheduled: number }} totals  paymentTotals' answer
 * @param {number|null} bidBudget
 * @returns {{ paid: number, invoiced: number, scheduled: number }}  each 0 to 100, together at most 100
 */
export function paymentBar(totals, bidBudget) {
  const bid = Number(bidBudget)
  const whole = Math.max(Number(totals?.scheduled) || 0, Number.isFinite(bid) && bid > 0 ? bid : 0)
  if (whole <= 0) return { paid: 0, invoiced: 0, scheduled: 0 }
  const share = (n) => Math.round(((Number(n) || 0) / whole) * 1000) / 10
  return { paid: share(totals.paid), invoiced: share(totals.outstanding), scheduled: share(totals.notInvoiced) }
}
