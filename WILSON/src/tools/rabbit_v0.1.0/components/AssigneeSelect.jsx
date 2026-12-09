// =============================================================================
// AssigneeSelect — 0150 (build 6): the "Assigned to" picker of an asset, a
// scene, a shot, a level or an experience. A native select, like the task
// window's Assignee (TaskDetailPopup), so it reads the same everywhere.
//
//   value    the assigned person's id, or null
//   people   who may be chosen (useAssignablePeople)
//   onChange called with an id, or null for "nobody"
//   disabled greyed when the person may not change the row; `reason` says why
//            (Session 29, "keep button gray and explain why")
//
// A current assignee who is not in `people` (on the company, off the team) is
// kept as an option named from `allPeople` when given, so the select never
// shows a blank for someone who is assigned and never rewrites the row on open.
// =============================================================================

export default function AssigneeSelect({
  value, people = [], allPeople = [], onChange, disabled = false, reason = null,
  className = 'ui-input rb-task-prop', label = 'Assigned to', id,
}) {
  const current = value || ''
  const listed = people.some(p => p.id === current)
  const outsider = current && !listed
    ? (allPeople.find(p => p.id === current) || { id: current, name: 'Someone not on this project' })
    : null
  return (
    <select
      id={id}
      value={current}
      onChange={e => onChange?.(e.target.value || null)}
      disabled={disabled}
      title={disabled && reason ? reason : undefined}
      aria-label={label}
      className={className}
      data-empty={current ? 'false' : 'true'}
    >
      <option value="">—</option>
      {outsider && <option value={outsider.id}>{outsider.name}</option>}
      {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
  )
}
