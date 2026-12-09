// ============================================================
// budgetMath — the money rules, in one place, under test
// ============================================================
//
// Session 24. Before this file, every rule below was duplicated inline across
// BudgetView.jsx, CrewTeamTab.jsx, TalentTab.jsx and ClientViewTab.jsx, and
// NONE of it had a single test at any layer. Arithmetic that decides what a
// production is bid at, and whether it made a profit, is the last thing that
// should be pinned only by four copies agreeing with each other.
//
// Post-overhaul F2 (OUTSTANDING REV-02): the views had never switched over,
// and their copies came apart — the agency fee defaulted to 20% on the
// Summary and to 0% everywhere else, and the Crew and Talent tabs charged
// margin and contingency on the base plus the fees. Every Budget surface now
// reads its money here: the project's settings (projectBudgetSettings), the
// task-based bid (taskBaseCost, bidTotals) and one line's money (lineMoney).
//
// These are pure functions on purpose: no hooks, no adapter, no React, so
// they can be tested directly and reused by both adapters. This file imports
// nothing (src/dev/devFixtures.test.js pins that: the fixtures build their
// bids with it).

// ── The inheritance rule ────────────────────────────────────────
//
// A budget line's margin/contingency percentage is a FALLBACK, not a seed:
// NULL (or undefined) means "inherit the project default".
//
// 🚨 ZERO IS A REAL VALUE. `0` is a deliberate "no margin on this line" and
// must NOT inherit. Reset M/C on the Crew, Talent and Expenses tabs resets a
// line by writing NULL back precisely so it starts inheriting again.
// A `||` here instead of a null check would silently promote every
// deliberate 0% to the project default — an error that looks like nothing at
// all until someone reconciles a bid.
export function effectivePct(lineValue, projectDefault) {
  if (lineValue !== null && lineValue !== undefined && lineValue !== '') {
    const n = Number(lineValue)
    if (Number.isFinite(n)) return n
  }
  const d = Number(projectDefault)
  return Number.isFinite(d) ? d : 0
}

// ── Margin and contingency ──────────────────────────────────────
//
// 🚨 BOTH ARE APPLIED TO THE BASE. Contingency is NOT added first and then
// margined, and neither is charged on a fee: an agency or representation
// fee is added on the base beside them (lineMoney, bidTotals).
//
// Margin IS the profit, so `baseCost` here is the actual cost to the company
// and `total` is what the client is bid. Keeping the three parts separate is
// what makes profit derivable at all — store only the marked-up total and the
// company's own cost can never be recovered.
export function applyMarginAndContingency(baseCost, marginPct, contingencyPct) {
  const base = Number(baseCost) || 0
  const m = Number(marginPct) || 0
  const c = Number(contingencyPct) || 0
  const marginAmt = round2(base * (m / 100))
  const contingencyAmt = round2(base * (c / 100))
  return {
    baseCost: round2(base),
    marginAmt,
    contingencyAmt,
    total: round2(base + marginAmt + contingencyAmt),
  }
}

// Profit = what we bid − what it actually cost us.
// Deliberately NOT "the margin amount": the margin is the profit we PLANNED,
// and the whole point of tracking actuals is that the two differ.
export function profit(bidTotal, actualCost) {
  return round2((Number(bidTotal) || 0) - (Number(actualCost) || 0))
}

// ── The project's settings ──────────────────────────────────────
//
// The agency fee when it is switched on and no percentage was ever typed:
// 20%. Audrey's ruling of 2026-10-31 (F2), the one default every Budget
// surface reads; the Summary's switch writes it when it turns the fee on
// with none. A typed 0 is a real value. The cloud's column stores 0 for
// "never typed" (0036: NOT NULL DEFAULT 0), so the default is met where an
// unset value stays unset: the desktop's projects and the fixtures.
export const AGENCY_DEFAULT_PCT = 20

/**
 * The project's budget settings, read once for every Budget surface: margin
 * and contingency 0 when unset, the agency fee AGENCY_DEFAULT_PCT when unset
 * (null, undefined or empty: never typed), and off unless switched on.
 */
