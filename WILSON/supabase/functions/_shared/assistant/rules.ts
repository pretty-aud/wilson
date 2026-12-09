// =============================================================================
// _shared/assistant/rules.ts: what the executor adds to the database's rules.
//
// The database decides every statement again, as the person (the first lock).
// This file holds only what the database cannot know or does not yet say
// (contract 5.2): the place a question came from, the company's switches, and
// her words for basic users ("their own things only, nothing created") and for
// a project with no team. It keeps NO copy of a rule the database has: who may
// open a project, who is in the money audience and who may write come from the
// database's own verdict (`project_access_verdict`), asked as the person.
//
// Stricter than the app is allowed. Looser is impossible: every write runs
// with the person's own rights.
// =============================================================================

import type { Field, Kind } from './fields.ts'
import type { Place } from './who.ts'
import { privateEnough } from './who.ts'

/** The database's answer about one person on one project (CONTRACT_DATA section 3). */
export type Verdict = {
  project_id: string
  company_role: 'admin' | 'manager' | 'user' | null
  seat: 'manager' | 'reviewer' | 'member' | null
  is_staffed: boolean
  can_open: boolean
  can_write: boolean
  can_write_items?: boolean
  can_access_money: boolean
  can_access_deal: boolean
  can_access_notes: boolean
  is_private: boolean
  is_creator: boolean
  is_personal_space: boolean
}

/** The company's switches (build 1's `workspace_assistant_settings`). No row: all off. */
export type Switches = {
  assistant_on: boolean
  allow_money: boolean
  allow_notes: boolean
  allow_client_records: boolean
  allow_files: boolean
  allow_slack_text: boolean
}

export const ALL_OFF: Switches = Object.freeze({
  assistant_on: false, allow_money: false, allow_notes: false,
  allow_client_records: false, allow_files: false, allow_slack_text: false,
})

/** Contract 5.2's five people. */
export type Column = 'admin' | 'pm' | 'cmgr' | 'reviewer' | 'basic'

export function columnOf(v: Verdict): Column {
  if (v.company_role === 'admin') return 'admin'
  // The owner of a personal space runs it as its manager would.
  if (v.seat === 'manager' || (v.is_personal_space && v.is_creator)) return 'pm'
  // The company role wins over a reviewer seat (Q22b).
  if (v.company_role === 'manager') return 'cmgr'
  if (v.seat === 'reviewer') return 'reviewer'
  return 'basic'
}

/** The five kinds a reviewer may create and change (CONTRACT_RULES section 3). */
const PRODUCTION = new Set(['assets', 'scenes', 'shots', 'levels', 'experiences'])

export type Ctx = {
  verdict: Verdict | null       // null for company-level kinds (clients and their links)
  place: Place
  switches: Switches
}

// ── Reading ─────────────────────────────────────────────────────────────────

/** May this person, here, hear a field of this class? `own`: the thing is theirs. */
export function hears(cls: Field['class'], ctx: Ctx, own: boolean): boolean {
  const v = ctx.verdict
  switch (cls) {
    case 'facts':
      return true
    case 'detail':
      return v ? columnOf(v) !== 'basic' || own : true
    case 'money_budget':
      return !!v && v.can_access_money && privateEnough(ctx.place) && ctx.switches.allow_money
    case 'money_sales':
      return !!v && v.can_access_deal && privateEnough(ctx.place) && ctx.switches.allow_money
    case 'client':
      // Which clients a person may read is the database's (the client's audience).
      return privateEnough(ctx.place) && ctx.switches.allow_client_records
  }
}

/** Shared notes and AI memory of a project: the notes audience, in a private place, switch on. */
export function hearsProjectNotes(ctx: Ctx): boolean {
  return !!ctx.verdict && ctx.verdict.can_access_notes && privateEnough(ctx.place) && ctx.switches.allow_notes
}

// ── Changing ────────────────────────────────────────────────────────────────

export type Decision = { ok: true } | { ok: false; code: 'not_allowed' | 'not_yours' | 'not_yet' | 'no_trash' | 'not_here' | 'switched_off'; who?: 'money' | 'manager' | 'admin' | 'staff' }

const yes: Decision = { ok: true }
const no = (code: Exclude<Decision, { ok: true }>['code'], who?: 'money' | 'manager' | 'admin' | 'staff'): Decision => ({ ok: false, code, who })

/** A basic user on a project with no team changes nothing (amendments E.2), whatever the database says today. */
function closedNoTeam(v: Verdict): boolean {
  return columnOf(v) === 'basic' && !v.is_staffed && !v.is_personal_space
}

/**
 * The project's deal things: payments are money (the money switch, the money
 * audience); a project's links are read by everyone but changed only by the
 * money audience (CONTRACT_DATA 5.2). A WRITE needs no private place: the
 * amount is the person's own words, already seen where they typed it
 * (CONTRACT_CHECK_2: a lead typed in a leads channel that is not open is
 * still taken). What the assistant SHOWS back is another matter: `hears`.
 */
