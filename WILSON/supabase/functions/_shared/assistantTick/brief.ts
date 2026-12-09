// =============================================================================
// _shared/assistantTick/brief.ts: when a company's brief is due, and its text.
//
// The brief is built from the data with NO model call. Every figure comes from
// ../pipelineCompute.ts (the one file of Pipeline figures, so the brief, the
// Overview and the assistant can never disagree): this file only chooses what
// to say and puts the figures into words.
//
// When:
//   * no time zone chosen, no brief (the Admin terminal says "Choose a time zone");
//   * daily or weekly, at the company's hour in the company's time zone: the
//     first tick at or after that hour makes it;
//   * once a day: the database saves a brief only when the last one is older
//     than the start of today in that zone (assistant_tick_save_brief), and the
//     brief is sent only after that save succeeded, so a second run that day
//     neither saves nor sends;
//   * on the weekly brief's weekday the weekly one REPLACES the daily one.
//
// Pure: no imports but pipelineCompute, no clock (the caller passes `now`).
// =============================================================================

import { pipelineOverview, STAGE_LABELS, type LastChangeRow, type MoneyTotal, type PaymentRow, type PipelineOverview } from '../pipelineCompute.ts'

export type BriefSettings = {
  brief_daily?: boolean | null
  brief_weekly?: boolean | null
  brief_hour?: number | null
  brief_weekday?: number | null
  brief_timezone?: string | null
  quiet_days?: number | null
}

export type BriefKind = 'daily' | 'weekly'

export type BriefDue =
  | { due: false; why: 'off' | 'no_time_zone' | 'bad_time_zone' | 'before_hour' }
  | { due: true; kind: BriefKind; day: string; since: string; timeZone: string }

type LocalParts = { y: number; m: number; d: number; hour: number; weekday: number }

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function localParts(ms: number, timeZone: string): LocalParts {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short',
  })
  const p: Record<string, string> = {}
  for (const part of f.formatToParts(ms)) p[part.type] = part.value
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), hour: Number(p.hour) % 24, weekday: WEEKDAYS.indexOf(p.weekday) }
}

/** The instant a local calendar day starts in a time zone (midnight, or the first hour that exists). */
export function startOfLocalDay(y: number, m: number, d: number, timeZone: string): Date {
  const target = Date.UTC(y, m - 1, d)
  let guess = target
  for (let i = 0; i < 3; i++) {
    const p = localParts(guess, timeZone)
    const f = new Intl.DateTimeFormat('en-US', { timeZone, minute: '2-digit' })
    const minute = Number(f.formatToParts(guess).find((x) => x.type === 'minute')?.value ?? 0)
    const localAsUtc = Date.UTC(p.y, p.m - 1, p.d, p.hour, minute)
    guess += target - localAsUtc
  }
  return new Date(guess)
}

function validZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || tz.trim() === '') return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/** Is a brief due at `now` for these settings, and which one. */
export function briefDue(s: BriefSettings | null | undefined, now: Date): BriefDue {
  const daily = !!s?.brief_daily
  const weekly = !!s?.brief_weekly
  if (!daily && !weekly) return { due: false, why: 'off' }
  const tz = s?.brief_timezone
  if (tz === null || tz === undefined || String(tz).trim() === '') return { due: false, why: 'no_time_zone' }
  if (!validZone(tz)) return { due: false, why: 'bad_time_zone' }
  const hour = Number.isInteger(s?.brief_hour) ? Number(s!.brief_hour) : 8
  const weekday = Number.isInteger(s?.brief_weekday) ? Number(s!.brief_weekday) : 1
  const local = localParts(now.getTime(), tz)
  if (local.hour < hour) return { due: false, why: 'before_hour' }
  const kind: BriefKind | null = weekly && local.weekday === weekday ? 'weekly' : daily ? 'daily' : null
  if (!kind) return { due: false, why: 'off' }
  const day = `${String(local.y).padStart(4, '0')}-${String(local.m).padStart(2, '0')}-${String(local.d).padStart(2, '0')}`
  return { due: true, kind, day, since: startOfLocalDay(local.y, local.m, local.d, tz).toISOString(), timeZone: tz }
}

// ── The words ───────────────────────────────────────────────────────────────

export type BriefData = {
  deals: unknown[]
  payments: unknown[]
  lastChanges: unknown[]
}

function fmtMoney(t: MoneyTotal): string {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: t.currency, maximumFractionDigits: 2 }).format(t.amount)
  } catch {
    return `${t.currency} ${t.amount.toFixed(2)}`
  }
}

