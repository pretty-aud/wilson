// =============================================================================
// historyRevert.test.js — the plans for taking a change back (build 5): a
// field's old value, only while it still holds what the change wrote; a made
// row removed; a removed row made again under its old id; a client's Trash;
// a notes change taken out of the page; never the AI memory; a project row
// split between its money-rule columns and R.A.B.B.I.T.'s own; a client's
// name alone never put back on a project.
// =============================================================================

import { describe, it, expect } from 'vitest'
import { planPipelineRevert, pipelineRevertLabel } from './historyRevert'

const e = (over) => ({ id: 'h', entity_id: 'r1', action: 'update', diff: {}, ...over })

describe('planPipelineRevert', () => {
  it('a field change: every changed field back while it still holds what the change wrote; bookkeeping never sent', () => {
    expect(planPipelineRevert(e({ entity_type: 'project_deals', diff: { bid_budget: { old: 80000, new: 90000 }, updated_at: { old: 'a', new: 'b' }, revision: { old: 1, new: 2 } } })))
      .toEqual({ kind: 'patch', table: 'project_deals', id: 'r1', patch: { bid_budget: 80000 }, expect: { bid_budget: 90000 } })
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
  it('a client: made → Trash; trashed → restored; restored → Trash; a field back while it holds the change', () => {
    expect(planPipelineRevert(e({ entity_type: 'clients', action: 'create', diff: { new: { name: 'Acme' } } }))).toEqual({ kind: 'client', fn: 'client_trash', id: 'r1' })
    expect(planPipelineRevert(e({ entity_type: 'clients', diff: { deleted_at: { old: null, new: '2026-12-09' } } }))).toEqual({ kind: 'client', fn: 'client_restore', id: 'r1' })
    expect(planPipelineRevert(e({ entity_type: 'clients', diff: { deleted_at: { old: '2026-12-09', new: null } } }))).toEqual({ kind: 'client', fn: 'client_trash', id: 'r1' })
    expect(planPipelineRevert(e({ entity_type: 'clients', diff: { name: { old: 'Acme', new: 'ACME' } } })))
      .toEqual({ kind: 'patch', table: 'clients', id: 'r1', patch: { name: 'Acme' }, expect: { name: 'ACME' } })
  })
  it('a notes page: the change, to be taken out of the page as it is now', () => {
    expect(planPipelineRevert(e({ entity_type: 'project_notes', diff: { body: { old: 'a', new: 'a\nb' }, revision: { old: 1, new: 2 } } })))
      .toEqual({ kind: 'notes', table: 'project_notes', id: 'r1', before: 'a', after: 'a\nb' })
    expect(planPipelineRevert(e({ entity_type: 'client_notes', action: 'create', diff: { new: { body: 'first', kind: 'shared' } } })))
      .toEqual({ kind: 'notes', table: 'client_notes', id: 'r1', before: '', after: 'first' })
    expect(planPipelineRevert(e({ entity_type: 'company_notes', diff: { body: { old: 'a', new: 'b' } } })).kind).toBe('unsupported')
  })
  it('the AI memory is never taken back here: by the page\'s known kind, or the kind its creation recorded', () => {
    const update = e({ entity_type: 'project_notes', diff: { body: { old: 'a', new: 'b' } } })
    expect(planPipelineRevert(update, { pageKind: 'memory' }).kind).toBe('unsupported')
    expect(planPipelineRevert(update, { pageKind: 'shared' }).kind).toBe('notes')
    expect(planPipelineRevert(e({ entity_type: 'client_notes', action: 'create', diff: { new: { body: 'x', kind: 'memory' } } })).kind).toBe('unsupported')
  })
  it('a project row: R.A.B.B.I.T.\'s own revert after its fields are read back; its client and stage straight to the row while they hold the change', () => {
    const title = e({ entity_type: 'projects', diff: { title: { old: 'a', new: 'b' }, last_updated_at: { old: 't1', new: 't2' } } })
    expect(planPipelineRevert(title)).toEqual({ kind: 'rabbit', entry: title, check: { id: 'r1', expect: { title: 'b' } } })
    expect(planPipelineRevert(e({ entity_type: 'projects', action: 'create', diff: { new: {} } }))).toMatchObject({ kind: 'rabbit', check: null })
    const both = e({ entity_type: 'projects', diff: { sales_stage: { old: null, new: 'bidding' }, client_id: { old: null, new: 'c1' }, client_name: { old: 'acme', new: 'Acme' }, end_date: { old: null, new: '2027-01-01' } } })
    const plan = planPipelineRevert(both)
    expect(plan.kind).toBe('project-sales')
    expect(plan.patch).toEqual({ sales_stage: null, client_id: null, client_name: 'acme' })
    // The client changed: its id says whether the change holds; the name it
    // carried may have followed a rename of that client since.
    expect(plan.expect).toEqual({ sales_stage: 'bidding', client_id: 'c1' })
    expect(plan.rest.diff).toEqual({ end_date: { old: null, new: '2027-01-01' } })
    expect(plan.restCheck).toEqual({ id: 'r1', expect: { end_date: '2027-01-01' } })
    const only = planPipelineRevert(e({ entity_type: 'projects', diff: { sales_stage: { old: 'bidding', new: 'active' }, updated_at: { old: 'a', new: 'b' } } }))
    expect(only).toEqual({ kind: 'project-sales', id: 'r1', patch: { sales_stage: 'bidding' }, expect: { sales_stage: 'active' }, rest: null, restCheck: null, refusal: null })
  })
  it('a client\'s name alone: put back while the project still has no client, refused in its own words on a linked one', () => {
    const plan = planPipelineRevert(e({ entity_type: 'projects', diff: { client_name: { old: 'Acme', new: 'Acme Studios' } } }))
    expect(plan).toMatchObject({ kind: 'project-sales', patch: { client_name: 'Acme' }, expect: { client_name: 'Acme Studios', client_id: null }, rest: null })
    expect(plan.refusal).toMatch(/the project now has a client/)
    const mixed = planPipelineRevert(e({ entity_type: 'projects', diff: { client_name: { old: 'Acme', new: 'Acme Studios' }, title: { old: 'a', new: 'b' } } }))
    expect(mixed).toMatchObject({ kind: 'project-sales', patch: { client_name: 'Acme' }, restCheck: { id: 'r1', expect: { title: 'b' } } })
  })
  it('a client\'s name the database carried to its project (a change by the system) is never put back from here', () => {
    expect(planPipelineRevert(e({ entity_type: 'projects', via: 'system', diff: { client_name: { old: 'Zenith Motors', new: 'Zenith' } } })).kind).toBe('unsupported')
    expect(planPipelineRevert(e({ entity_type: 'projects', via: 'app', diff: { client_name: { old: 'Zenith Motors', new: 'Zenith' } } })).kind).toBe('project-sales')
  })
  it('the budget\'s total follows its lines: alone it is not put back; beside a title it is left out', () => {
    expect(planPipelineRevert(e({ entity_type: 'projects', diff: { budget_total: { old: 100, new: 200 } } })).kind).toBe('unsupported')
    const mixed = planPipelineRevert(e({ entity_type: 'projects', diff: { budget_total: { old: 100, new: 200 }, title: { old: 'a', new: 'b' } } }))
    expect(mixed.entry.diff).toEqual({ title: { old: 'a', new: 'b' } })
    expect(mixed.check).toEqual({ id: 'r1', expect: { title: 'b' } })
  })
  it('a Trash move is R.A.B.B.I.T.\'s restore, with nothing read first', () => {
    expect(planPipelineRevert(e({ entity_type: 'projects', diff: { deleted_at: { old: null, new: '2026-12-09T10:00:00Z' } } }))).toMatchObject({ kind: 'rabbit', check: null })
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
