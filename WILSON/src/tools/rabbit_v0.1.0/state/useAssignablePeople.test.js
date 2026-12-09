// 0150 (build 6): who an "Assigned to" picker offers.
import { describe, it, expect, vi } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

// The hook's two sources are mocked so the pure rule loads without the cloud
// client (CI has no VITE_SUPABASE_URL; the real provider reaches the client).
vi.mock('./RabbitProvider', () => ({ useRabbit: () => null }))
vi.mock('../../../components/TeamMembers/useRosterMembers', () => ({ useRosterMembers: () => ({ members: [], mode: 'supabase' }) }))

import { assignablePeople } from './useAssignablePeople'
import AssigneeSelect from '../components/AssigneeSelect'

const SAM = { id: 'u-sam', name: 'Sam' }
const LEE = { id: 'u-lee', name: 'Lee' }
const KIM = { id: 'u-kim', name: 'Kim' }
const roster = [SAM, LEE, KIM]

describe('assignablePeople', () => {
  it('cloud, a project with a team: its seated people only', () => {
    expect(assignablePeople({ mode: 'supabase', rosterMembers: roster, isStaffed: true,
      projectMembers: [{ user_id: 'u-lee' }, { user_id: 'u-kim' }] })).toEqual([LEE, KIM])
  })

  it('cloud, a project with no team: every active member of the company', () => {
    expect(assignablePeople({ mode: 'supabase', rosterMembers: roster, isStaffed: false, projectMembers: [] })).toEqual(roster)
  })

  it('the Local Server: the project’s team assignments, as the task pickers do', () => {
    expect(assignablePeople({ mode: 'local_server', rosterMembers: roster,
      teamAssignments: [{ member_id: 'u-kim' }, { member_id: 'u-gone' }] })).toEqual([KIM])
  })

  it('missing inputs give an empty list, never a throw', () => {
    expect(assignablePeople({ mode: 'supabase', isStaffed: true })).toEqual([])
    expect(assignablePeople({ mode: 'local_server' })).toEqual([])
  })
})

describe('AssigneeSelect', () => {
  const html = (props) => renderToString(createElement(AssigneeSelect, props))

  it('lists "nobody" first, then the people, and marks the chosen one', () => {
    const out = html({ value: 'u-lee', people: roster, onChange: () => {} })
    expect(out.indexOf('<option value="">')).toBeLessThan(out.indexOf('Sam'))
    expect(out).toMatch(/<option value="u-lee" selected="">Lee<\/option>/)
    expect(out).toContain('data-empty="false"')
    expect(out).toContain('aria-label="Assigned to"')
  })

  it('keeps an assignee who is off the list as an option, named when known', () => {
    const out = html({ value: 'u-sam', people: [LEE], allPeople: roster, onChange: () => {} })
    expect(out).toMatch(/<option value="u-sam" selected="">Sam<\/option>/)
    const unnamed = html({ value: 'u-x', people: [LEE], onChange: () => {} })
    expect(unnamed).toMatch(/<option value="u-x" selected="">Someone not on this project<\/option>/)
  })

  it('greyed with the reason when the person may not change the row', () => {
    const out = html({ value: null, people: roster, disabled: true, reason: 'Only its managers can.', onChange: () => {} })
    expect(out).toContain('disabled=""')
    expect(out).toContain('title="Only its managers can."')
    expect(out).toContain('data-empty="true"')
  })
})