export function projectBudgetSettings(project) {
  return {
    marginPct: firstNumber(project?.budget_margin_pct) ?? 0,
    contingencyPct: firstNumber(project?.budget_contingency_pct) ?? 0,
    agencyEnabled: project?.budget_agency_enabled === true,
    agencyPct: firstNumber(project?.budget_agency_pct) ?? AGENCY_DEFAULT_PCT,
  }
}

/**
 * What switching the agency fee on writes: the one default when nothing is
 * stored — unset, empty, or 0, which on the cloud is what "never typed" is
 * stored as (0036) and cannot be told from a typed 0 — and null (nothing to
 * write) over a percentage. Her answer to walkthrough 91's F2 Q1
 * (2026-10-31): "Switching the fee on anywhere with nothing typed fills in
 * 20%". The Budget Summary's switch and the project settings' switch ask
 * it; the new-project form, which can tell a typed 0 from an empty box,
 * fills in AGENCY_DEFAULT_PCT only when the box is empty.
 */
export function agencyPctOnSwitchOn(storedPct) {
  return firstNumber(storedPct) ? null : AGENCY_DEFAULT_PCT
}

// ── The task-based bid ──────────────────────────────────────────
//
// base = Σ bid_days × the role's day rate. A task with no role is costed as
// 'unassigned', a role with no rate at `fallbackDayRate`. The one loop the
// Summary's waterfall (bidTotals) and the selectors' rollup both read.
export function taskBaseCost({ tasks, roleRates = {}, fallbackDayRate = 0 }) {
  const byRole = {}
  let total = 0
  for (const t of tasks || []) {
    if (!t?.bid_days) continue
    const role = t.assigned_role_slug || 'unassigned'
    const rate = roleRates[role] ?? fallbackDayRate
    const cost = Number(t.bid_days) * Number(rate)
    if (!byRole[role]) byRole[role] = { days: 0, cost: 0, role }
    byRole[role].days += Number(t.bid_days)
    byRole[role].cost += cost
    total += cost
  }
  return { total, byRole }
}

/**
 * The Summary's waterfall, and every bid version's saved totals (F7): the
 * base (taskBaseCost); margin and contingency each on the BASE, to cents
 * (applyMarginAndContingency; 0037: never compounded); the before-agency
 * total to cents; the agency fee on the BASE, to the whole unit (as every
 * saved version's total was made); overall = before-agency + the fee when it
 * is on (F7: "the total with the agency % is ... the overall total").
 */
export function bidTotals({ tasks, roleRates = {}, marginPct = 0, contingencyPct = 0, agencyEnabled = false, agencyPct = 0 }) {
  const baseCost = taskBaseCost({ tasks, roleRates }).total
  const { marginAmt, contingencyAmt, total: beforeAgency } = applyMarginAndContingency(baseCost, marginPct, contingencyPct)
  const agencyAmt = agencyEnabled ? Math.round(baseCost * ((Number(agencyPct) || 0) / 100)) : 0
  return { baseCost, marginAmt, contingencyAmt, agencyAmt, beforeAgency, overall: beforeAgency + agencyAmt }
}

// ── One line's money ────────────────────────────────────────────
//
// A line as the Crew, Talent and Expenses tabs and the Topsheet show it, on
// its BASE (rate × days, a talent line's subtotal, an expense's estimate):
//   marginPct, contingencyPct  the line's own, else the project's (effectivePct)
//   marginAmt, contingencyAmt  each on the BASE, to cents — never on the base
//                              plus the fees (REV-02)
//   agencyFee                  the project's agency fee when it is on and the
//                              line has not opted out, plus a talent line's
//                              own representation fee: the two stack
//                              additively on the BASE (0036), to cents like
//                              the line's other amounts (on purpose: only
//                              bidTotals keeps the Summary's fee to the whole
//                              unit, the way every saved version's was made)
//   bidTotal                   the base plus the fees: the tabs' Bid total,
//                              margin and contingency standing beside it
// `line` may be null (a role nobody holds yet); `settings` is
// projectBudgetSettings(project).
export function lineMoney(baseCost, line, settings) {
  const base = Number(baseCost) || 0
  const marginPct = effectivePct(line?.margin_pct, settings?.marginPct)
  const contingencyPct = effectivePct(line?.contingency_pct, settings?.contingencyPct)
  const { marginAmt, contingencyAmt } = applyMarginAndContingency(base, marginPct, contingencyPct)
  const agencyPct = settings?.agencyEnabled && !line?.agency_opt_out ? (Number(settings.agencyPct) || 0) : 0
  const repPct = line?.sheet === 'talent' ? (firstNumber(line.talent_agency_fee_pct) ?? 0) : 0
  const agencyFee = round2(base * ((agencyPct + repPct) / 100))
  return { marginPct, contingencyPct, marginAmt, contingencyAmt, agencyFee, bidTotal: base + agencyFee }
}

