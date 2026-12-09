// =============================================================================
// An amount per currency, in words: "$120,000 · €40,000". The calculations
// file never adds money across currencies, and neither does its drawing.
// =============================================================================

import { formatMoney } from '../../tools/rabbit_v0.1.0/components/CurrencyDisplay'

/** `[{ currency, amount }]` → "$120,000 · €40,000", or "—" for none. */
export function moneyList(list) {
  return Array.isArray(list) && list.length ? list.map(m => formatMoney(m.amount, m.currency)).join(' · ') : '—'
}
