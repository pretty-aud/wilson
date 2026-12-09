// =============================================================================
// rules.test.js: the executor's own rules (contract 5.2), cell by cell, for
// the five people of the role table on every kind, in each place.
//
// These are the rules the executor adds BEFORE the database decides again.
// The database's own answers are pinned by the generated pgTAP suite.
// =============================================================================

import { describe, it, expect } from 'vitest'
import { KINDS } from '../../../supabase/functions/_shared/assistant/fields.ts'
import { columnOf, hears, mayChange, mayCreate, mayRemove, maySet, ALL_OFF } from '../../../supabase/functions/_shared/assistant/rules.ts'
import { privateEnough, salesHidden, answersByDm } from '../../../supabase/functions/_shared/assistant/who.ts'

const ON = { ...ALL_OFF, assistant_on: true, allow_money: true, allow_notes: true, allow_client_records: true, allow_files: true }
const APP = { kind: 'app' }
const CHANNEL = { kind: 'channel', projects: ['p'], clients: [] }

/** The verdict the database gives each of contract 5.2's five people on a staffed project. */
const V = {
  admin: { company_role: 'admin', seat: null },
  pm: { company_role: 'user', seat: 'manager' },
  cmgr: { company_role: 'manager', seat: null },
  cmgrReviewer: { company_role: 'manager', seat: 'reviewer' },
  reviewer: { company_role: 'user', seat: 'reviewer' },
  basic: { company_role: 'user', seat: 'member' },
  basicNoSeat: { company_role: 'user', seat: null },
}
function verdict(who, more = {}) {
  const base = V[who]
  const money = base.company_role === 'admin' || base.seat === 'manager'
  return {
    project_id: 'p', ...base, is_staffed: true, can_open: true, can_write: true, can_access_money: money,
    can_access_deal: money, can_access_notes: money, is_private: false, is_creator: false, is_personal_space: false, ...more,
  }
}
const ctx = (who, place = APP, switches = ON, more = {}) => ({ verdict: verdict(who, more), place, switches })

describe('who is who: contract 5.2', () => {
  it('maps the database\'s verdict to the five people', () => {
    expect(columnOf(verdict('admin'))).toBe('admin')
    expect(columnOf(verdict('pm'))).toBe('pm')
    expect(columnOf(verdict('cmgr'))).toBe('cmgr')
    expect(columnOf(verdict('cmgrReviewer')), 'the company role wins over a reviewer seat (Q22b)').toBe('cmgr')
    expect(columnOf(verdict('reviewer'))).toBe('reviewer')
    expect(columnOf(verdict('basic'))).toBe('basic')
    expect(columnOf(verdict('basicNoSeat'))).toBe('basic')
    expect(columnOf(verdict('basic', { is_personal_space: true, is_creator: true })), 'the owner runs their own space').toBe('pm')
  })
})

