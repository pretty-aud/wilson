// ============================================================
// RABBIT — TeamView (project-level team management)
// ============================================================
//
// Shows which team members are assigned to the active project.
// Users can:
//   - Assign members from the workspace-level team members DB
//     (multi-select with checkboxes + confirm button)
//   - Remove members from the project
//   - Mark members as manager / reviewer (project-scoped role)
//   - View each member's assigned tasks in the project
//   - Filter, sort, group, and search members
//   - Save and load view profiles
//
// Only members assigned to this project can be selected as
// task assignees or reviewers in the Timeline and Assets views.
//
// Session 6: in supabase mode this view manages the project_members roster
// (migration 0013) via ProjectMembersPanel below — project-level
// manager / reviewer / member seats with projectRoleMatrix-parity gating.
// The legacy team_assignments UI is untouched and still drives the
// local_server / google_drive modes.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Users, UserPlus, UserMinus, X, Plus, Filter, Search, ArrowUpDown, Save, BookmarkPlus, ChevronDown, ChevronRight,
} from 'lucide-react'
import { useRabbit } from '../state/RabbitProvider'
import { useTeamMembers } from '../../../components/TeamMembers/useTeamMembers'
import { useWorkspaceMembers } from '../../../components/TeamMembers/useWorkspaceMembers'
import { usePermissions } from '../../../permissions/usePermissions'
import { canOnProject } from '../../../permissions/projectRoleMatrix'
import '../rabbitShell.css'
import { Dialog } from '../../../ui/Dialog'
import { Button } from '../../../ui/Button'
import { EmptyState } from '../../../ui/EmptyState'
import { Tabs } from '../../../ui/Tabs'
import { IconButton } from '../../../ui/IconButton'
import TeamGallery from './TeamGallery'

// ROLE_COLORS went in B1: the extraction moved it onto `.rb-role[data-role]`,
// and the restyle drew every role in the same ink (a role is a category, not
// a status, and the violet/amber pair were hues the chrome does not carry).

const TEAM_ROLES = ['member', 'manager', 'reviewer']
const EMPLOYMENT_TYPES = ['full_time', 'freelancer']

const TEAM_FILTER_FIELDS = [
  { value: 'role', label: 'Role', type: 'select', options: TEAM_ROLES },
  { value: 'employment_type', label: 'Type', type: 'select', options: EMPLOYMENT_TYPES },
  { value: 'department', label: 'Department', type: 'text' },
  { value: 'name', label: 'Name', type: 'text' },
]

const FILTER_OPS = {
  select: [
    { value: 'is', label: 'is' },
    { value: 'is_not', label: 'is not' },
    { value: 'is_empty', label: 'is empty' },
    { value: 'is_not_empty', label: 'is not empty' },
  ],
  text: [
    { value: 'contains', label: 'contains' },
    { value: 'not_contains', label: 'does not contain' },
    { value: 'is', label: 'is' },
    { value: 'is_not', label: 'is not' },
    { value: 'is_empty', label: 'is empty' },
    { value: 'is_not_empty', label: 'is not empty' },
  ],
}

const TEAM_SORTABLE_FIELDS = [
  { value: 'name', label: 'Name' },
  { value: 'title', label: 'Title' },
  { value: 'department', label: 'Department' },
  { value: 'role', label: 'Role' },
  { value: 'tasks', label: 'Tasks' },
  { value: 'start_date', label: 'Start Date' },
  { value: 'end_date', label: 'End Date' },
]

const TEAM_GROUPABLE_FIELDS = [
  { value: '', label: 'No grouping' },
  { value: 'role', label: 'Role' },
  { value: 'department', label: 'Department' },
  { value: 'employment_type', label: 'Type' },
]

const SAVED_VIEWS_KEY = 'rabbit_team_saved_views'

// FX3 (Audrey, 2026-10-11: "allow the user to change views from table/list to
// gallery"): Table (the list as it was) or Gallery (TeamGallery.jsx), the kit
// Tabs the Assets tab switches with, remembered per browser — how this person
// likes to look, not a project setting. Both branches (the cloud roster and
// the Local Server table) read the one key.
const TEAM_VIEW_KEY = 'rabbit_team_view'
const TEAM_BODY_ID = 'rabbit-team-panel'
const TEAM_VIEW_ITEMS = [{ id: 'table', label: 'Table' }, { id: 'gallery', label: 'Gallery' }]
function useTeamView() {
  const [view, setView] = useState(() => {
    try { return localStorage.getItem(TEAM_VIEW_KEY) === 'gallery' ? 'gallery' : 'table' } catch { return 'table' }
  })
  const choose = useCallback((v) => {
    const next = v === 'gallery' ? 'gallery' : 'table'
    setView(next)
    try { localStorage.setItem(TEAM_VIEW_KEY, next) } catch { /* storage refused: this visit only */ }
  }, [])
  return [view, choose]
}

function fmt(s) { return (s || '').replace(/_/g, ' ') }