// ── Rate resolution ─────────────────────────────────────────────
//
// project override -> workspace rate card -> blank.
//
// 🚨 A rate edited inside a project is PROJECT-SCOPED (Audrey, twice). The
// override never writes back to rate_cards/rate_card_entries, which are
// workspace-wide — otherwise negotiating one project's rate would silently
// rewrite every other project's numbers.
//
// Two keys, and the person wins: an unstaffed BID line is priced by
// `role_slug` at the role's external/day rate, and once a real person holds
// the line it is priced by `member_id` at that person's INTERNAL rate
// (`wage`). The external rate is mainly a bidding instrument.
export function resolveRate({
  roleSlug = null,
  memberId = null,
  overrides = [],
  entries = [],
  preferInternal = false,
} = {}) {
  const pick = (row) => {
    if (!row) return null
    const v = preferInternal
      ? (firstNumber(row.wage) ?? firstNumber(row.day_rate))
      : (firstNumber(row.day_rate) ?? firstNumber(row.wage))
    return v
  }

  // 1. A person-scoped project override is the most specific thing there is.
  if (memberId) {
    const o = overrides.find(r => r.member_id === memberId)
    const v = pick(o)
    if (v != null) return { rate: v, source: 'project_override_member' }
  }

  // 2. A role-scoped project override.
  if (roleSlug) {
    const o = overrides.find(r => r.role_slug === roleSlug && !r.member_id)
    const v = pick(o)
    if (v != null) return { rate: v, source: 'project_override_role' }
  }

  // 3. The workspace rate card — the person's own entry first.
  if (memberId) {
    const e = entries.find(r => r.member_id === memberId)
    const v = pick(e)
    if (v != null) return { rate: v, source: 'rate_card_member' }
  }

  // 4. The workspace rate card — the role.
  if (roleSlug) {
    const e = entries.find(r => r.role_slug === roleSlug)
    const v = pick(e)
    if (v != null) return { rate: v, source: 'rate_card_role' }
  }

  // 5. Blank. NOT zero — a missing rate and a genuine 0 rate are different
  // facts, and rendering an unpriced role as $0 is how a bid silently
  // under-quotes. Callers decide how to show "no rate yet".
  return { rate: null, source: 'none' }
}

// Build the slug -> rate map the budget tabs consume, with project overrides
// layered over the workspace rate card.
export function buildRoleRates(entries = [], overrides = []) {
  const map = {}
  for (const e of entries) {
    if (!e?.role_slug) continue
    const n = firstNumber(e.day_rate)
    if (n != null && map[e.role_slug] == null) map[e.role_slug] = n
  }
  for (const o of overrides) {
    if (!o?.role_slug || o.member_id) continue
    const n = firstNumber(o.day_rate)
    if (n != null) map[o.role_slug] = n   // the override WINS
  }
  return map
}

// ── helpers ─────────────────────────────────────────────────────

// Money is rounded to 2dp at each step: the one round2 (budgetVersionModel
// kept a copy until F2). Not a float concern the database shares — the
// columns are numeric — but the client must agree with itself across tabs.
export function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100
}