describe('creating', () => {
  const create = (kind, who, extra = {}) => mayCreate(KINDS[kind], ctx(who), extra.parentOwn ?? false).ok
  it('a basic user creates nothing but a link on their own task', () => {
    for (const k of ['tasks', 'assets', 'levels', 'experiences', 'phases', 'milestones', 'projects', 'payments', 'project_links']) {
      expect(create(k, 'basic'), k).toBe(false)
    }
    expect(create('task_links', 'basic', { parentOwn: true })).toBe(true)
    expect(create('task_links', 'basic', { parentOwn: false })).toBe(false)
  })
  it('a reviewer creates the production kinds, never a task, a phase or a milestone', () => {
    for (const k of ['assets', 'levels', 'experiences']) expect(create(k, 'reviewer'), k).toBe(true)
    for (const k of ['tasks', 'phases', 'milestones', 'projects']) expect(create(k, 'reviewer'), k).toBe(false)
    expect(create('task_links', 'reviewer', { parentOwn: true })).toBe(true)
    expect(create('task_links', 'reviewer', { parentOwn: false })).toBe(false)
  })
  it('scenes and shots are a later step for everyone', () => {
    for (const who of Object.keys(V)) {
      expect(mayCreate(KINDS.scenes, ctx(who)).ok).toBe(false)
      expect(mayCreate(KINDS.shots, ctx(who))).toMatchObject({ ok: false, code: 'not_yet' })
    }
  })
  it('a project is created by admins and company managers only', () => {
    expect(create('projects', 'admin')).toBe(true)
    expect(create('projects', 'cmgr')).toBe(true)
    expect(create('projects', 'pm'), 'a project\'s manager who is a basic user company-wide').toBe(false)
  })
  it('payments and a project\'s links are for its money audience', () => {
    for (const k of ['payments', 'project_links']) {
      expect(create(k, 'admin'), k).toBe(true)
      expect(create(k, 'pm'), k).toBe(true)
      expect(create(k, 'cmgr'), `${k}: a company manager without the manager seat`).toBe(false)
    }
    expect(mayCreate(KINDS.payments, ctx('admin', APP, { ...ON, allow_money: false }))).toMatchObject({ ok: false, code: 'switched_off' })
  })
  it('a basic user on a project with no team creates nothing, whatever the database says', () => {
    expect(mayCreate(KINDS.task_links, ctx('basicNoSeat', APP, ON, { is_staffed: false }), true)).toMatchObject({ ok: false, code: 'not_allowed' })
  })
})

describe('changing', () => {
  const change = (kind, who, own, more = {}) => mayChange(KINDS[kind], ctx(who, APP, ON, more), own).ok
  it('a basic user changes only their own tasks and production things', () => {
    for (const k of ['tasks', 'assets', 'scenes', 'shots', 'levels', 'experiences', 'task_links']) {
      expect(change(k, 'basic', true), `${k} own`).toBe(true)
      expect(change(k, 'basic', false), `${k} not own`).toBe(false)
    }
    for (const k of ['projects', 'phases', 'milestones']) expect(change(k, 'basic', true), k).toBe(false)
  })
  it('a reviewer changes any production thing, but only their own tasks', () => {
    for (const k of ['assets', 'scenes', 'shots', 'levels', 'experiences']) expect(change(k, 'reviewer', false), k).toBe(true)
    expect(change('tasks', 'reviewer', true)).toBe(true)
    expect(change('tasks', 'reviewer', false)).toBe(false)
    for (const k of ['projects', 'phases', 'milestones']) expect(change(k, 'reviewer', true), k).toBe(false)
  })
  it('a basic user on a project with no team changes nothing, even their own (amendments E.2)', () => {
    expect(change('tasks', 'basicNoSeat', true, { is_staffed: false })).toBe(false)
  })
  it('managers and admins change anything the database lets them', () => {
    for (const who of ['admin', 'pm', 'cmgr']) for (const k of ['tasks', 'assets', 'projects', 'phases', 'milestones']) expect(change(k, who, false), `${who} ${k}`).toBe(true)
  })
})