export default function TeamView() {
  const ctx = useRabbit()
  const tm = useTeamMembers()
  const [showPicker, setShowPicker] = useState(false)

  // ── Filter / sort / group / search state ──
  const [search, setSearch] = useState('')
  const [filters, setFilters] = useState([])
  const [sortField, setSortField] = useState('')
  const [sortDir, setSortDir] = useState('asc')
  const [groupBy, setGroupBy] = useState('')
  const [showFilterPanel, setShowFilterPanel] = useState(false)
  const [savedViews, setSavedViews] = useState(() => {
    try { return JSON.parse(localStorage.getItem(SAVED_VIEWS_KEY) || '[]') } catch { return [] }
  })
  const [showSaveDialog, setShowSaveDialog] = useState(false)
  const [saveName, setSaveName] = useState('')
  const [collapsedGroups, setCollapsedGroups] = useState(new Set())
  const [view, setView] = useTeamView()

  const project = ctx?.project
  const cloudMode = ctx?.adapterMode === 'supabase'
  const teamAssignments = ctx?.teamAssignments || []
  const tasks = ctx?.tasks || []

  // Build member lookup from workspace DB
  const memberById = useMemo(() => {
    const map = {}
    for (const m of tm.members) map[m.id] = m
    return map
  }, [tm.members])

  // Set of member IDs already assigned to this project
  const assignedIds = useMemo(() => {
    return new Set(teamAssignments.map(a => a.member_id))
  }, [teamAssignments])

  // Available members (not yet assigned)
  const availableMembers = useMemo(() => {
    return tm.members.filter(m => !assignedIds.has(m.id))
  }, [tm.members, assignedIds])

  // Task counts per member (assignee_id on tasks)
  const taskCountByMember = useMemo(() => {
    const map = {}
    for (const t of tasks) {
      if (t.assignee_id) {
        map[t.assignee_id] = (map[t.assignee_id] || 0) + 1
      }
      if (t.reviewer_id && t.reviewer_id !== t.assignee_id) {
        map[t.reviewer_id] = (map[t.reviewer_id] || 0) + 1
      }
    }
    return map
  }, [tasks])

  // ── Data pipeline: resolve, filter, sort, group ──

  const resolvedMembers = useMemo(() => {
    return teamAssignments.map(a => {
      const member = memberById[a.member_id]
      if (!member) return null
      return {
        ...a,
        member,
        name: member.name || '',
        title: member.title || '',
        department: member.department || '',
        employment_type: member.employment_type || 'full_time',
        email: member.email || '',
        taskCount: taskCountByMember[member.id] || 0,
      }
    }).filter(Boolean)
  }, [teamAssignments, memberById, taskCountByMember])

  const filtered = useMemo(() => {
    let result = resolvedMembers
    const s = search.trim().toLowerCase()
    if (s) result = result.filter(r =>
      r.name.toLowerCase().includes(s) ||
      r.email.toLowerCase().includes(s) ||
      r.title.toLowerCase().includes(s) ||
      r.department.toLowerCase().includes(s)
    )
    for (const f of filters) {
      if (!f.field) continue
      result = result.filter(r => {
        const val = r[f.field]
        switch (f.op) {
          case 'is': return val === f.value
          case 'is_not': return val !== f.value
          case 'is_empty': return !val
          case 'is_not_empty': return !!val
          case 'contains': return (val || '').toLowerCase().includes((f.value || '').toLowerCase())
          case 'not_contains': return !(val || '').toLowerCase().includes((f.value || '').toLowerCase())
          default: return true
        }
      })
    }
    return result
  }, [resolvedMembers, search, filters])

  const sorted = useMemo(() => {
    if (!sortField) return filtered
    const list = [...filtered]
    const dir = sortDir === 'desc' ? -1 : 1
    list.sort((a, b) => {
      let va, vb
      if (sortField === 'tasks') {
        va = a.taskCount; vb = b.taskCount
      } else if (sortField === 'role') {
        va = TEAM_ROLES.indexOf(a.role); vb = TEAM_ROLES.indexOf(b.role)
      } else {
        va = (a[sortField] || '').toLowerCase(); vb = (b[sortField] || '').toLowerCase()
      }
      if (va < vb) return -1 * dir
      if (va > vb) return 1 * dir
      return 0
    })
    return list
  }, [filtered, sortField, sortDir])

  const groups = useMemo(() => {
    if (!groupBy) return null
    const map = {}
    for (const r of sorted) {
      const key = r[groupBy] || '__none__'
      if (!map[key]) map[key] = []
      map[key].push(r)
    }
    let orderedKeys
    if (groupBy === 'role') orderedKeys = TEAM_ROLES.filter(k => map[k])
    else if (groupBy === 'employment_type') orderedKeys = EMPLOYMENT_TYPES.filter(k => map[k])
    else orderedKeys = Object.keys(map).sort()
    if (map.__none__ && !orderedKeys.includes('__none__')) orderedKeys.push('__none__')
    return orderedKeys.map(key => ({
      key,
      label: key === '__none__' ? 'Unassigned' : fmt(key),
      members: map[key] || [],
    }))
  }, [sorted, groupBy])

  const processed = groups ? groups.flatMap(g => g.members) : sorted

  // Open picker — refresh the member list first so it's fresh
  const openPicker = useCallback(() => {
    tm.reload()
    setShowPicker(true)
  }, [tm])

  // ── CRUD: filters & saved views ──

  function addFilter() { setFilters(prev => [...prev, { field: 'role', op: 'is', value: '' }]) }
  function updateFilter(idx, patch) { setFilters(prev => prev.map((f, i) => i === idx ? { ...f, ...patch } : f)) }
  function removeFilter(idx) { setFilters(prev => prev.filter((_, i) => i !== idx)) }

  function toggleGroup(key) {
    setCollapsedGroups(prev => {
      const next = new Set(prev)
      next.has(key) ? next.delete(key) : next.add(key)
      return next
    })
  }

  function saveCurrentView() {
    if (!saveName.trim()) return
    const view = { id: Date.now().toString(), name: saveName.trim(), filters, sortField, sortDir, groupBy }
    const next = [...savedViews, view]
    setSavedViews(next)
    localStorage.setItem(SAVED_VIEWS_KEY, JSON.stringify(next))
    setSaveName('')
    setShowSaveDialog(false)
  }
  function loadView(view) {
    setFilters(view.filters || [])
    setSortField(view.sortField || '')
    setSortDir(view.sortDir || 'asc')
    setGroupBy(view.groupBy || '')
  }
  function deleteSavedView(id) {
    const next = savedViews.filter(v => v.id !== id)
    setSavedViews(next)
    localStorage.setItem(SAVED_VIEWS_KEY, JSON.stringify(next))
  }

  // ── Assignment CRUD ──

  async function handleAssignMultiple(memberIds) {
    if (!ctx?.addTeamAssignment) return
    for (const memberId of memberIds) {
      try {
        await ctx.addTeamAssignment({ member_id: memberId, role: 'member' })
      } catch (err) {
        console.error('[TeamView] assign failed:', err)
      }
    }
    setShowPicker(false)
  }

  async function handleRemove(assignmentId) {
    if (!ctx?.removeTeamAssignment) return
    try {
      await ctx.removeTeamAssignment(assignmentId)
    } catch (err) {
      console.error('[TeamView] remove failed:', err)
    }
  }
  // The one question before a removal, for the table's row and the gallery's
  // card alike (FX3): the same words, asked once.
  function confirmRemove(r) {
    if (window.confirm(`Remove "${r.member.name}" from this project?`)) handleRemove(r.id)
  }

  // ── A member as a gallery card (FX3) ──
  // The row's role select and remove. No picture is signed here: the Local
  // Server has no Supabase, and a member's `profile_picture_url` on it is a
  // path or an address no gallery may draw, so a card is the initials tile
  // (the table draws the initials too). The Local Server's pictures are a
  // named limit in walkthrough 66.
  function localCard(r) {
    const member = r.member
    const name = member.name || 'Unnamed'
    const role = r.role || 'member'
    return {
      key: r.id,
      name,
      role: member.title || '',
      seatLabel: role.charAt(0).toUpperCase() + role.slice(1),
      avatarUrl: member.avatar_url || member.profile_picture_url || null,
      avatarOwner: null,
      seat: (
        <select
          value={role}
          onChange={(e) => handleRoleChange(r.id, e.target.value)}
          aria-label={`Role for ${name}`}
          className="ui-input rb-role cursor-pointer" data-size="sm" data-surface="dark"
          data-role={role}
        >
          <option value="member">Member</option>
          <option value="manager">Manager</option>
          <option value="reviewer">Reviewer</option>
        </select>
      ),
      actions: (
        <IconButton size="sm" Icon={UserMinus} danger title={`Remove ${name} from project`} onClick={() => confirmRemove(r)} />
      ),
    }
  }

  async function handleRoleChange(assignmentId, role) {
    if (!ctx?.updateTeamAssignment) return
    try {
      await ctx.updateTeamAssignment(assignmentId, { role })
    } catch (err) {
      console.error('[TeamView] role change failed:', err)
    }
  }

  async function handleDateChange(assignmentId, field, value) {
    if (!ctx?.updateTeamAssignment) return
    try {
      await ctx.updateTeamAssignment(assignmentId, { [field]: value || null })
    } catch (err) {
      console.error('[TeamView] date change failed:', err)
    }
  }

  // ── Row renderer ──

  function renderMemberRow(r) {
    const member = r.member
    return (
      <tr key={r.id} className="rb-team-row transition-colors">
        <Td>
          <div className="flex items-center gap-2">
            <MemberAvatar member={member} size={28} />
            <span className="text-dense" style={{ color: 'var(--color-ink)' }}>
              {member.name || 'Unnamed'}
            </span>
          </div>
        </Td>
        <Td>
          <span className="text-dense" style={{ color: 'var(--color-ink-2)' }}>
            {member.title || '--'}
          </span>
        </Td>
        <Td>
          <span className="text-dense" style={{ color: 'var(--color-ink-2)' }}>
            {member.department || '—'}
          </span>
        </Td>
        <Td>
          {/* P1 §7 audit: a kind of contract is a word, not data — the sans
              in sentence case (Q2, Q4); it was the mono and "Full-Time". */}
          <span className="rb-employment text-dense px-1.5 py-0.5 rounded-control"
            data-kind={member.employment_type === 'freelancer' ? 'freelancer' : 'full_time'}>
            {member.employment_type === 'freelancer' ? 'Freelancer' : 'Full-time'}
          </span>
        </Td>
        <Td>
          <select
            value={r.role || 'member'}
            onChange={(e) => handleRoleChange(r.id, e.target.value)}
            className="ui-input rb-role cursor-pointer" data-size="sm" data-surface="dark"
            data-role={r.role || 'member'}
          >
            <option value="member">Member</option>
            <option value="manager">Manager</option>
            <option value="reviewer">Reviewer</option>
          </select>
        </Td>
        <Td>
          <span className="text-dense font-mono tabular-nums" style={{ color: 'var(--color-ink-2)' }}>
            {r.taskCount}
          </span>
        </Td>
        <Td>
          <input
            type="date"
            value={r.start_date || ''}
            onChange={(e) => handleDateChange(r.id, 'start_date', e.target.value)}
            className="ui-input rb-team-date" data-size="sm" data-surface="dark"
            data-empty={r.start_date ? undefined : 'true'} style={{ colorScheme: 'dark' }}
          />
        </Td>
        <Td>
          <input
            type="date"
            value={r.end_date || ''}
            onChange={(e) => handleDateChange(r.id, 'end_date', e.target.value)}
            className="ui-input rb-team-date" data-size="sm" data-surface="dark"
            data-empty={r.end_date ? undefined : 'true'} style={{ colorScheme: 'dark' }}
          />
        </Td>
        <Td>
          <span className="text-dense" style={{ color: 'var(--color-ink-3)' }}>
            {member.email || '--'}
          </span>
        </Td>
        <Td>
          <button
            type="button"
            onClick={() => confirmRemove(r)}
            className="p-1 rounded-control hover:bg-hover transition-colors"
            title="Remove from project"
            style={{ color: 'var(--color-danger)' }}
          >
            <UserMinus className="w-3.5 h-3.5" />
          </button>
        </Td>
      </tr>
    )
  }

  // P1-74: the kit EmptyState in sentence case, as every R.A.B.B.I.T. view
  // draws it; it was an inline-styled capitalised span.
  if (!project) {
    return (
      <div className="h-full flex items-center justify-center" style={{ backgroundColor: 'var(--color-paper)' }}>
        <EmptyState Icon={Users} title="No project loaded" />
      </div>
    )
  }

  // ── Cloud branch (Session 6) ──
  // Supabase mode staffs projects through project_members (0013), not the
  // legacy team_assignments JSON. Everything below this return is the
  // local/drive UI, kept exactly as it was.
  if (cloudMode) {
    return <ProjectMembersPanel ctx={ctx} />
  }

  return (
    <div className="h-full flex flex-col" style={{ backgroundColor: 'var(--color-paper)' }}>
      {/* ── Toolbar ── */}
      <div className="flex items-center gap-2 px-4 py-2 flex-wrap flex-shrink-0" style={{ borderBottom: '1px solid var(--color-rule)' }}>
        {/* Filter */}
        <button type="button" onClick={() => setShowFilterPanel(!showFilterPanel)}
          className="rb-tool-toggle flex items-center gap-1.5 px-2 py-1.5 text-dense rounded-control hover:bg-hover transition-colors"
          data-active={filters.length > 0 ? 'true' : undefined}
          style={{ border: '1px solid var(--color-rule)' }}>
          <Filter className="w-3 h-3" />
          Filter{filters.length > 0 ? ` (${filters.length})` : ''}
        </button>

        {/* Sort */}
        <div className="flex items-center gap-1">
          <select value={sortField} onChange={e => setSortField(e.target.value)}
            className="ui-input rb-tool-toggle cursor-pointer" data-size="sm" data-surface="dark"
            data-active={sortField ? 'true' : undefined}>
            <option value="">Sort…</option>
            {TEAM_SORTABLE_FIELDS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
          </select>
          {sortField && (
            <button type="button" onClick={() => setSortDir(d => d === 'asc' ? 'desc' : 'asc')}
              className="p-1.5 rounded-control hover:bg-hover transition-colors"
              style={{ color: 'var(--color-ink)' }}>
              <ArrowUpDown className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div style={{ width: 1, height: 16, backgroundColor: 'var(--color-rule)' }} />

        {/* Group */}
        <select value={groupBy} onChange={e => setGroupBy(e.target.value)}
          className="ui-input rb-tool-toggle cursor-pointer" data-size="sm" data-surface="dark"
          data-active={groupBy ? 'true' : undefined}>
          {TEAM_GROUPABLE_FIELDS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
        </select>

        <div style={{ width: 1, height: 16, backgroundColor: 'var(--color-rule)' }} />

        {/* Table / Gallery (FX3): the kit Tabs, after the grouping, where
            the Assets tab has its switch. */}
        <Tabs label="View" panelId={TEAM_BODY_ID} items={TEAM_VIEW_ITEMS} value={view} onChange={setView} />

        <div style={{ width: 1, height: 16, backgroundColor: 'var(--color-rule)' }} />

        {/* Saved views */}
        <TeamSavedViewsDropdown views={savedViews} onLoad={loadView} onDelete={deleteSavedView} onSaveRequest={() => setShowSaveDialog(true)} />

        <div style={{ width: 1, height: 16, backgroundColor: 'var(--color-rule)' }} />

        {/* Search */}
        <div className="rb-field-wrap flex items-center flex-1 min-w-[120px] max-w-[240px] rounded-control" style={{ border: '1px solid var(--color-rule)', backgroundColor: 'var(--color-paper-raised)' }}>
          <Search className="w-3 h-3 ml-2 flex-shrink-0" style={{ color: 'var(--color-ink-3)' }} />
          <input type="text" value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Search members…"
            className="flex-1 min-w-0 px-2 py-1.5 bg-transparent text-dense" style={{ color: 'var(--color-ink)' }} />
          {search && (
            <button type="button" onClick={() => setSearch('')} className="p-1 mr-0.5 hover:bg-hover rounded-control transition-colors" style={{ color: 'var(--color-ink-3)' }}>
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* Right: count + assign button */}
        <div className="flex items-center gap-2 ml-auto">
          <span className="text-label font-mono uppercase" style={{ color: 'var(--color-ink-2)' }}>
            {processed.length}/{teamAssignments.length} member{teamAssignments.length === 1 ? '' : 's'}
          </span>
          <button type="button" onClick={openPicker}
            className="ui-btn" data-variant="primary" data-size="sm" data-surface="dark">
            <UserPlus aria-hidden="true" /> Assign members
          </button>
        </div>
      </div>

      {/* ── Filter panel ── */}
      {showFilterPanel && (
        <TeamFilterPanel filters={filters} onAdd={addFilter} onUpdate={updateFilter} onRemove={removeFilter} onClose={() => setShowFilterPanel(false)} />
      )}

      {/* ── Body ── */}
      <div className="flex-1 overflow-auto" id={TEAM_BODY_ID} role="tabpanel" aria-label={view === 'gallery' ? 'Gallery' : 'Table'}>
        {teamAssignments.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center gap-3">
            <Users className="w-8 h-8" style={{ color: 'var(--color-ink-3)' }} />
            <span className="text-caption italic" style={{ color: 'var(--color-ink-3)' }}>
              No team members assigned to this project yet.
            </span>
          </div>
        ) : view === 'gallery' ? (
          /* FX3: the same members, in the same order (sorted and filtered as
             the table is), as cards; each with the row's role select and
             remove. With Group by set, a heading per group as the table's,
             folding the same way (review round 1, R1-10: the cards were one
             run in the groups' order with nothing on screen saying why). */
          groups ? (
            groups.map(g => (
              <section key={g.key}>
                <button type="button" onClick={() => toggleGroup(g.key)} aria-expanded={!collapsedGroups.has(g.key)}
                  className="flex items-center gap-2 w-full px-3 py-2 text-left hover:bg-hover transition-colors"
                  style={{ borderBottom: '1px solid var(--color-rule)' }}>
                  <GroupHeadContent collapsed={collapsedGroups.has(g.key)} label={g.label} count={g.members.length} />
                </button>
                {!collapsedGroups.has(g.key) && <TeamGallery label={g.label} cards={g.members.map(localCard)} />}
              </section>
            ))
          ) : (
            <TeamGallery label="Project team" cards={sorted.map(localCard)} />
          )
        ) : (
          <table className="w-full" style={{ borderCollapse: 'separate', borderSpacing: '0 2px' }}>
            <thead className="sticky top-0 z-10">
              <tr style={{ borderBottom: '1px solid var(--color-rule)' }}>
                <Th>Name</Th>
                <Th>Title</Th>
                <Th>Department</Th>
                <Th>Type</Th>
                <Th>Role</Th>
                <Th>Tasks</Th>
                <Th>Start</Th>
                <Th>End</Th>
                <Th>Email</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {groups ? (
                groups.map(g => (
                  <React.Fragment key={g.key}>
                    <tr>
                      <td colSpan={10}>
                        <div className="flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-hover transition-colors"
                          onClick={() => toggleGroup(g.key)}
                          style={{ borderBottom: '1px solid var(--color-rule)' }}>
                          <GroupHeadContent collapsed={collapsedGroups.has(g.key)} label={g.label} count={g.members.length} />
                        </div>
                      </td>
                    </tr>
                    {!collapsedGroups.has(g.key) && g.members.map(r => renderMemberRow(r))}
                  </React.Fragment>
                ))
              ) : (
                sorted.map(r => renderMemberRow(r))
              )}
            </tbody>
          </table>
        )}
      </div>

      {/* ── Save view dialog ── */}
      {showSaveDialog && (
        /* The kit's Dialog at its confirm width (R11). The backdrop still
           closes it, Enter in the name field still saves; the title reads
           as a title (Dialog's H2, sentence case), not a Label-step shout. */
        <Dialog
          title="Save current view"
          width="confirm"
          onClose={() => setShowSaveDialog(false)}
          dismissOnBackdrop
          footer={(
            <>
              <Button onClick={() => setShowSaveDialog(false)}>Cancel</Button>
              <Button variant="primary" onClick={saveCurrentView}>Save</Button>
            </>
          )}
        >
          <input autoFocus value={saveName} onChange={e => setSaveName(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') saveCurrentView() }}
            placeholder="View name…"
            className="ui-input" data-size="md" data-surface="dark" />
        </Dialog>
      )}

      {/* ── Member picker modal ── */}
      {showPicker && (
        <MemberPickerModal
          members={availableMembers}
          loading={tm.loading}
          onConfirm={handleAssignMultiple}
          onClose={() => setShowPicker(false)}
        />
      )}
    </div>
  )
}

// ─── Cloud roster panel (Supabase project_members, Session 6) ───
//
// One card = the whole roster (common region). The add-member picker sits
// first in the card (serial position), each row groups avatar + name +
// username + title tight on the left (proximity), the role select carries
// a one-line description of the selected role (exactly 3 choices, default
// 'member'), and remove is a subdued icon at the far right, well away from
// the select (Fitts). Mutations go through the provider's optimistic
// project-member API; the DB (0013 RLS) is the real gate — canOnProject()
// here is presentation only. Non-managers get the read-only list.

// 0151 (build 6): the reviewer seat's words follow the rule
// (projectRoleMatrix.js's project.items.write and canWorkOnTask): a reviewer
// is no longer read-only.
const PROJECT_ROLE_OPTIONS = [
  { value: 'member',   label: 'Member',   desc: 'Edits project content' },
  { value: 'manager',  label: 'Manager',  desc: 'Edits everything and manages this roster' },
  { value: 'reviewer', label: 'Reviewer', desc: 'Creates and changes assets, scenes, shots, levels and experiences; works on their own tasks; comments; never deletes' },
]
const PROJECT_ROLE_RANK = { manager: 0, member: 1, reviewer: 2 }

function ProjectMembersPanel({ ctx }) {
  const perms = usePermissions()
  const dir = useWorkspaceMembers()
  const [search, setSearch] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const pickerRef = useRef(null)
  const [view, setView] = useTeamView()

  const projectMembers = ctx?.projectMembers || []
  // 🚨 Session 29 added `ready`. `project.roster.manage` has no unstaffed
  // opening and admits ONLY a project manager, so without it this panel drops
  // to the read-only list for a real manager until their session resolves —
  // and permanently if getSession() hangs. Same omission as
  // DashboardTasksView and TaskDetailPopup; all three were found by
  // writeGate.test.js rather than by anyone hitting them.
  const canManage = canOnProject({
    appRole:     perms.role,
    projectRole: ctx?.myProjectRole,
    isStaffed:   ctx?.projectIsStaffed,
    ready:       perms.ready,
  }, 'project.roster.manage')

  // user_id → directory row (display_name / username / title / avatar)
  const dirById = useMemo(() => {
    const map = {}
    for (const m of dir.members) map[m.user_id] = m
    return map
  }, [dir.members])

  const seatedIds = useMemo(
    () => new Set(projectMembers.map(pm => pm.user_id)),
    [projectMembers],
  )

  // Active directory members without a seat yet, narrowed by the search box.
  const available = useMemo(() => {
    const s = search.trim().toLowerCase()
    return dir.members.filter(m => {
      if (seatedIds.has(m.user_id) || m.is_active === false) return false
      if (!s) return true
      return (m.display_name || '').toLowerCase().includes(s)
        || (m.username || '').toLowerCase().includes(s)
        || (m.title || '').toLowerCase().includes(s)
    })
  }, [dir.members, seatedIds, search])

  // Managers first, then members, then reviewers; name within each.
  const seated = useMemo(() => {
    return [...projectMembers].sort((a, b) => {
      const ra = PROJECT_ROLE_RANK[a.project_role] ?? 9
      const rb = PROJECT_ROLE_RANK[b.project_role] ?? 9
      if (ra !== rb) return ra - rb
      const na = (dirById[a.user_id]?.display_name || dirById[a.user_id]?.username || '').toLowerCase()
      const nb = (dirById[b.user_id]?.display_name || dirById[b.user_id]?.username || '').toLowerCase()
      return na.localeCompare(nb)
    })
  }, [projectMembers, dirById])

  // Close the picker dropdown on outside click (same pattern as the saved
  // views dropdown below).
  useEffect(() => {
    if (!pickerOpen) return
    function handleClick(e) {
      if (pickerRef.current && !pickerRef.current.contains(e.target)) setPickerOpen(false)
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [pickerOpen])

  async function handleAdd(userId) {
    if (!ctx?.addProjectMember) return
    setSearch('')
    setPickerOpen(false)
    try {
      await ctx.addProjectMember(userId, 'member')
    } catch (err) {
      console.error('[TeamView] add project member failed:', err)
    }
  }

  async function handleSeatRoleChange(userId, role) {
    if (!ctx?.updateProjectMemberRole) return
    try {
      await ctx.updateProjectMemberRole(userId, role)
    } catch (err) {
      console.error('[TeamView] project role change failed:', err)
    }
  }

  async function handleSeatRemove(userId, name) {
    if (!ctx?.removeProjectMember) return
    if (!window.confirm(`Remove "${name}" from this project's roster?`)) return
    try {
      await ctx.removeProjectMember(userId)
    } catch (err) {
      console.error('[TeamView] remove project member failed:', err)
    }
  }

  return (
    <div className="h-full overflow-auto" style={{ backgroundColor: 'var(--color-paper)' }}>
      <div className="max-w-2xl mx-auto px-6 py-6">
        {/* ── Roster card ── */}
        <div className="rounded-control" style={{ backgroundColor: 'var(--color-paper-raised)', border: '1px solid var(--color-rule)' }}>
          <div className="flex items-center gap-2 px-4 py-3" style={{ borderBottom: '1px solid var(--color-rule)' }}>
            <Users className="w-4 h-4 flex-shrink-0" style={{ color: 'var(--color-ink)' }} />
            <span className="text-label uppercase font-semibold" style={{ color: 'var(--color-ink)' }}>
              Project Roster
            </span>
            {/* Table / Gallery (FX3): the kit Tabs the Assets tab switches
                with, in the roster's own header beside the seats they show
                (review round 1, R1-08: a toolbar of its own put them at the
                page's left edge, 300px from the roster at 1280). They take
                the header's whole height, sitting on its rule, so the active
                tab's underline is the header's edge (R2-07: it floated 12px
                above it) and the header keeps its height. */}
            <span className="ml-auto self-stretch flex items-end -my-3">
              <Tabs label="View" panelId={TEAM_BODY_ID} items={TEAM_VIEW_ITEMS} value={view} onChange={setView} />
            </span>
            <span className="text-dense font-mono" style={{ color: 'var(--color-ink-3)' }}>
              {seated.length} seat{seated.length === 1 ? '' : 's'}
            </span>
          </div>

          {/* Add-member picker — first thing in the card */}
          {canManage && (
            <div ref={pickerRef} className="relative px-4 py-3" style={{ borderBottom: '1px solid var(--color-rule)' }}>
              <div className="rb-field-wrap flex items-center gap-2 px-2 rounded-control" style={{ border: '1px solid var(--color-rule)', backgroundColor: 'var(--color-paper)' }}>
                <UserPlus className="w-3.5 h-3.5 flex-shrink-0" style={{ color: 'var(--color-ink)' }} />
                <input
                  type="text"
                  value={search}
                  onChange={e => { setSearch(e.target.value); setPickerOpen(true) }}
                  onFocus={() => setPickerOpen(true)}
                  placeholder="Add member — search the workspace directory…"
                  className="flex-1 min-w-0 px-2 py-1.5 bg-transparent text-dense" style={{ color: 'var(--color-ink)' }}
                />
              </div>
              {pickerOpen && (
                <div className="absolute left-4 right-4 mt-1 z-40 rounded-float shadow-float overflow-y-auto"
                  style={{ backgroundColor: 'var(--color-paper-raised)', border: '1px solid var(--color-rule)', maxHeight: 220 }}>
                  {dir.loading ? (
                    <div className="px-3 py-2 text-dense italic" style={{ color: 'var(--color-ink-3)' }}>
                      Loading directory…
                    </div>
                  ) : available.length === 0 ? (
                    <div className="px-3 py-2 text-dense italic" style={{ color: 'var(--color-ink-3)' }}>
                      {search.trim() ? 'No matches.' : 'Every active workspace member is already on the roster.'}
                    </div>
                  ) : (
                    available.map(m => (
                      <button
                        key={m.user_id}
                        type="button"
                        onClick={() => handleAdd(m.user_id)}
                        className="flex items-center gap-2.5 w-full px-3 py-2 text-left hover:bg-hover transition-colors"
                        style={{ borderBottom: '1px solid var(--color-rule)' }}
                      >
                        <MemberAvatar member={{ name: m.display_name || m.username }} size={28} />
                        <div className="flex-1 min-w-0">
                          {/* A person's name is not data: the sans (P1 §7 audit, Q4). */}
                          <div className="text-dense" style={{ color: 'var(--color-ink)' }}>
                            {m.display_name || m.username || 'Unnamed'}
                          </div>
                          <div className="text-dense truncate" style={{ color: 'var(--color-ink-3)' }}>
                            {[m.username ? `@${m.username}` : null, m.title].filter(Boolean).join(' — ') || '—'}
                          </div>
                        </div>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          )}

          {/* Seats (or the unstaffed explainer): the region the header's
              Table / Gallery switches (FX3). */}
          <div id={TEAM_BODY_ID} role="tabpanel" aria-label={view === 'gallery' ? 'Gallery' : 'Table'}>
          {seated.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
              <Users className="w-6 h-6" style={{ color: 'var(--color-ink-3)' }} />
              {/* 0151 (build 6): a project with no team is closed, not open. */}
              <span className="text-caption italic" style={{ color: 'var(--color-ink-3)' }}>
                {ctx?.projectRosterReady === false
                  ? 'Reading the team…'
                  : 'No team yet — until it has one, only an admin or a company manager can change this project. Add people to give each of them a seat on it.'}
              </span>
            </div>
          ) : view === 'gallery' ? (
            /* FX3: the same seats in the same order as cards, on the paper
               inside the roster card; each card carries its row's controls
               (the seat select, or the read-only seat; remove for a manager). */
            <TeamGallery
              label="Project roster"
              cards={seated.map(pm => {
                const m = dirById[pm.user_id]
                const name = m?.display_name || m?.username || 'Unknown member'
                const role = pm.project_role || 'member'
                const roleDef = PROJECT_ROLE_OPTIONS.find(o => o.value === role) || PROJECT_ROLE_OPTIONS[0]
                return {
                  key: pm.user_id,
                  name,
                  // The row's second line, in the row's order and words —
                  // "@username — Title" — so two people of one name stay two
                  // (review rounds 1 and 2, R1-09, R2-08).
                  role: [m?.username ? `@${m.username}` : null, m?.title].filter(Boolean).join(' — '),
                  seatLabel: roleDef.label,
                  avatarUrl: m?.avatar_url || null,
                  // Whose picture it must be: the uploaders' {workspace}/{user}/… (R1-05).
                  avatarOwner: m ? { workspaceId: m.workspace_id, userId: pm.user_id } : null,
                  seat: canManage ? (
                    <select
                      value={role}
                      onChange={e => handleSeatRoleChange(pm.user_id, e.target.value)}
                      aria-label={`Seat for ${name}`}
                      title={roleDef.desc}
                      className="ui-input rb-role cursor-pointer" data-size="sm" data-surface="dark"
                      data-role={role}
                    >
                      {PROJECT_ROLE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  ) : (
                    <span className="rb-role px-1.5 py-0.5 text-dense rounded-control" data-role={role} title={roleDef.desc}>
                      {roleDef.label}
                    </span>
                  ),
                  actions: canManage ? (
                    <IconButton size="sm" Icon={UserMinus} title={`Remove ${name} from roster`}
                      onClick={() => handleSeatRemove(pm.user_id, name)} />
                  ) : null,
                }
              })}
            />
          ) : (
            seated.map(pm => {
              const m = dirById[pm.user_id]
              const name = m?.display_name || m?.username || 'Unknown member'
              const role = pm.project_role || 'member'
              const roleDef = PROJECT_ROLE_OPTIONS.find(o => o.value === role) || PROJECT_ROLE_OPTIONS[0]
              return (
                <div key={pm.user_id} className="flex items-center gap-3 px-4 py-3" style={{ borderBottom: '1px solid var(--color-rule)' }}>
                  {/* identity cluster */}
                  <MemberAvatar member={{ name }} size={28} />
                  <div className="flex-1 min-w-0">
                    <div className="text-dense" style={{ color: 'var(--color-ink)' }}>{name}</div>
                    <div className="text-dense truncate" style={{ color: 'var(--color-ink-3)' }}>
                      {[m?.username ? `@${m.username}` : null, m?.title].filter(Boolean).join(' — ') || '--'}
                    </div>
                  </div>
                  {/* role control (read-only badge for non-managers) */}
                  <div className="flex flex-col items-end gap-0.5 flex-shrink-0">
                    {canManage ? (
                      <select
                        value={role}
                        onChange={e => handleSeatRoleChange(pm.user_id, e.target.value)}
                        className="ui-input rb-role cursor-pointer" data-size="sm" data-surface="dark"
                        data-role={role}
                      >
                        {PROJECT_ROLE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </select>
                    ) : (
                      <span className="rb-role px-1.5 py-0.5 text-dense rounded-control" data-role={role}>
                        {roleDef.label}
                      </span>
                    )}
                    <span className="text-dense" style={{ color: 'var(--color-ink-3)' }}>{roleDef.desc}</span>
                  </div>
                  {/* remove — far right, clear of the role select */}
                  {canManage && (
                    <button
                      type="button"
                      onClick={() => handleSeatRemove(pm.user_id, name)}
                      className="p-1 ml-3 rounded-control hover:bg-hover transition-colors flex-shrink-0"
                      title="Remove from roster"
                      style={{ color: 'var(--color-ink-3)' }}
                    >
                      <UserMinus className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )
            })
          )}
          </div>
        </div>

        {dir.error && (
          <div className="mt-2 text-caption" style={{ color: 'var(--color-danger)' }}>
            Directory unavailable: {dir.error}
          </div>
        )}
      </div>
    </div>
  )
}

// ─── Member picker modal (multi-select with checkboxes) ───
function MemberPickerModal({ members, loading, onConfirm, onClose }) {
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState(new Set())
  const [assigning, setAssigning] = useState(false)

  const filtered = useMemo(() => {
    const s = search.trim().toLowerCase()
    if (!s) return members
    return members.filter(m =>
      (m.name || '').toLowerCase().includes(s) ||
      (m.email || '').toLowerCase().includes(s) ||
      (m.department || '').toLowerCase().includes(s)
    )
  }, [members, search])

  function toggleMember(id) {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function selectAll() {
    setSelected(new Set(filtered.map(m => m.id)))
  }

  function selectNone() {
    setSelected(new Set())
  }

  async function handleConfirm() {
    if (selected.size === 0) return
    setAssigning(true)
    try {
      await onConfirm([...selected])
    } catch (err) {
      console.error('[MemberPicker] confirm failed:', err)
    } finally {
      setAssigning(false)
    }
  }

  // The kit's Dialog (R11; Q17). Search, list, selection and confirm are
  // unchanged; the backdrop click still closes it (dismissOnBackdrop). The
  // title reads as a title — sentence case at the Dialog's H2, not a
  // Label-step shout — and the count sits in the footer with the actions.
  return (
    <Dialog
      title="Assign team members"
      onClose={onClose}
      dismissOnBackdrop
      busy={assigning}
      footer={(
        <>
          <span className="text-caption font-mono tabular-nums" style={{ color: 'var(--color-ink-2)', marginRight: 'auto' }}>
            {selected.size} selected
          </span>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={handleConfirm} disabled={selected.size === 0 || assigning}>
            {assigning ? 'Adding…' : `Add ${selected.size || ''} member${selected.size === 1 ? '' : 's'}`}
          </Button>
        </>
      )}
    >
        <div className="rb-picker">
        {/* Search */}
        <div className="rb-picker-search px-4 py-2 flex items-center gap-2" style={{ borderBottom: '1px solid var(--color-rule)' }}>
          <input
            autoFocus
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, email, or department..."
            className="ui-input flex-1" data-size="sm" data-surface="dark"
          />
          {filtered.length > 0 && (
            <button
              type="button"
              onClick={selected.size === filtered.length ? selectNone : selectAll}
              className="text-dense px-2 py-1 rounded-control hover:bg-hover transition-colors whitespace-nowrap"
              style={{ color: 'var(--color-ink-2)' }}
            >
              {selected.size === filtered.length ? 'None' : 'All'}
            </button>
          )}
        </div>

        {/* List */}
        <div className="flex-1 overflow-auto">
          {loading ? (
            <div className="flex items-center justify-center py-10">
              <span className="text-dense italic" style={{ color: 'var(--color-ink-3)' }}>Loading members...</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-10 gap-2">
              <Users className="w-6 h-6" style={{ color: 'var(--color-ink-3)' }} />
              {/* A sentence, not data: the sans, upright (P1 §7 audit, Q4). */}
              <span className="text-caption" style={{ color: 'var(--color-ink-3)' }}>
                {members.length === 0 ? 'All members are already assigned, or none exist in the database.' : 'No matches.'}
              </span>
            </div>
          ) : (
            filtered.map(m => {
              const checked = selected.has(m.id)
              return (
                <label
                  key={m.id}
                  className="rb-picker-row flex items-center gap-3 w-full px-4 py-2.5 cursor-pointer transition-colors"
                  data-checked={checked ? 'true' : undefined}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleMember(m.id)}
                    className="accent-signal w-4 h-4 flex-shrink-0 cursor-pointer"
                  />
                  <MemberAvatar member={m} size={28} />
                  <div className="flex-1 min-w-0">
                    <div className="text-dense" style={{ color: 'var(--color-ink)' }}>{m.name || 'Unnamed'}</div>
                    <div className="text-dense truncate" style={{ color: 'var(--color-ink-3)' }}>
                      {[m.title, m.department].filter(Boolean).join(' \u2014 ') || '--'}
                    </div>
                  </div>
                  <span className="text-dense flex-shrink-0" style={{ color: 'var(--color-ink-3)' }}>{m.email || ''}</span>
                </label>
              )
            })
          )}
        </div>

        </div>
    </Dialog>
  )
}

// ─── A group's heading: its chevron, its name, its count ───
// One drawing for the Local Server table's group rows and the gallery's group
// headings (FX3 review round 2, R2-09: the gallery's was a copy).
function GroupHeadContent({ collapsed, label, count }) {
  return (
    <>
      {collapsed
        ? <ChevronRight className="w-3 h-3" style={{ color: 'var(--color-ink-3)' }} />
        : <ChevronDown className="w-3 h-3" style={{ color: 'var(--color-ink-3)' }} />}
      <span className="text-label font-semibold uppercase" style={{ color: 'var(--color-ink)' }}>{label}</span>
      <span className="text-caption font-mono" style={{ color: 'var(--color-ink-3)' }}>{count}</span>
    </>
  )
}

// ─── Member avatar (initials circle) ───
function MemberAvatar({ member, size = 28 }) {
  const initials = (member?.name || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(w => w[0]?.toUpperCase() || '')
    .join('')
  return (
    /* T2: the size was `Math.max(8, size * 0.38)`, and MemberAvatar is called
       at 24 and 28 and nothing else — so it rendered at 9.12px and 10.64px,
       both BELOW §3.1's 11px floor and neither of them on the scale. A
       computed size cannot be on a seven-step scale by accident, and this one
       was not.

       🚨 CAPTION, NOT DENSE, AND THE CIRCLE IS WHY. The map's answer for a
       plain <div> under 12.5px on a surface its Dense-file list does not name
       is Dense — but the map reasons about a role, not about a 24px box with
       no `overflow`. Measured in the browser, two capitals at each step,
       against a 24px circle:

         text-dense  (13/600)   WW 25.64   MW 24.31   MM 23.25   ← two overflow
         text-caption(12/600)   WW 23.67   MW 22.44   MM 21.47   ← all fit
         text-label  (11/600)   WW 23.02   MW 21.89   MM 21.00

       At Dense the glyphs render OUTSIDE the circle, and nothing in the repo
       would have caught it: `scrollWidth === clientWidth` on a fixed-width
       flex box with visible overflow, so neither the page check's
       document-level overflow test nor a per-cell `scrollWidth` test can go
       red. A reviewer measured it with `Range.getBoundingClientRect`.

       Caption is one step down and still 2.9px up from where this started.
       Sans because `classifyMono` finds no data evidence — initials are a NAME
       compressed, not an identifier — and 600 because a two-letter chip has no
       other way to hold its own.

       📌 FOR B1, which owns Team (plan §5): no step on the scale clears the
       circle's INSCRIBED width at 24px. 12px caps are ~8.6px tall, so at the
       cap line a 24px circle offers about 22.4px, and WW is 23.67 at Caption
       and 23.02 even at Label. The chip wants to be 28px, not the type to be
       smaller. Two of the four call sites already are 28 — `:805` and `:988`
       — and it is `:324` and `:770` that pass 24.

       B1 (2026-09-23) took the call: every call site passes 28 and the
       default is 28, so the Caption initials sit inside the circle at every
       width T2 measured (WW 23.67 against about 26.4px of room at 28). */
    <div
      className="flex items-center justify-center rounded-full flex-shrink-0 text-caption font-semibold"
      style={{
        width: size,
        height: size,
        // paper with a hairline: the chip sits on the raised roster panel, where
        // the raised paper it was mapped to drew no circle at all (B1 R1).
        backgroundColor: 'var(--color-paper)',
        border: '1px solid var(--color-rule)',
        color: 'var(--color-ink)',
      }}
    >
      {initials}
    </div>
  )
}

// ─── Table atoms (dark theme) ───
function Th({ children }) {
  return (
    /* R06: the head is sticky, and with no ground of its own the rows
       scrolled through its text. The raised paper is the kit Table's head
       token; the cells take the kit's 8px 12px (§3.3). */
    <th className="px-3 py-2 text-label uppercase text-left" style={{ color: 'var(--color-ink-3)', backgroundColor: 'var(--color-paper-raised)', borderBottom: '1px solid var(--color-rule)' }}>
      {children}
    </th>
  )
}
function Td({ children }) {
  return <td className="px-3 py-2 align-middle">{children}</td>
}

// ─── Filter panel ───
function TeamFilterPanel({ filters, onAdd, onUpdate, onRemove, onClose }) {
  function getOptions(f) {
    const def = TEAM_FILTER_FIELDS.find(ff => ff.value === f.field)
    if (!def) return []
    return (def.options || []).map(o => ({ value: o, label: fmt(o) }))
  }
  function getType(f) {
    return TEAM_FILTER_FIELDS.find(ff => ff.value === f.field)?.type || 'text'
  }
  return (
    <div className="px-4 py-2.5 flex flex-col gap-2 flex-shrink-0" style={{ borderBottom: '1px solid var(--color-rule)', backgroundColor: 'var(--color-paper)' }}>
      {filters.map((f, i) => {
        const type = getType(f)
        const ops = FILTER_OPS[type] || FILTER_OPS.text
        const needsValue = !['is_empty','is_not_empty'].includes(f.op)
        return (
          <div key={i} className="flex items-center gap-2">
            <span className="text-label uppercase font-semibold" style={{ color: 'var(--color-ink-3)', width: 40 }}>
              {i === 0 ? 'Where' : 'And'}
            </span>
            <select value={f.field} onChange={e => onUpdate(i, { field: e.target.value, value: '' })}
              className="ui-input" data-size="sm" data-surface="dark">
              {TEAM_FILTER_FIELDS.map(ff => <option key={ff.value} value={ff.value}>{ff.label}</option>)}
            </select>
            <select value={f.op} onChange={e => onUpdate(i, { op: e.target.value })}
              className="ui-input" data-size="sm" data-surface="dark">
              {ops.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            {needsValue && (
              type === 'select' ? (
                <select value={f.value} onChange={e => onUpdate(i, { value: e.target.value })}
                  className="ui-input" data-size="sm" data-surface="dark">
                  <option value="">Select…</option>
                  {getOptions(f).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              ) : (
                <input type="text" value={f.value || ''} onChange={e => onUpdate(i, { value: e.target.value })}
                  className="ui-input w-32" data-size="sm" data-surface="dark"
                  placeholder="value…" />
              )
            )}
            <button type="button" onClick={() => onRemove(i)}
              className="p-1 rounded-control hover:bg-hover transition-colors" style={{ color: 'var(--color-ink-3)' }}>
              <X className="w-3 h-3" />
            </button>
          </div>
        )
      })}
      <div className="flex items-center gap-2">
        <button type="button" onClick={onAdd}
          className="flex items-center gap-1 px-2.5 py-1 text-dense rounded-control hover:bg-hover transition-colors"
          style={{ color: 'var(--color-ink)', border: '1px solid var(--color-rule)' }}>
          <Plus className="w-3 h-3" /> Add filter
        </button>
        <button type="button" onClick={onClose}
          className="px-2.5 py-1 text-dense rounded-control hover:bg-hover transition-colors"
          style={{ color: 'var(--color-ink-3)', border: '1px solid var(--color-rule)' }}>
          Done
        </button>
      </div>
    </div>
  )
}

// ─── Saved views dropdown ───
function TeamSavedViewsDropdown({ views, onLoad, onDelete, onSaveRequest }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)

  useEffect(() => {
    if (!open) return
    function handleClick(e) {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [open])

  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen(o => !o)}
        className="rb-saved-views p-1.5 rounded-control hover:bg-hover transition-colors"
        data-active={views.length > 0 ? 'true' : undefined}
        title="Saved views">
        <BookmarkPlus className="w-3.5 h-3.5" />
      </button>
      {open && (
        <div className="absolute right-0 mt-1 z-40 rounded-float shadow-float overflow-hidden"
          style={{ backgroundColor: 'var(--color-paper-raised)', border: '1px solid var(--color-rule)', minWidth: 180, maxHeight: 240 }}>
          <div className="overflow-y-auto" style={{ maxHeight: 200 }}>
            {views.length === 0 ? (
              <div className="px-3 py-2 text-dense italic" style={{ color: 'var(--color-ink-3)' }}>
                No saved views yet
              </div>
            ) : (
              views.map(v => (
                <div key={v.id}
                  className="flex items-center gap-2 px-3 py-1.5 hover:bg-hover transition-colors cursor-pointer"
                  style={{ borderBottom: '1px solid var(--color-rule)' }}>
                  <span className="flex-1 text-dense truncate" style={{ color: 'var(--color-ink)' }}
                    onClick={() => { onLoad(v); setOpen(false) }}>
                    {v.name}
                  </span>
                  <button type="button" onClick={() => onDelete(v.id)}
                    className="p-0.5 rounded-control hover:bg-hover transition-colors" style={{ color: 'var(--color-ink-3)' }}>
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))
            )}
          </div>
          <button type="button" onClick={() => { onSaveRequest(); setOpen(false) }}
            className="w-full px-3 py-2 text-dense hover:bg-hover transition-colors text-left"
            style={{ color: 'var(--color-ink)', borderTop: '1px solid var(--color-rule)' }}>
            <Save className="w-3 h-3 inline-block mr-1.5" /> Save current view
          </button>
        </div>
      )}
    </div>
  )
}
