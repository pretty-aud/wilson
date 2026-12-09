// ============================================================
// RABBIT — TaskDetailPopup (shared)
// ============================================================
//
// Two-column layout:
//   LEFT  — the task's ITEMS (FX2, 0096: the assets, scenes, shots, levels
//           and experiences it is about, the scene window's Assets table in
//           the same parts), then a folding Files section per item (VW1m)
//   RIGHT — task properties, description, notes
//
// The header + status accent bar spans the full width of both
// columns. Relation dropdowns for scene/shot/level/experience
// only appear when the corresponding database is toggled on.
//
// VW1m (2026-10-16), her rulings (docs/design/CUSTOM_VIEWS_QUESTIONS.md,
// batches 12 and 14): no item counts for more than another, so the files
// column no longer shows one asset's, one shot's and one scene's files. Her
// Q-N2 ("A section per item"): ONE folding Files section per LIVE item, in
// the Items table's Sort, the first open and the others closed (Chunking,
// progressive disclosure: one item's files at a time). Her Q-N3 ("Folder of
// its section"): each section is its own item's FileManager, so a file added
// there is filed in that item's folder, named after the task as before.

import { useState, useEffect, useMemo, useRef } from 'react'
import {
  Trash2, DollarSign,
  ChevronDown, ChevronRight, FolderOpen,
} from 'lucide-react'
import { useRabbit } from '../state/RabbitProvider'
// Phase 7 (Track A A2, 2026-09-06): the status dropdown warns about
// unfinished predecessors, then continues if asked. This popup is rendered by
// the Tasks tab, the Timeline, Scenes, Levels, Experiences and the Dashboard,
// so wiring it here covers all six; the Dashboard passes a ctx with no
// dependency rows, where the check has nothing to read (stated limit,
// docs/OUTSTANDING.md).
import { useDependencyStatusGuard } from '../components/DependencyStatusGuard'
import { useRosterMembers } from '../../../components/TeamMembers/useRosterMembers'
import { useRateCard } from '../../../components/RateCard/useRateCard'
import { usePermissions } from '../../../permissions/usePermissions'
import { canWorkOnTask, taskWorkDeniedReason } from '../../../permissions/projectRoleMatrix'
import GatedAction from '../../../permissions/GatedAction'
import { useProjectAccess } from '../state/useProjectAccess'
import FileManager from './FileManager'
// Build 6: the task's web links (task_links), which no screen showed.
import TaskLinksList from './TaskLinksList'
// FX2 (0096): the Items table, in the scene window's relation parts. VW1m:
// with the one reading of the task's items it and the Files sections share,
// and its Sort, which the Files sections follow.
import { TaskItemsTable, useTaskItemsView, useTaskItemSort, ITEM_GLYPH } from './RelationsPanel'
import { ITEM_KINDS, KIND_LABEL, KIND_LABEL_PLURAL, isItemKind, sortItemsForDisplay } from '../state/taskItemsModel'
import { useRemovalAsk } from './RemovalQuestion'
import { Dialog, Button, Field, EmptyState, StatusBanner, StatusDot, statusMeta, Switch } from '../../../ui'
// Post-overhaul F10 (rabbit A6): the title's editor is the kit's useInlineText.
import { useInlineText } from '../../../ui'
// Post-overhaul S3c, step 1: which shot list holds a linked scene or shot,
// and the pickers' active-list default.
import LinkHome from '../views/scenes/LinkHome'
import { pickerRows, otherListRows } from '../views/scenes/linkHomes'
// Priority as a status TONE, from the one place that decides it: the
// Dashboard renders this popup over its own task table, and the two must
// not disagree about which priorities are marked.
// VW1m (2026-10-16): and a task's item names of one kind, "A, B", A to Z,
// read from a Dashboard row's items, as the Dashboard's own column reads them.
import { priorityTone, itemNamesOf } from '../../../components/Dashboard/dashboardTaskModel'
import '../views/rabbitTasks.css'
// MO3 (0126, 0127): `[[` and `#` in the task's words, its tags, its links and what mentions it.
import MentionTextArea from './mentions/MentionTextArea'
import MentionText from './mentions/MentionText'
import MentionedIn from './mentions/MentionedIn'
import ItemTags from './mentions/ItemTags'
import { useItemLinks, linksByKey } from './mentions/useItemLinks'

// ── Constants ──
const TASK_STATUSES = [
  'waiting_to_start','in_progress','pending_review','needs_revisions',
  'approved','final','blocked','on_hold','omitted',
]
const PRIORITIES = ['low','medium','high','urgent']

