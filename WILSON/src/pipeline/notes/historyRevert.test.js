// =============================================================================
// historyRevert.test.js — the plans for taking a change back (build 5): a
// field's old value, a made row removed, a removed row made again under its
// old id, a client's Trash, a notes change taken out of the page, and a
// project row split between its money-rule columns and R.A.B.B.I.T.'s own.
// =============================================================================

import { describe, it, expect } from 'vitest'
import { planPipelineRevert, pipelineRevertLabel } from './historyRevert'

const e = (over) => ({ id: 'h', entity_id: 'r1', action: 'update', diff: {}, ...over })

describe('planPipelineRevert', () => {
  it('a field change: every changed field back, bookkeeping never sent', () => {
    expect(planPipelineRevert(e({ entity_type: 'project_deals', diff: { bid_budget: { old: 80000, new: 90000 }, updated_at: { old: 'a', new: 'b' }, revision: { old: 1, new: 2 } } })))
      .toEqual({ kind: 'patch', table: 'project_deals', id: 'r1', patch: { bid_budget: 80000 } })
  })
  it('a row made: removed again; a removed row: made again under its old id, its stamps left to the database', () => {
    expect(planPipelineRevert(e({ entity_type: 'project_payments', action: 'create', diff: { new: { id: 'r1', amount: 5 } } })))
      .toEqual({ kind: 'remove', table: 'project_payments', id: 'r1' })
    const removed = { id: 'r1', project_id: 'p', workspace_id: 'w', label: 'Deposit', amount: 5000, created_at: 'x', created_by: 'u', updated_at: 'y' }
    expect(planPipelineRevert(e({ entity_type: 'project_payments', action: 'delete', diff: { old: removed } })))
      .toEqual({ kind: 'recreate', table: 'project_payments', row: { id: 'r1', project_id: 'p', label: 'Deposit', amount: 5000 } })
  })
  it('a deal row is neither removed nor made by hand; a channel link is never changed in place', () => {
    expect(planPipelineRevert(e({ entity_type: 'project_deals', action: 'create', diff: { new: {} } })).kind).toBe('unsupported')
    expect(planPipelineRevert(e({ entity_type: 'slack_channel_links', diff: { slack_channel_id: { old: 'C1', new: 'C2' } } })).kind).toBe('unsupported')
    expect(planPipelineRevert(e({ entity_type: 'slack_channel_links', action: 'create', diff: { new: {} } })).kind).toBe('remove')
  })
  it('a client: made → Trash; trashed → restored; restored → Trash', () => {
    expect(planPipelineRevert(e({ entity_type: 'clients', action: 'create', diff: { new: { name: 'Acme' } } }))).toEqual({ kind: 'client', fn: 'client_trash', id: 'r1' })
    expect(planPipelineRevert(e({ entity_type: 'clients', diff: { deleted_at: { old: null, new: '2026-12-09' } } }))).toEqual({ kind: 'client', fn: 'client_restore', id: 'r1' })
    expect(planPipelineRevert(e({ entity_type: 'clients', diff: { deleted_at: { old: '2026-12-09', new: null } } }))).toEqual({ kind: 'client', fn: 'client_trash', id: 'r1' })
    expect(planPipelineRevert(e({ entity_type: 'clients', diff: { name: { old: 'Acme', new: 'ACME' } } }))).toEqual({ kind: 'patch', table: 'clients', id: 'r1', patch: { name: 'Acme' } })
  })
  it('a notes page: the change, to be taken out of the page as it is now', () => {
    expect(planPipelineRevert(e({ entity_type: 'project_notes', diff: { body: { old: 'a', new: 'a\nb' }, revision: { old: 1, new: 2 } } })))
      .toEqual({ kind: 'notes', table: 'project_notes', id: 'r1', before: 'a', after: 'a\nb' })
    expect(planPipelineRevert(e({ entity_type: 'client_notes', action: 'create', diff: { new: { body: 'first' } } })))
      .toEqual({ kind: 'notes', table: 'client_notes', id: 'r1', before: '', after: 'first' })
    expect(planPipelineRevert(e({ entity_type: 'company_notes', diff: { body: { old: 'a', new: 'b' } } })).kind).toBe('unsupported')
  })
  it('a project row: R.A.B.B.I.T.\'s own revert, except its client and stage, which go straight to the row', () => {
    expect(planPipelineRevert(e({ entity_type: 'projects', diff: { title: { old: 'a', new: 'b' } } }))).toEqual({ kind: 'rabbit' })
    expect(planPipelineRevert(e({ entity_type: 'projects', action: 'create', diff: { new: {} } }))).toEqual({ kind: 'rabbit' })
    const both = e({ entity_type: 'projects', diff: { sales_stage: { old: null, new: 'bidding' }, client_id: { old: null, new: 'c1' }, client_name: { old: 'acme', new: 'Acme' }, end_date: { old: null, new: '2027-01-01' } } })
    const plan = planPipelineRevert(both)
    expect(plan.kind).toBe('project-sales')
    expect(plan.patch).toEqual({ sales_stage: null, client_id: null, client_name: 'acme' })
    expect(plan.rest.diff).toEqual({ end_date: { old: null, new: '2027-01-01' } })
    const only = planPipelineRevert(e({ entity_type: 'projects', diff: { sales_stage: { old: 'bidding', new: 'active' }, updated_at: { old: 'a', new: 'b' } } }))
    expect(only).toEqual({ kind: 'project-sales', id: 'r1', patch: { sales_stage: 'bidding' }, rest: null })
  })
  it('nothing to put back, an unknown kind, a malformed entry', () => {
    expect(planPipelineRevert(e({ entity_type: 'project_links', diff: { updated_at: { old: 'a', new: 'b' } } }))).toEqual({ kind: 'noop' })
    expect(planPipelineRevert(e({ entity_type: 'reminders' })).kind).toBe('unsupported')
    expect(planPipelineRevert({}).kind).toBe('unsupported')
  })
})

describe('pipelineRevertLabel', () => {
  it('says what the button will do', () => {
    expect(pipelineRevertLabel({ kind: 'notes' })).toBe('Take this change out of the page')
    expect(pipelineRevertLabel({ kind: 'remove' })).toBe('Remove (undo this add)')
    expect(pipelineRevertLabel({ kind: 'recreate' })).toBe('Add it back (undo this removal)')
    expect(pipelineRevertLabel({ kind: 'client', fn: 'client_restore' })).toBe('Restore (undo this delete)')
    expect(pipelineRevertLabel({ kind: 'unsupported' })).toBe('Revert')
  })
})