function fmtTotals(list: MoneyTotal[]): string {
  return list.length ? list.map(fmtMoney).join(' + ') : 'nothing'
}

/** Text from the database is put in as plain words: no line breaks, no Slack or markdown markup, bounded. */
export function plain(v: unknown, max = 120): string {
  const s = typeof v === 'string' ? v : ''
  const flat = s.replace(/[\r\n\t]+/g, ' ').replace(/[*_`~<>|[\]#]/g, '').replace(/\s{2,}/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

const LIST_MAX = 8

function more(n: number): string[] {
  return n > LIST_MAX ? [`- and ${n - LIST_MAX} more`] : []
}

export type Brief = { kind: BriefKind; day: string; text: string; figures: PipelineOverview['headline'] | null }

/**
 * The brief's text. Every figure is pipelineCompute's. With the company's
 * money switch off (`money` false) no amount, total or payment is in it.
 */
export function buildBrief(data: BriefData, due: Extract<BriefDue, { due: true }>, now: Date, quietDays: unknown, money: boolean): Brief {
  const o = pipelineOverview(
    {
      deals: data.deals,
      // The rows come straight from the database's reads; the maths reads each field defensively.
      payments: data.payments as PaymentRow[],
      lastChanges: data.lastChanges as LastChangeRow[],
      reminders: [],
      quietDays,
    },
    { now, timeZone: due.timeZone },
  )
  const h = o.headline
  const lines: string[] = []
  lines.push(`${due.kind === 'weekly' ? 'Weekly' : 'Daily'} brief for ${due.day}`)
  lines.push('')
  if (h.projectCount === 0) {
    lines.push('No project has a stage yet, so there is nothing in the pipeline.')
    return { kind: due.kind, day: due.day, text: lines.join('\n'), figures: money ? h : null }
  }
  lines.push(`Active projects: ${h.activeCount}. Open bids: ${h.openBidCount}.`)
  if (money) {
    lines.push(`Bid pipeline: ${fmtTotals(h.bidPipeline)}.`)
    lines.push(`Revenue this year: ${fmtTotals(h.revenueThisYear)}.`)
    lines.push(`Outstanding: ${fmtTotals(h.outstanding)}.` +
      (h.overdueCount > 0 ? ` Overdue: ${h.overdueCount} (${fmtTotals(h.overdue)}).` : ' Nothing overdue.'))
  }

  const week = o.week.filter((w) => w.kind !== 'reminder' && (money || w.kind !== 'payment'))
  lines.push('')
  lines.push(`This week, through ${o.weekEnd}:`)
  if (week.length === 0) lines.push('- nothing due')
  for (const w of week.slice(0, LIST_MAX)) {
    const amount = money && w.amount !== null && w.currency ? ` (${fmtMoney({ currency: w.currency, amount: w.amount })})` : ''
    lines.push(`- ${w.date}${w.overdue ? ', overdue' : ''}: ${plain(w.text)}${amount}`)
  }
  lines.push(...more(week.length))

  if (due.kind === 'weekly') {
    lines.push('')
    lines.push(money ? 'Open bids, largest first:' : 'Open bids:')
    if (o.bids.length === 0) lines.push('- none')
    for (const b of o.bids.slice(0, LIST_MAX)) {
      const bid = !money ? '' : b.bid_budget !== null ? `: ${fmtMoney({ currency: b.currency, amount: b.bid_budget })}` : ': no bid budget'
      const chance = money && b.award_chance !== null ? `, ${b.award_chance}%` : ''
      lines.push(`- ${plain(b.title) || 'Untitled project'} (${STAGE_LABELS[b.sales_stage!]})${bid}${chance}`)
    }
    lines.push(...more(o.bids.length))
  }

  if (o.quiet.items.length > 0) {
    lines.push('')
    lines.push(`Quiet for ${o.quiet.days} days or more:`)
    for (const q of o.quiet.items.slice(0, LIST_MAX)) lines.push(`- ${plain(q.title)}: ${q.days} days`)
    lines.push(...more(o.quiet.items.length))
  }

  const steps = o.nextSteps.filter((n) => money || (n.amount === null && n.payment_id === null))
  if (steps.length > 0) {
    lines.push('')
    lines.push('Next steps from the data:')
    for (const n of steps.slice(0, LIST_MAX)) lines.push(`- ${plain(n.title)}: ${plain(n.text)}`)
    lines.push(...more(steps.length))
  }
  return { kind: due.kind, day: due.day, text: lines.join('\n'), figures: money ? h : null }
}