describe('which fields', () => {
  const set = (kind, field, who, place = APP, switches = ON) => maySet(KINDS[kind].fields[field], KINDS[kind], ctx(who, place, switches)).ok
  it('on their own task a basic user sets status, description and notes, never dates, priority or who has it', () => {
    for (const f of ['status', 'description', 'notes']) expect(set('tasks', f, 'basic'), f).toBe(true)
    for (const f of ['title', 'priority', 'assignee_id', 'reviewer_id', 'start_date', 'end_date', 'phase_id']) expect(set('tasks', f, 'basic'), f).toBe(false)
  })
  it('a task\'s bid and logged days are money: only the money audience sets them (Q22e)', () => {
    for (const f of ['bid_days', 'logged_days']) {
      expect(set('tasks', f, 'admin'), f).toBe(true)
      expect(set('tasks', f, 'pm'), f).toBe(true)
      expect(set('tasks', f, 'cmgr'), f).toBe(false)
      expect(set('tasks', f, 'basic'), f).toBe(false)
      expect(set('tasks', f, 'admin', APP, { ...ON, allow_money: false }), `${f} behind the money switch`).toBe(false)
    }
  })
  it('the stage and the client of a project are set only by its money audience', () => {
    for (const f of ['sales_stage', 'client_id']) {
      expect(set('projects', f, 'admin'), f).toBe(true)
      expect(set('projects', f, 'pm'), f).toBe(true)
      expect(set('projects', f, 'cmgr'), f).toBe(false)
    }
  })
  it('an amount typed in a channel may be saved by the money audience; it is never shown back there', () => {
    expect(set('projects', 'bid_budget', 'pm', CHANNEL)).toBe(true)
    expect(hears('money_sales', ctx('pm', CHANNEL), false)).toBe(false)
  })
  it('a reviewer sets an asset\'s name and type, not who it is assigned to', () => {
    expect(set('assets', 'name', 'reviewer')).toBe(true)
    expect(set('assets', 'type', 'reviewer')).toBe(true)
    expect(set('assets', 'assignee_id', 'reviewer')).toBe(false)
    expect(set('tasks', 'title', 'reviewer'), 'a task\'s name stays with managers').toBe(false)
  })
})

describe('removing', () => {
  const remove = (kind, who, own = false) => mayRemove(KINDS[kind], ctx(who), own)
  it('nothing without a Trash is removed', () => {
    for (const k of ['scenes', 'shots', 'levels', 'experiences']) expect(remove(k, 'admin')).toMatchObject({ ok: false, code: 'no_trash' })
  })
  it('basic users and reviewers remove only links on their own tasks', () => {
    for (const who of ['basic', 'reviewer']) {
      for (const k of ['tasks', 'assets', 'phases', 'milestones', 'projects']) expect(remove(k, who).ok, `${who} ${k}`).toBe(false)
      expect(remove('task_links', who, true).ok).toBe(true)
      expect(remove('task_links', who, false).ok).toBe(false)
    }
  })
  it('a project goes to the Trash by an admin only', () => {
    expect(remove('projects', 'admin').ok).toBe(true)
    for (const who of ['pm', 'cmgr']) expect(remove('projects', who).ok).toBe(false)
  })
})

describe('hearing, by class and place', () => {
  it('money and shared notes are heard only by the money audience, in a private place, switch on', () => {
    expect(hears('money_sales', ctx('admin'), false)).toBe(true)
    expect(hears('money_sales', ctx('cmgr'), false), 'a company manager without the seat hears no money').toBe(false)
    expect(hears('money_budget', ctx('pm'), false)).toBe(true)
    expect(hears('money_sales', ctx('admin', APP, { ...ON, allow_money: false }), false)).toBe(false)
    for (const place of [CHANNEL, { kind: 'leads', open: false }, { kind: 'unlinked' }]) {
      expect(hears('money_sales', ctx('admin', place), false), JSON.stringify(place)).toBe(false)
    }
    expect(hears('money_sales', ctx('admin', { kind: 'leads', open: true }), false)).toBe(true)
  })
  it('free text of something not their own is not heard by a basic user', () => {
    expect(hears('detail', ctx('basic'), false)).toBe(false)
    expect(hears('detail', ctx('basic'), true)).toBe(true)
    expect(hears('detail', ctx('reviewer'), false)).toBe(true)
  })
  it('the places', () => {
    expect(privateEnough({ kind: 'app' })).toBe(true)
    expect(privateEnough({ kind: 'dm' })).toBe(true)
    expect(privateEnough({ kind: 'leads', open: true })).toBe(true)
    expect(privateEnough({ kind: 'leads', open: false })).toBe(false)
    expect(privateEnough(CHANNEL)).toBe(false)
    expect(salesHidden({ kind: 'leads', open: false })).toBe(true)
    expect(answersByDm({ kind: 'leads', open: false })).toBe(true)
    expect(answersByDm(CHANNEL)).toBe(true)
    expect(answersByDm({ kind: 'dm' })).toBe(false)
  })
})