// null/undefined/''/NaN all mean "not set". 0 means zero.
function firstNumber(v) {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

// ─── The Budget tab's Topsheet, as one pure function ──────────────────────
// Lifted, not rewritten (the assistant's track, build 3, wave 3): the
// per-line figures were useBudgetLines' own memo, the rollup TopsheetRollup's
// three memos and its grand totals. The Budget tab calls these now, and so
// does the deal card's "R.A.B.B.I.T. bid total" and "actual cost", so the two
// can never disagree.

/** A project's budget actuals, indexed by their line (useBudgetLines'). */
export function actualsByLineOf(actuals) {
  const map = {}
  for (const a of (actuals || [])) {
    if (!map[a.line_id]) map[a.line_id] = []
    map[a.line_id].push(a)
  }
  return map
}

/**
 * Each budget line's figures, by line id: `{ subtotal, agencyFee, bidTotal,
 * actualTotal, variance }`. `settings` is projectBudgetSettings(project).
 */
export function budgetLineFigures(lines, actualsByLine, settings) {
  const map = {}
  for (const line of (lines || [])) {
    if (line.is_section_header) continue
    const rate = Number(line.rate || 0)
    const days = line.is_na_days ? 0 : Number(line.days || 0)
    const qty  = line.is_na_qty  ? 1 : Number(line.qty || 1)
    const cost = line.sheet === 'expenses_travel' ? Number(line.cost || 0) : 0

    // Subtotal: rate × days × qty for crew/talent, cost × days × qty for expenses
    const subtotal = line.sheet === 'expenses_travel'
      ? cost * (line.is_na_days ? 1 : days) * (line.is_na_qty ? 1 : qty)
      : rate * days * qty

    const { agencyFee, bidTotal } = lineMoney(subtotal, line, settings)

    // Actual total from actuals
    const lineActuals = actualsByLine[line.id] || []
    const actualTotal = lineActuals.reduce((sum, a) => sum + (Number(a.value) || 0), 0)

    const variance = actualTotal - bidTotal

    map[line.id] = { subtotal, agencyFee, bidTotal, actualTotal, variance }
  }
  return map
}

const TALENT_TYPE_PLURAL = {
  actor:            'Actors',
  voice_actor:      'Voice actors',
  extra:            'Extras',
  background:       'Backgrounds',
  stunt_performer:  'Stunt performers',
  motion_capture:   'Motion capture performers',
  other:            'Others',
}

/**
 * The Topsheet rollup: Crew/Team (the team's rate × the tasks' bid days, the
 * crew lines' actuals), Talent (its lines by type), Expenses (estimated and
 * actual) and the grand totals. `rateCardEntries` are the rate card in use's;
 * `teamMembers` the project's team.
 */
export function topsheetFigures({ lines = [], lineComputations = {}, tasks = [], rateCardEntries = [], teamMembers = [], expenses = [], settings }) {
  // ── Crew/Team: derived from team members + rate card + tasks ──
  // A member is priced by their own entry on the card in use; a member with
  // none has no role here, so no rate (F2's follow-up removed a role-rate
  // map nothing reached; OUTSTANDING F2-02 records the roles left out).
  const crewData = (() => {
    const bidDaysByRole = {}
    for (const t of (tasks || [])) {
      const slug = t.assigned_role_slug
      if (slug) bidDaysByRole[slug] = (bidDaysByRole[slug] || 0) + Number(t.bid_days || 0)
    }
    const deptMap = {}
    for (const m of (teamMembers || [])) {
      // Look up role via rate card entry (role_slug is on rate card, not on member)
      const memberEntry = (rateCardEntries || []).find(e => e.member_id === m.id)
      const roleSlug = memberEntry?.role_slug
      const rate = memberEntry ? Number(memberEntry.wage || memberEntry.day_rate || 0) : 0
      const days = roleSlug ? Number(bidDaysByRole[roleSlug] || 0) : 0
      // Every project-team member gets a department bucket (even at zero)
      const dept = m.department || 'Uncategorized'
      if (!deptMap[dept]) deptMap[dept] = { department: dept, subtotal: 0, agencyFee: 0, bidTotal: 0, actualTotal: 0 }
      const sub = rate * days
      const memberLine = lines.find(l => l.team_member_id === m.id && l.sheet === 'crew')
      const { agencyFee, bidTotal } = lineMoney(sub, memberLine, settings)
      deptMap[dept].subtotal += sub
      deptMap[dept].agencyFee += agencyFee
      deptMap[dept].bidTotal += bidTotal
    }
    // Actuals from crew budget lines
    for (const line of lines.filter(l => l.sheet === 'crew' && !l.is_section_header)) {
      const dept = line.department || 'Uncategorized'
      if (!deptMap[dept]) deptMap[dept] = { department: dept, subtotal: 0, agencyFee: 0, bidTotal: 0, actualTotal: 0 }
      const comp = lineComputations[line.id]
      if (comp) deptMap[dept].actualTotal += comp.actualTotal
    }
    const departments = Object.values(deptMap).filter(d => d.bidTotal > 0 || d.actualTotal > 0).sort((a, b) => b.bidTotal - a.bidTotal)
    const total = departments.reduce((acc, d) => ({
      subtotal: acc.subtotal + d.subtotal, agencyFee: acc.agencyFee + d.agencyFee,
      bidTotal: acc.bidTotal + d.bidTotal, actualTotal: acc.actualTotal + d.actualTotal,
    }), { subtotal: 0, agencyFee: 0, bidTotal: 0, actualTotal: 0 })
    return { departments, total }
  })()

  // ── Talent: from budget lines (grouped by talent_type) ──
  const talentData = (() => {
    const typeMap = {}
    for (const line of lines.filter(l => l.sheet === 'talent' && !l.is_section_header)) {
      const type = line.talent_type || 'other'
      const label = TALENT_TYPE_PLURAL[type] || 'Others'
      if (!typeMap[type]) typeMap[type] = { type, label, subtotal: 0, agencyFee: 0, bidTotal: 0, actualTotal: 0 }
      const comp = lineComputations[line.id]
      if (comp) {
        typeMap[type].subtotal += comp.subtotal
        typeMap[type].agencyFee += comp.agencyFee
        typeMap[type].bidTotal += comp.bidTotal
        typeMap[type].actualTotal += comp.actualTotal
      }
    }
    const types = Object.values(typeMap).sort((a, b) => b.bidTotal - a.bidTotal)
    const total = types.reduce((acc, d) => ({
      subtotal: acc.subtotal + d.subtotal, agencyFee: acc.agencyFee + d.agencyFee,
      bidTotal: acc.bidTotal + d.bidTotal, actualTotal: acc.actualTotal + d.actualTotal,
    }), { subtotal: 0, agencyFee: 0, bidTotal: 0, actualTotal: 0 })
    return { types, departments: types, total }
  })()

  // ── Expenses: from expenses system ──
  // Their agency fee is the project's, on their estimate (her answer to
  // walkthrough 91's F2 Q3: the client estimate carries it too).
  const expenseData = (() => {
    const list = expenses || []
    const estimated = list.reduce((s, e) => s + (Number(e.estimated_cost) || 0), 0)
    const actual = list.reduce((s, e) => s + (Number(e.actual_cost) || 0), 0)
    const { agencyFee, bidTotal } = lineMoney(estimated, null, settings)
    return { estimated, agencyFee, bidTotal, actual, count: list.length }
  })()

  // Grand totals
  const grand = {
    subtotal: crewData.total.subtotal + talentData.total.subtotal + expenseData.estimated,
    agencyFee: crewData.total.agencyFee + talentData.total.agencyFee + expenseData.agencyFee,
    bidTotal: crewData.total.bidTotal + talentData.total.bidTotal + expenseData.bidTotal,
    actualTotal: crewData.total.actualTotal + talentData.total.actualTotal + expenseData.actual,
  }
  grand.variance = grand.actualTotal - grand.bidTotal

  const hasData = crewData.departments.length > 0 || talentData.departments.length > 0 || expenseData.count > 0
  return { crewData, talentData, expenseData, grand, hasData }
}

/**
 * R.A.B.B.I.T.'s bid total and actual cost for a project's deal: the
 * Topsheet's grand Bid total and Actual, from the same rows the Budget tab
 * reads. null when the project has no budget lines (no figure, never a
 * zero); an actual only once something has been spent.
 */
export function rabbitBudgetFigures({ project, lines = [], actuals = [], expenses = [], tasks = [], rateCardEntries = [], teamMembers = [] }) {
  if (!(lines || []).some(l => !l.is_section_header)) return null
  const settings = projectBudgetSettings(project)
  const lineComputations = budgetLineFigures(lines, actualsByLineOf(actuals), settings)
  const { grand } = topsheetFigures({ lines, lineComputations, tasks, rateCardEntries, teamMembers, expenses, settings })
  return { bid: round2(grand.bidTotal), actual: grand.actualTotal > 0 ? round2(grand.actualTotal) : null }
}