function dealThing(kind: Kind, v: Verdict, ctx: Ctx): Decision | null {
  if (kind.name === 'payments') {
    if (!ctx.switches.allow_money) return no('switched_off')
    return v.can_access_deal ? yes : no('not_allowed', 'money')
  }
  if (kind.name === 'project_links') return v.can_access_deal ? yes : no('not_allowed', 'money')
  return null
}

/**
 * May this person create a thing of this kind on this project?
 * `parentOwn`: for a link on a task, whether that task is theirs.
 */
export function mayCreate(kind: Kind, ctx: Ctx, parentOwn = false): Decision {
  if (kind.create === 'no') return no('not_allowed')
  if (kind.create === 'later') return no('not_yet')
  const v = ctx.verdict
  if (!v) return yes // company-level kinds: the database decides (clients: admins and company managers)
  if (closedNoTeam(v)) return no('not_allowed', 'manager')
  const col = columnOf(v)
  if (kind.name === 'task_links') {
    if (col === 'basic' || col === 'reviewer') return parentOwn ? yes : no('not_yours')
    return yes
  }
  if (kind.name === 'projects') return v.company_role === 'admin' || v.company_role === 'manager' ? yes : no('not_allowed', 'manager')
  const deal = dealThing(kind, v, ctx)
  if (deal) return deal
  if (col === 'basic') return no('not_allowed', PRODUCTION.has(kind.name) ? 'staff' : 'manager')
  if (col === 'reviewer') return PRODUCTION.has(kind.name) ? yes : no('not_allowed', 'manager')
  return yes
}

/** May this person change this thing at all? (Which fields: `maySet`.) */
export function mayChange(kind: Kind, ctx: Ctx, own: boolean): Decision {
  const v = ctx.verdict
  if (!v) return yes
  if (closedNoTeam(v)) return no('not_allowed', 'manager')
  const col = columnOf(v)
  const deal = dealThing(kind, v, ctx)
  if (deal) return deal
  if (col === 'basic') {
    if (kind.name === 'projects' || kind.name === 'phases' || kind.name === 'milestones') return no('not_allowed', 'manager')
    return own ? yes : no('not_yours')
  }
  if (col === 'reviewer') {
    if (PRODUCTION.has(kind.name)) return yes
    if (kind.name === 'tasks' || kind.name === 'task_links') return own ? yes : no('not_yours')
    return no('not_allowed', 'manager')
  }
  return yes
}

/** May this person set this field, here? Asked after `mayChange` or `mayCreate`. */
export function maySet(field: Field, kind: Kind, ctx: Ctx): Decision {
  if (field.set === 'nobody') return no('not_allowed')
  const v = ctx.verdict
  if (field.class === 'money_budget' || field.class === 'money_sales') {
    // A money VALUE: the money switch and the money audience. No private place
    // is needed to SAVE what the person typed; showing it back is `hears`.
    if (!ctx.switches.allow_money) return no('switched_off')
    if (!v) return no('not_allowed', 'money')
    return (field.class === 'money_budget' ? v.can_access_money : v.can_access_deal) ? yes : no('not_allowed', 'money')
  }
  if (field.class === 'client' && !ctx.switches.allow_client_records) return no('switched_off')
  // Not money itself (anyone may read a stage, a currency, a project's link),
  // but only the money audience may change it.
  if (field.set === 'money') return v && v.can_access_deal ? yes : no('not_allowed', 'money')
  if (!v) return yes
  const col = columnOf(v)
  if (field.set === 'own') return yes
  if (field.set === 'staff') return col === 'basic' ? no('not_allowed', 'staff') : (col === 'reviewer' && !PRODUCTION.has(kind.name) ? no('not_allowed', 'manager') : yes)
  // 'manager'
  return col === 'admin' || col === 'pm' || col === 'cmgr' ? yes : no('not_allowed', 'manager')
}

/** May this person move this thing to the Trash, or remove it? */
export function mayRemove(kind: Kind, ctx: Ctx, own: boolean): Decision {
  if (kind.remove === 'no') return no('no_trash')
  const v = ctx.verdict
  if (!v) return yes // clients: the database (admins only); client links: the client's audience
  if (closedNoTeam(v)) return no('not_allowed', 'manager')
  const col = columnOf(v)
  if (kind.name === 'task_links') return col === 'basic' || col === 'reviewer' ? (own ? yes : no('not_yours')) : yes
  const deal = dealThing(kind, v, ctx)
  if (deal) return deal
  if (kind.name === 'projects') return v.company_role === 'admin' ? yes : no('not_allowed', 'admin')
  if (col === 'basic' || col === 'reviewer') return no('not_allowed', 'manager')
  return yes
}
