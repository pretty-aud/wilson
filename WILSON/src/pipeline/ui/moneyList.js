// =============================================================================
// Amounts in words. Whole amounts show no cents; an amount with cents shows
// them, so a small overrun never reads "Over by $0". The calculations file
// never adds money across currencies, and neither does its drawing:
// "$120,000 · €40,000".
// =============================================================================

import { formatMoney } from '../../tools/rabbit_v0.1.0/components/CurrencyDisplay'

/** One amount in its currency: "$80,000", "$0.40", "$1,250.50". */
export function moneyText(amount, currency) {
  const cents = Math.round((Number(amount) || 0) * 100)
  return formatMoney(amount, currency || 'USD', { fractionDigits: cents % 100 === 0 ? 0 : 2 })
}

/** `[{ currency, amount }]` → "$120,000 · €40,000", or "—" for none. */
export function moneyList(list) {
  return Array.isArray(list) && list.length ? list.map(m => moneyText(m.amount, m.currency)).join(' · ') : '—'
}