// Status: the kit's one source (StatusBadge / StatusDot / statusMeta), so the
// words and the dot match the Tasks table and the Dashboard. Priority: its
// tone from priorityTone(), its word sentence case (Q2).
const PRIORITY_LABELS = { low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent' }
function fmt(s) { return (s || '').replace(/_/g, ' ') }
// How a read-out link is changed where the window cannot (the Dashboard's).
const RELINK_WORDS = 'Open the project in R.A.B.B.I.T. to re-link this task'
// Build 6 (0151): a task's fields only the entity gate writes, even on a
// reviewer's own task — its assignee, and the Placement pickers' fields (its
// items before 0096).
const ENTITY_ONLY_FIELDS = ['assignee_id', 'asset_id', 'scene_id', 'shot_id', 'level_id', 'experience_id']

// ═════════════════════════════════════════════════════
// MAIN EXPORT
// ═════════════════════════════════════════════════════
export default function TaskDetailPopup({ taskId, ctx, onClose }) {
  const task = (ctx?.tasks || []).find(t => t.id === taskId)
  const guard = useDependencyStatusGuard(ctx)
  // Post-overhaul S5b (constraint 9): with a bid version open, Delete may
  // set the task aside instead (another version holds it); when it has work
  // on it, that is asked first. Anything else runs at once, as it always did.
  const removal = useRemovalAsk(ctx)
  // MO3: the task's links (the typed ones' keys draw its words as links) and its tags. The server makes a typed
  // link when the words are saved, so the links are read again a moment after each save of either text.
  const rabbit = useRabbit()
  const getAdapter = rabbit?.getAdapter
  const itemLinks = useItemLinks(getAdapter, 'task', task?.id)
  const linkKeys = useMemo(() => linksByKey(itemLinks.out), [itemLinks.out])
  const tagsRef = useRef(null)
  const reloadLinks = itemLinks.reload
  useEffect(() => {
    if (!task?.id) return undefined
    const timer = setTimeout(() => reloadLinks(), 800)
    return () => clearTimeout(timer)
  }, [task?.id, task?.description, task?.notes, reloadLinks])
  const assets = ctx?.assets || []
  const phases = ctx?.phases || []
  const project = ctx?.project
  const scenes = ctx?.scenes || []
  const shots = ctx?.shots || []
  const levels = ctx?.levels || []
  const experiences = ctx?.experiences || []

  // Assignee/reviewer options come from the unified roster (Session 6) —
  // auth users in cloud mode, team members locally. Selections write the
  // canonical task.assignee_id / task.reviewer_id columns.
  const { members: rosterMembers, mode: rosterMode } = useRosterMembers()

  // In local_server mode the selects honor the documented TeamView
  // contract — only PROJECT-ASSIGNED members are offered, not the whole
  // workspace. Cloud mode stays on the full roster.
  const assignableMembers = useMemo(() => {
    if (rosterMode !== 'local_server') return rosterMembers
    const assignedIds = new Set((ctx?.teamAssignments || []).map(a => a.member_id))
    return rosterMembers.filter(m => assignedIds.has(m.id))
  }, [rosterMode, rosterMembers, ctx?.teamAssignments])

  // Entity writes (Session 6) — DB-side RLS is the real gate; this greys what
  // it would refuse, and says why.
  //
  // 🚨 Session 29 fixed a real omission here: the context built here passed
  // no `ready`, so "still loading" rendered as "denied". Build 6 (0150/0151)
  // found the next one: it passed no `noRoles` either, so on the Local Server
  // (no roles, no roster: "no team" since 0151) every write was greyed. The
  // context is useProjectAccess()'s now — `ready`, the roster's readiness (an
  // unloaded roster is "loading", never "no team") and `noRoles`, assembled
  // in one place. The Dashboard's window is about a task of ANY project, not
  // the one open in R.A.B.B.I.T., so the Dashboard hands that project's
  // answer in the same shape (`ctx.projectAccess`: gateCtx, canWrite,
  // writeReason).
  //   canWrite     project.entity.write: Delete, the Items table, the tags,
  //                and handing the task to someone else (the assignee)
  //   canEditTask  canWorkOnTask: every other field and the web links. A
  //                reviewer's OWN task (its assignee is them) is theirs to
  //                change; the database keeps it theirs and out of the Trash.
  const projectAccess = useProjectAccess()
  const { gateCtx, canWrite, writeReason } = ctx?.projectAccess || projectAccess
  const { userId: permsUserId } = usePermissions()
  const userId = rabbit?.authUserId || permsUserId || null
  // (canWrite first: the entity gate always works on a task.)
  const canEditTask = canWrite || canWorkOnTask(gateCtx, task, userId)
  const editReason = canEditTask ? null : taskWorkDeniedReason(gateCtx, task, userId)
  // A greyed control's words: a field's (the task's own rule), and an
  // entity-gated one's — the task's rule when that already refuses, else the
  // entity sentence (a reviewer on their own task). The fields are greyed by
  // GatedAction (inert, the reason on hover), not `disabled`: the sheet's
  // toned and empty `.rb-task-prop` rules would outrank the kit's :disabled
  // ink (rabbitTasksCss.test.js, "no rule loses a fight it cannot see").
  const fieldTitle = canEditTask ? undefined : (editReason || undefined)
  const entityReason = canEditTask ? writeReason : editReason
  // The task's web links (task_links), where the window's context holds
  // them: a project's window. The Dashboard's (across projects) holds none.
  const allWebLinks = ctx?.taskLinks
  const linksHere = Array.isArray(allWebLinks)
  const webLinks = useMemo(
    () => (Array.isArray(allWebLinks) ? allWebLinks.filter(l => l && l.task_id === taskId) : []),
    [allWebLinks, taskId],
  )

  const rc = useRateCard()
  const roleEntries = useMemo(() => {
    const seen = new Set()
    return (rc.entries || []).filter(e => {
      if (!e.role_slug || seen.has(e.role_slug)) return false
      seen.add(e.role_slug)
      return true
    })
  }, [rc.entries])

  const currentRoleEntry = useMemo(() => {
    if (!task?.assigned_role_slug) return null
    return (rc.entries || []).find(e => e.role_slug === task.assigned_role_slug) || null
  }, [rc.entries, task?.assigned_role_slug])

  const dayRate = currentRoleEntry?.day_rate ?? null
  const bidTotal = (dayRate != null && task?.bid_days != null)
    ? dayRate * task.bid_days
    : null

  // Editing states
  const [editingDesc, setEditingDesc] = useState(false)
  const [descDraft, setDescDraft] = useState(task?.description || '')
  useEffect(() => { setDescDraft(task?.description || '') }, [task?.description])

  const [editingNotes, setEditingNotes] = useState(false)
  const [notesDraft, setNotesDraft] = useState(task?.notes || '')
  useEffect(() => { setNotesDraft(task?.notes || '') }, [task?.notes])

  const [fileNameOverride, setFileNameOverride] = useState(task?.title || '')
  const [editingFileName, setEditingFileName] = useState(false)
  const [fileNameDraft, setFileNameDraft] = useState(task?.title || '')
  useEffect(() => {
    if (!editingFileName) setFileNameOverride(task?.title || '')
  }, [task?.title])

  // VW1m (2026-10-16): the task's LIVE items (her Q-N4: a trashed one is
  // hidden), read as the Items table reads them, and the table's Sort (her
  // Q-N1, remembered on that computer), which the Files sections follow.
  const itemView = useTaskItemsView(task, ctx)
  const [itemSort, setItemSort] = useTaskItemSort()
  const fileItems = useMemo(
    () => sortItemsForDisplay(itemView.live, itemSort, itemView.lookup),
    [itemView.live, itemSort, itemView.lookup],
  )

  // The Files sections' folds, by item ("kind:id"): only the ones a person
  // has folded or opened; any other is open when it is the first (her Q-N2).
  const [filesOpen, setFilesOpen] = useState({})
  // VW1m review round 2 (R2-8): "the first" is the one that was first when
  // the window opened (or the person last chose a Sort), remembered once. Read
  // afresh at each render, an item added that sorted first closed the open
  // section and opened the new one. Set during render: React renders again
  // at once, before anything is shown.
  const firstFileKey = fileItems.length ? `${fileItems[0].entity_type}:${fileItems[0].entity_id}` : null
  const [defaultOpen, setDefaultOpen] = useState({ taskId: null, sort: null, key: null })
  if (defaultOpen.taskId !== (task?.id ?? null) || defaultOpen.sort !== itemSort || (defaultOpen.key == null && firstFileKey != null)) {
    setDefaultOpen({ taskId: task?.id ?? null, sort: itemSort, key: firstFileKey })
  }
  const defaultOpenKey = defaultOpen.taskId === (task?.id ?? null) && defaultOpen.sort === itemSort ? (defaultOpen.key ?? firstFileKey) : firstFileKey

  // Post-overhaul S3c, step 1: the Scene and Shot pickers offer the ACTIVE
  // list's rows (D10), and every row of the project once "All lists" is on.
  const [showAllLists, setShowAllLists] = useState(false)

  // The files column holds FileManager (lane B4's), read-only here. The one
  // layer it opens, its VideoPreview, is the kit Dialog on the modal stack
  // since B4c, so an Escape there is the player's alone and this popup needs
  // no guard (B2 §4: `filesLayerOpen` is gone). Its notes editor marks its
  // own Escape (K4's mark, B4).

  if (!task) return null

  // Post-overhaul S3c, step 1: `scenes` / `shots` are the ACTIVE list's
  // (D10), so a task linked to a scene or shot only ANOTHER list holds lost
  // its files column and read "—" in its pickers. The link is found among
  // every row (the provider's lookups); the pickers keep the row chosen
  // whatever the switch says; and the list that holds it is printed under
  // the Shot field (LinkHome) — Audrey: tasks "need to clearly indicate"
  // which shot version they are assigned to. (VW1m: the files column reads
  // the items, as the lookup above reads them; these two serve the Placement
  // pickers where the backend keeps no items.)
  const linkedScene = task.scene_id ? (ctx?.sceneById?.(task.scene_id) || scenes.find(s => s.id === task.scene_id) || null) : null
  const linkedShot = task.shot_id ? (ctx?.shotById?.(task.shot_id) || shots.find(s => s.id === task.shot_id) || null) : null
  const allScenes = ctx?.allScenes || scenes
  const allShots = ctx?.allShots || shots
  const ofScene = (rows) => (task.scene_id ? rows.filter(s => s.scene_id === task.scene_id) : rows)
  const sceneOptions = pickerRows({ active: scenes, all: allScenes, showAll: showAllLists, keep: task.scene_id })
  // Shots filtered by selected scene (for cascading dropdown)
  const shotsForScene = pickerRows({ active: ofScene(shots), all: ofScene(allShots), showAll: showAllLists, keep: task.shot_id })
  const canShowAllLists = otherListRows({ active: scenes, all: allScenes }) || otherListRows({ active: shots, all: allShots })
  // The words beside a link need the project's lists; the Dashboard hands
  // this popup a context without them, where they would say "In no shot
  // list" of a shot that is in one.
  const linkHere = Array.isArray(ctx?.shotLists) ? (linkedShot || linkedScene) : null
  // Audrey's rule of 2026-10-02: a link the ACTIVE list does not hold keeps
  // its row in the pickers, and the words beside it say so — the Timeline and
  // the Budget show this task as not assigned until it is back in that list.
  const linkOutside = !!linkHere && !(linkHere === linkedShot ? shots : scenes).some(r => r.id === linkHere.id)

  // Build 6: refused here as well as greyed below. Every field of the window
  // commits through this funnel, and it had no gate at all: a reviewer could
  // change another person's task and read the database's refusal in its own
  // words. Handing the task to someone else is the entity gate's, and so are
  // the Placement pickers' fields (0151): the database turns a task's
  // asset_id, scene_id and shot_id into its items (fn_tasks_sync_items, 0096),
  // and only can_write_project writes those, so a reviewer's own task is
  // refused them as its assignee is.
  function handleUpdate(patch) {
    if (!canEditTask) return undefined
    if (!canWrite && ENTITY_ONLY_FIELDS.some(k => Object.prototype.hasOwnProperty.call(patch, k))) return undefined
    return guard.update({ ids: task.id, patch, write: () => ctx?.updateTask?.(task.id, patch) })
  }
  // MO3: a text's links are read again once its save has landed, since the server makes them with the write; the
  // timer above is only the fallback, and on a slow connection it reads before the write is in.
  function saveText(patch) {
    Promise.resolve(handleUpdate(patch)).catch(() => { /* ctx.error has it */ }).finally(() => reloadLinks())
  }

  // Check which databases are enabled
  const scenesOn = project?.scenes_enabled
  const levelsOn = project?.levels_enabled
  const experiencesOn = project?.experiences_enabled
  // FX2 (0096): where the backend keeps a task's items, the Items table on
  // the left holds every link and the five pickers under Placement go (one
  // add control, Hick). Without items — a cloud before 0096, Drive, the
  // Dashboard's cross-project window (no project bundle) — the window is as
  // it was.
  const itemsHere = ctx?.taskItemsAvailable === true && Array.isArray(ctx?.taskItems)
  // VW1m (2026-10-16): the column, and its no-files hint below, read the
  // task's LIVE items (a trashed one is hidden, her Q-N4).
  const hasLeftColumn = itemsHere || fileItems.length > 0 || scenesOn || levelsOn || experiencesOn
  // VW1m (2026-10-16): the Dashboard's window (across projects, no project
  // bundle, no items kept) has rows that carry their items, named
  // (listMyTasks: `items: [{ kind, id, name }]`). Her Q-N6, interim: "the
  // window lists all of the task's items" — read out by kind, A to Z
  // (itemNamesOf, the Dashboard's own column's words), EVERY asset in the
  // Asset field ("A, B"), never one of them. A row from before them reads
  // its one embedded asset, as it did.
  const rowItems = Array.isArray(task.items) ? task.items.filter(i => i && isItemKind(i.kind)) : null
  const countOf = (kind) => (rowItems ? rowItems.filter(i => i.kind === kind).length : 0)
  const assetReadout = rowItems ? (itemNamesOf(task, 'asset') || '—')
    : task.asset_id && !assets.some(a => a.id === task.asset_id) ? (task.asset?.name || 'Linked asset')
    : null
  const readoutKinds = rowItems ? ITEM_KINDS.filter(kind => kind !== 'asset' && countOf(kind) > 0) : []
  // The readouts' hover: the whole list where it may be cut short, then how
  // to change it.
  const readoutTitle = (names, n) => (n > 1 ? `${names}. ${RELINK_WORDS}` : RELINK_WORDS)

  return (
    <>
      {guard.modal}
      {removal.dialog}
      <Dialog
        // The header is the dialog's H2, read-only; the Title FIELD below is
        // where the title is edited, at the field's own 14px / 400. The two
        // stop being the same typographic object (review R17, as the critic
        // reframed it: both stay).
        title={task.title || 'Untitled task'}
        // The status banner across the popup under the title (FX3: the
        // coloured bar Audrey missed, with its word; one component for every
        // item popup). It reads the live task, so a change or an undo recolours it.
        band={<StatusBanner status={task.status || 'waiting_to_start'} />}
        // Wider when the files column is shown.
        width={hasLeftColumn ? 'workbench' : 'reading'}
        // The backdrop closed it before, and still does. Escape now closes it
        // too (Q17), after an open editor's own Escape has reverted (W2).
        dismissOnBackdrop
        onClose={onClose}
        className="rb-task-detail"
        footer={(
          <>
            {/* Session 29 — was `canWrite ? <button/> : <span/>`, i.e. the
                control vanished with no explanation. Audrey: "keep button
                gray and explain why." */}
            <GatedAction allowed={canWrite} reason={writeReason}>
              {/* Soft delete — no confirm in RABBIT; the shell-level undo toast
                  covers it. A ctx.deleteTask returning false means the caller
                  vetoed the delete (Dashboard's confirm) — keep the popup open. */}
              <Button variant="danger" Icon={Trash2}
                onClick={() => removal.ask({ tasks: [task.id] }, () => { if (ctx?.deleteTask?.(task.id) !== false) onClose() })}>
                Delete task
              </Button>
            </GatedAction>
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </>
        )}
      >
        <div className="rb-task-detail-body">

          {/* ── LEFT COLUMN — the items, then the files ── */}
          {hasLeftColumn && (
            <div className="rb-task-detail-side">
            <div className="rb-task-detail-files">
              {itemsHere && (
                <TaskItemsTable task={task} ctx={ctx} sort={itemSort} onSort={setItemSort}
                  canWrite={canWrite} writeReason={writeReason} />
              )}

              {/* VW1m (2026-10-16): the name a file added here takes, ONCE
                  over every section (it was repeated inside each, one value
                  shown three times): it names the upload whichever item's
                  section it is added in. */}
              {fileItems.length > 0 && (
                <FileNameEditor
                  fileNameOverride={fileNameOverride}
                  editingFileName={editingFileName}
                  fileNameDraft={fileNameDraft}
                  setEditingFileName={setEditingFileName}
                  setFileNameDraft={setFileNameDraft}
                  setFileNameOverride={setFileNameOverride}
                />
              )}

              {/* VW1m (2026-10-16), her Q-N2: a Files section per live
                  item, "<Kind>: <name>", in the Items table's Sort, the
                  first open. Her Q-N3: each section is its own item's
                  FileManager — an asset's by assetId, a scene's by sceneId,
                  a shot's by shotId, a level's by levelId, an experience's
                  by experienceId — so it lists that item's files and files
                  an upload in that item's folder (the cloud's
                  uploadContainerFor and the desktop's managed-files route
                  file by each). The Shot and Scene sections passed their id
                  as an asset's before: they listed none of their files, and
                  a desktop upload landed in ASSETS/Untitled-Asset/. The
                  names are the rows' own (a folder's fallback), as their
                  own windows pass them. */}
              {fileItems.map((item) => {
                const kind = item.entity_type
                const id = item.entity_id
                const key = `${kind}:${id}`
                const open = filesOpen[key] ?? key === defaultOpenKey
                const row = itemView.rows[kind]?.get(id) || null
                return (
                  <CollapsibleSection
                    key={key}
                    icon={ITEM_GLYPH[kind]}
                    label={`${KIND_LABEL[kind]}: ${itemView.lookup.nameOf(kind, id) || 'Untitled'}`}
                    collapsed={!open}
                    onToggle={() => setFilesOpen(prev => ({ ...prev, [key]: !open }))}
                  >
                    <FileManager
                      files={ctx?.managedFiles || []}
                      assetId={kind === 'asset' ? id : undefined}
                      assetName={kind === 'asset' ? row?.name : undefined}
                      sceneId={kind === 'scene' ? id : undefined}
                      sceneName={kind === 'scene' ? (row?.name || 'Untitled-Scene') : undefined}
                      shotId={kind === 'shot' ? id : undefined}
                      shotName={kind === 'shot' ? (row?.name || 'Untitled-Shot') : undefined}
                      levelId={kind === 'level' ? id : undefined}
                      levelName={kind === 'level' ? (row?.name || 'Untitled-Level') : undefined}
                      experienceId={kind === 'experience' ? id : undefined}
                      experienceName={kind === 'experience' ? (row?.name || 'Untitled-Experience') : undefined}
                      projectId={ctx?.activeProjectId}
                      project={project}
                      mode="readonly"
                      taskTitle={fileNameOverride || null}
                      taskId={task.id}
                      canWrite={canWrite}
                      writeReason={writeReason}
                      onFileAdded={() => ctx?.refreshManagedFiles?.()}
                    />
                  </CollapsibleSection>
                )
              })}

              {/* No relations hint */}
              {fileItems.length === 0 && (
                <EmptyState
                  compact
                  Icon={FolderOpen}
                  title={itemsHere
                    ? "Add an asset, scene or shot to see its files here"
                    : "Link an asset, scene, or shot to see files here"}
                />
              )}
            </div>
            </div>
          )}

          {/* ── RIGHT COLUMN — task properties ── */}
          <div className="rb-task-detail-props">

            {/* Title (editable) */}
            <TextField label="Title">
              <PopupInlineText
                value={task.title || ''}
                placeholder="Untitled task"
                onCommit={v => handleUpdate({ title: v })}
                readOnly={!canEditTask}
                reason={fieldTitle}
              />
            </TextField>

            {/* Properties: every field in its order, chunked into four groups
                under a hairline and a Label-step heading (review R18).
                Build 6: each control is greyed by GatedAction, the reason on
                hover, where canWorkOnTask refuses; the Assignee and the
                Placement pickers (the task's items before 0096) follow the
                entity gate. */}
            <PropertyGroup title="Workflow">
              <Field label="Status">
                <GatedAction allowed={canEditTask} reason={editReason} display="block">
                  <span className="rb-task-status-select">
                    <StatusDot status={task.status || 'waiting_to_start'} aria-hidden="true" role={undefined} aria-label={undefined} title="" />
                    <select value={task.status || 'waiting_to_start'} onChange={e => handleUpdate({ status: e.target.value })}
                      className="ui-input rb-task-status-input">
                      {TASK_STATUSES.map(s => <option key={s} value={s}>{statusMeta(s).label}</option>)}
                    </select>
                  </span>
                </GatedAction>
              </Field>
              <Field label="Priority">
                <GatedAction allowed={canEditTask} reason={editReason} display="block">
                  <select value={task.priority || 'medium'} onChange={e => handleUpdate({ priority: e.target.value })}
                    className="ui-input rb-task-prop"
                    data-tone={priorityTone(task.priority || 'medium')}>
                    {PRIORITIES.map(p => <option key={p} value={p}>{PRIORITY_LABELS[p]}</option>)}
                  </select>
                </GatedAction>
              </Field>
            </PropertyGroup>

            <PropertyGroup title="Placement">
              {!itemsHere && (<>
              <Field label={countOf('asset') > 1 ? KIND_LABEL_PLURAL.asset : KIND_LABEL.asset}>
                {assetReadout != null ? (
                  // The task's asset is not in ctx.assets (the Dashboard's
                  // cross-project reuse keeps the list empty so the
                  // FileManager column can't mount): its name read-only. A
                  // select here would render blank and its only option
                  // would write asset_id = NULL into a NOT NULL column
                  // (Session 8 review finding). VW1m (2026-10-16): every
                  // asset's name from the row's items ("A, B"), never one.
                  <div className="rb-task-readout" title={readoutTitle(assetReadout, countOf('asset'))}>
                    {assetReadout}
                  </div>
                ) : (
                  <GatedAction allowed={canWrite} reason={entityReason} display="block">
                    <select value={task.asset_id || ''} onChange={e => handleUpdate({ asset_id: e.target.value || null })}
                      className="ui-input rb-task-prop"
                      data-empty={task.asset_id ? 'false' : 'true'}>
                      <option value="">—</option>
                      {assets.map(a => <option key={a.id} value={a.id}>{a.name || 'Untitled'}</option>)}
                    </select>
                  </GatedAction>
                )}
              </Field>
              </>)}
              <Field label="Phase">
                <GatedAction allowed={canEditTask} reason={editReason} display="block">
                  <select value={task.phase_id || ''} onChange={e => handleUpdate({ phase_id: e.target.value || null })}
                    className="ui-input rb-task-prop"
                    data-empty={task.phase_id ? 'false' : 'true'}>
                    <option value="">—</option>
                    {phases.map(p => <option key={p.id} value={p.id}>{p.name || 'Untitled'}</option>)}
                  </select>
                </GatedAction>
              </Field>
              {/* VW1m (2026-10-16): the Dashboard's window reads out the
                  task's other items by kind (her Q-N6, interim), where a
                  project's window has its pickers. */}
              {!itemsHere && readoutKinds.map(kind => (
                <Field key={kind} label={countOf(kind) > 1 ? KIND_LABEL_PLURAL[kind] : KIND_LABEL[kind]}>
                  <div className="rb-task-readout" title={readoutTitle(itemNamesOf(task, kind), countOf(kind))}>
                    {itemNamesOf(task, kind)}
                  </div>
                </Field>
              ))}
              {!itemsHere && !rowItems && (<>

              {/* ── Conditional relation fields ── */}
              {scenesOn && (
                <Field label="Scene">
                  <GatedAction allowed={canWrite} reason={entityReason} display="block">
                    <select value={task.scene_id || ''} onChange={e => {
                      const v = e.target.value || null
                      // Clear shot if scene changed
                      handleUpdate({ scene_id: v, shot_id: null })
                    }}
                      className="ui-input rb-task-prop"
                      data-empty={task.scene_id ? 'false' : 'true'}>
                      <option value="">—</option>
                      {sceneOptions.map(s => <option key={s.id} value={s.id}>{s.name || 'Untitled'}</option>)}
                    </select>
                  </GatedAction>
                </Field>
              )}
              {scenesOn && (
                <Field label="Shot">
                  <GatedAction allowed={canWrite} reason={entityReason} display="block">
                    <select value={task.shot_id || ''} onChange={e => handleUpdate({ shot_id: e.target.value || null })}
                      className="ui-input rb-task-prop"
                      data-empty={task.shot_id ? 'false' : 'true'}>
                      <option value="">—</option>
                      {shotsForScene.map(s => <option key={s.id} value={s.id}>{s.name || 'Untitled'}</option>)}
                    </select>
                  </GatedAction>
                </Field>
              )}
              {/* Post-overhaul S3c, step 1: which shot list holds the link
                  (the shot's, else the scene's), and the pickers' switch —
                  one row, both about which list (Proximity). */}
              {scenesOn && (linkHere || canShowAllLists) && (
                <div className="rb-task-links">
                  {linkHere && <LinkHome ctx={ctx} id={linkHere.id} name={linkHere.name || 'Untitled'} outside={linkOutside} />}
                  {canShowAllLists && (
                    <Switch className="rb-task-links-all" checked={showAllLists} onChange={setShowAllLists} label="All lists" />
                  )}
                </div>
              )}
              {levelsOn && (
                <Field label="Level">
                  <GatedAction allowed={canWrite} reason={entityReason} display="block">
                    <select value={task.level_id || ''} onChange={e => handleUpdate({ level_id: e.target.value || null })}
                      className="ui-input rb-task-prop"
                      data-empty={task.level_id ? 'false' : 'true'}>
                      <option value="">—</option>
                      {levels.map(l => <option key={l.id} value={l.id}>{l.name || 'Untitled'}</option>)}
                    </select>
                  </GatedAction>
                </Field>
              )}
              {experiencesOn && (
                <Field label="Experience">
                  <GatedAction allowed={canWrite} reason={entityReason} display="block">
                    <select value={task.experience_id || ''} onChange={e => handleUpdate({ experience_id: e.target.value || null })}
                      className="ui-input rb-task-prop"
                      data-empty={task.experience_id ? 'false' : 'true'}>
                      <option value="">—</option>
                      {experiences.map(ex => <option key={ex.id} value={ex.id}>{ex.name || 'Untitled'}</option>)}
                    </select>
                  </GatedAction>
                </Field>
              )}
              </>)}
            </PropertyGroup>

            <PropertyGroup title="People">
              {/* Build 6: handing the task to someone else is the entity
                  gate's — greyed for a reviewer even on their own task. */}
              <Field label="Assignee">
                <GatedAction allowed={canWrite} reason={entityReason} display="block">
                  <select value={task.assignee_id || ''} onChange={e => handleUpdate({ assignee_id: e.target.value || null })}
                    className="ui-input rb-task-prop"
                    data-empty={task.assignee_id ? 'false' : 'true'}>
                    <option value="">—</option>
                    {assignableMembers.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </select>
                </GatedAction>
              </Field>
              <Field label="Reviewer">
                <GatedAction allowed={canEditTask} reason={editReason} display="block">
                  <select value={task.reviewer_id || ''} onChange={e => handleUpdate({ reviewer_id: e.target.value || null })}
                    className="ui-input rb-task-prop"
                    data-empty={task.reviewer_id ? 'false' : 'true'}>
                    <option value="">—</option>
                    {assignableMembers.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </select>
                </GatedAction>
              </Field>
              <Field
                label="Role"
                hint={task.assigned_role_slug && !currentRoleEntry
                  ? <span className="rb-task-hint-danger">Role "{fmt(task.assigned_role_slug)}" not found in rate card</span>
                  : null}
              >
                <GatedAction allowed={canEditTask} reason={editReason} display="block">
                  <select
                    value={task.assigned_role_slug || ''}
                    onChange={e => {
                      const slug = e.target.value || null
                      const entry = roleEntries.find(r => r.role_slug === slug)
                      handleUpdate({
                        assigned_role_slug: slug,
                        assigned_position: entry ? entry.role_label : null,
                      })
                    }}
                    className="ui-input rb-task-prop"
                    data-empty={task.assigned_role_slug ? 'false' : 'true'}>
                    <option value="">—</option>
                    {roleEntries.map(r => (
                      <option key={r.role_slug} value={r.role_slug}>
                        {r.role_label}{r.day_rate != null ? ` ($${Number(r.day_rate).toLocaleString()}/day)` : ''}
                      </option>
                    ))}
                  </select>
                </GatedAction>
              </Field>
            </PropertyGroup>

            <PropertyGroup title="Schedule and cost">
              <Field label="Bid days">
                <GatedAction allowed={canEditTask} reason={editReason} display="block">
                  <input type="number" value={task.bid_days ?? ''} min={0} step={0.5}
                    onChange={e => { const n = parseFloat(e.target.value); handleUpdate({ bid_days: isNaN(n) ? null : n }) }}
                    className="ui-input rb-task-prop rb-task-prop-number"
                    data-empty={task.bid_days != null ? 'false' : 'true'}
                    placeholder="—" />
                </GatedAction>
              </Field>
              <Field
                label="Bid total"
                hint={dayRate != null
                  ? <span className="rb-task-hint-figure">{fmt(task.assigned_role_slug || '')} @ ${Number(dayRate).toLocaleString()}/day</span>
                  : null}
              >
                <div className="rb-task-readout rb-task-readout-figure" data-empty={bidTotal != null ? 'false' : 'true'}>
                  <DollarSign className="rb-task-readout-icon" aria-hidden="true" />
                  {bidTotal != null
                    ? `${bidTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                    : dayRate != null ? `${Number(dayRate).toLocaleString()}/day × —`
                    : '—'}
                </div>
              </Field>
              <Field label="Start date">
                <GatedAction allowed={canEditTask} reason={editReason} display="block">
                  <input type="date" value={task.start_date || ''} onChange={e => handleUpdate({ start_date: e.target.value || null })}
                    className="ui-input rb-task-prop rb-task-prop-date"
                    data-empty={task.start_date ? 'false' : 'true'} />
                </GatedAction>
              </Field>
              <Field label="End date">
                <GatedAction allowed={canEditTask} reason={editReason} display="block">
                  <input type="date" value={task.end_date || ''} onChange={e => handleUpdate({ end_date: e.target.value || null })}
                    className="ui-input rb-task-prop rb-task-prop-date"
                    data-empty={task.end_date ? 'false' : 'true'} />
                </GatedAction>
              </Field>
            </PropertyGroup>

            {/* Description */}
            <ItemTags ref={tagsRef} getAdapter={getAdapter} kind="task" id={task.id} canChange={canWrite} />
            {/* Build 6: where canWorkOnTask refuses, the words alone (no
                editor to open), the reason as their title. */}
            <TextField label="Description">
              {!canEditTask ? (
                <div className="rb-task-textblock" data-size="lg" data-empty={task.description ? 'false' : 'true'} title={fieldTitle}>
                  {task.description
                    ? <MentionText text={task.description} links={linkKeys} interactive={false} />
                    : 'No description'}
                </div>
              ) : editingDesc ? (
                <MentionTextArea
                  autoFocus
                  value={descDraft}
                  aria-label="Description"
                  getAdapter={getAdapter}
                  target={{ kind: 'task', id: task.id }}
                  onTagged={() => tagsRef.current?.reload()}
                  onChange={setDescDraft}
                  onBlur={() => {
                    setEditingDesc(false)
                    if (descDraft !== (task.description || '')) saveText({ description: descDraft })
                  }}
                  // W2: Escape reverts the edit first and closes on the second
                  // press, so it must not reach the Dialog on the first one.
                  onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setDescDraft(task.description || ''); setEditingDesc(false) } }}
                  rows={4}
                  className="ui-input rb-task-textarea"
                />
              ) : (
                <button type="button" onClick={() => { setDescDraft(task.description || ''); setEditingDesc(true) }}
                  className="rb-task-textblock"
                  data-size="lg"
                  data-empty={task.description ? 'false' : 'true'}>
                  {task.description
                    ? <MentionText text={task.description} links={linkKeys} interactive={false} />
                    : 'Click to add a description…'}
                </button>
              )}
            </TextField>

            {/* Notes */}
            <TextField label="Notes">
              {!canEditTask ? (
                <div className="rb-task-textblock" data-size="md" data-empty={task.notes ? 'false' : 'true'} title={fieldTitle}>
                  {task.notes
                    ? <MentionText text={task.notes} links={linkKeys} interactive={false} />
                    : 'No notes'}
                </div>
              ) : editingNotes ? (
                <MentionTextArea
                  autoFocus
                  value={notesDraft}
                  aria-label="Notes"
                  getAdapter={getAdapter}
                  target={{ kind: 'task', id: task.id }}
                  onTagged={() => tagsRef.current?.reload()}
                  onChange={setNotesDraft}
                  onBlur={() => {
                    setEditingNotes(false)
                    if (notesDraft !== (task.notes || '')) saveText({ notes: notesDraft })
                  }}
                  onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setNotesDraft(task.notes || ''); setEditingNotes(false) } }}
                  rows={3}
                  className="ui-input rb-task-textarea"
                />
              ) : (
                <button type="button" onClick={() => { setNotesDraft(task.notes || ''); setEditingNotes(true) }}
                  className="rb-task-textblock"
                  data-size="md"
                  data-empty={task.notes ? 'false' : 'true'}>
                  {task.notes
                    ? <MentionText text={task.notes} links={linkKeys} interactive={false} />
                    : 'Click to add notes…'}
                </button>
              )}
            </TextField>
            {/* Build 6: the task's web links (task_links: a label and an
                address each), which nothing showed. Named so they are not
                taken for the "Links" under them, M.O.T.H.'s links between
                things. Adding and removing one is working on the task:
                canWorkOnTask, so a reviewer's own task takes them too. */}
            {linksHere && (
              <PropertyGroup title="Web links" grid={false}>
                <TaskLinksList
                  links={webLinks}
                  canChange={canEditTask}
                  reason={editReason}
                  onAdd={(link) => ctx.addTaskLink({ task_id: task.id, ...link })}
                  onRemove={(id) => ctx.removeTaskLink(id)}
                />
              </PropertyGroup>
            )}
            <MentionedIn links={itemLinks.out} title="Links" />
            <MentionedIn links={itemLinks.in} />
          </div>
        </div>
      </Dialog>
    </>
  )
}


// ─── A group of properties: a hairline, a Label-step heading, a grid ───
// `grid` false: the group's parts stacked at full width (the web links'
// list and form), not in the two-column grid of fields.
function PropertyGroup({ title, grid = true, children }) {
  return (
    <section className="rb-task-prop-group" aria-label={title}>
      <h3 className="rb-task-prop-group-title">{title}</h3>
      {grid ? <div className="rb-task-prop-grid">{children}</div> : children}
    </section>
  )
}

// ─── A field whose control is a BUTTON (an inline editor at rest) ───
// The kit's Field is a <label>, and a <label> around a button forwards a
// click on its caption to the button: clicking "Title" would start an edit
// that clicking it never did (C1). Same anatomy and metrics, a <div>. Kit
// request K3 in the B2 hand-off.
function TextField({ label, className = '', children }) {
  return (
    <div className={`rb-task-textfield ${className}`.trim()}>
      <span className="rb-task-textfield-label text-label uppercase">{label}</span>
      {children}
    </div>
  )
}


// ─── Collapsible section for left column ───
function CollapsibleSection({ icon: Icon, label, collapsed, onToggle, children }) {
  return (
    <div className="rb-task-section">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!collapsed}
        className="rb-task-section-head"
      >
        {collapsed
          ? <ChevronRight className="rb-task-section-chevron" aria-hidden="true" />
          : <ChevronDown className="rb-task-section-chevron" aria-hidden="true" />}
        {Icon && <Icon className="rb-task-section-icon" aria-hidden="true" />}
        <span className="rb-task-section-label">
          {label}
        </span>
      </button>
      {!collapsed && (
        <div className="rb-task-section-body">
          {children}
        </div>
      )}
    </div>
  )
}


// ─── File name editor (reused per section) ───
function FileNameEditor({ fileNameOverride, editingFileName, fileNameDraft, setEditingFileName, setFileNameDraft, setFileNameOverride }) {
  return (
    <TextField label="Upload file name">
      {editingFileName ? (
        <input autoFocus
          value={fileNameDraft}
          aria-label="Upload file name"
          onChange={e => setFileNameDraft(e.target.value)}
          onBlur={() => { setEditingFileName(false); setFileNameOverride(fileNameDraft) }}
          onKeyDown={e => {
            if (e.key === 'Enter') { setEditingFileName(false); setFileNameOverride(fileNameDraft) }
            if (e.key === 'Escape') { e.stopPropagation(); setEditingFileName(false); setFileNameDraft(fileNameOverride) }
          }}
          className="ui-input"
          data-size="sm"
        />
      ) : (
        <button type="button"
          onClick={() => { setFileNameDraft(fileNameOverride); setEditingFileName(true) }}
          className="rb-task-textblock"
          data-size="sm"
          data-empty={fileNameOverride ? 'false' : 'true'}>
          {fileNameOverride || 'Uses original file name'}
        </button>
      )}
    </TextField>
  )
}


// ── Inline text editor: the title, the kit's useInlineText (F10: the trimmed
// draft on Enter and blur, Escape reverts and stays inside the popup, focus
// back to the words, P1-06) on this lane's elements. Build 6: `readOnly` (the
// task is not the reader's to change) draws the words as a read-only value,
// the reason as its title. ──
function PopupInlineText({ value, placeholder, onCommit, readOnly = false, reason }) {
  return useInlineText({
    value, placeholder, label: 'Title', onCommit, readOnly,
    words: <button type="button" className="rb-task-textblock" data-size="line" data-empty={value ? 'false' : 'true'} />,
    still: <span className="rb-task-readout" title={reason} />,
    field: <input className="ui-input rb-task-title-input" />,
  })
}
