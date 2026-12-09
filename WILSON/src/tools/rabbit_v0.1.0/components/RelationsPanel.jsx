// ============================================================
// RABBIT — RelationsPanel (shared)
// ============================================================
//
// Reusable left-column panel that shows related assets & tasks
// for scene/shot/level/experience detail popups. Matches the
// two-column layout of TaskDetailPopup.
//
// Also exports:
//   • RelationPickerPopup — multi-select picker for assets
//   • RelationBadge — clickable badge for asset table rows
//   • NewTaskSidePopup — task creation form (appears to left)
//   • AssetRelationsSidebar — left sidebar for asset popup
//   • TaskItemsTable — the task window's Items, on its left (FX2, 0096)
//   • useTaskItemsView, useTaskItemSort, ITEM_GLYPH — what the task window's
//     Items table and its Files sections share (VW1m, 2026-10-16)
//
// UI overhaul B4b, surface 4 (2026-09-25): on the shared kit (src/ui) and
// lane B4's sheet, rabbitFiles.css (`rb-rel-`). Both sidebars are the kit
// Panel at `lg`, one width (R4-23); a group's head is a row of SIBLINGS —
// its collapse toggle, then its link buttons, the kit's small IconButtons —
// where the buttons used to sit inside the toggle (R4-24); every status is
// the kit's StatusDot and the kit's words, from the one STATUS map. The two
// pickers share one head, search field and row spec (R4-43):
// RelationPickerPopup is the kit Dialog, portalled into <body>, and
// AssetPickerOverlay stays the in-panel overlay it was (C1). NewTaskSidePopup
// is on the kit's surface tokens, its fields the kit Field over native
// `ui-input`s, and its "Create task …?" question the kit Dialog (W9).
// RelationBadge is drawn at last, in the asset popup's four relation fields
// (R4-27). Every state is a `data-*` attribute or a real :hover resolved in
// the sheet.

import { useState, useMemo, useRef, useEffect, useCallback, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import {
  Boxes, ListChecks, Plus, X, Search,
  ChevronDown, ChevronRight, Square, CheckSquare,
  Film, Clapperboard, Gamepad2, Sparkles,
  ListTree, ArrowUpDown, Check,
} from 'lucide-react'
import {
  Panel, Dialog, Button, IconButton, Field, EmptyState, HoverActions,
  StatusDot, statusMeta, Switch,
} from '../../../ui'
// Post-overhaul S3c, step 1: a seat that may not write sees the relations'
// verbs greyed with the reason (S3b-01); a linked scene or shot names the
// shot list that holds it; the pickers offer the active list by default.
import GatedAction from '../../../permissions/GatedAction'
import { ASSET_LINKS_ABSENT_REASON, linksKept } from '../views/tableViews/assetsTableView'
import LinkHome, { useHomeIndex } from '../views/scenes/LinkHome'
import { pickerRows, otherListRows } from '../views/scenes/linkHomes'
// VW1m (2026-10-16): the Items table's Sort is the shot lists' named button
// that opens the kit Menu under it (the established one; no new kit piece).
import { MenuButton } from '../../../ui'
// FX2 (0096): a task's items — the window's Items table, and "the tasks
// about" a scene, shot, level or experience read from them. VW1m: read
// through the model's one lookup (live items, display order, names), sorted
// by the window's Sort.
import {
  ITEM_KINDS, KIND_LABEL, KIND_LABEL_PLURAL, ITEM_SORTS, ITEM_SORT_LABEL,
  itemsOfTask, tasksAbout, buildItemLookup, sortItemsForDisplay, typeRunsOf,
} from '../state/taskItemsModel'
import { assetTypeLabel } from '../state/assetTypes'
import { useRabbit } from '../state/RabbitProvider'
import MentionTextArea from './mentions/MentionTextArea'
import '../views/rabbitFiles.css'

// A priority's words, in sentence case ("low" -> "Low"). A status's words
// are the kit's (`statusMeta`), and its colour the kit's tone: the local
// status colour map this file kept is gone.
function fmt(s) { return (s || '').replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) }


// ═════════════════════════════════════════════════════════
// The parts both sidebars and both pickers are made of
// ═════════════════════════════════════════════════════════

// ── A relation group: its head row, then its rows ──
// The head is SIBLINGS: the collapse toggle (chevron, glyph, the group's
// name and its count) and then the group's own buttons, where they were.
// Those buttons used to be nested INSIDE the toggle — a <button> in a
// <button>, which React warned about on every asset popup (R4-24).
function RelSection({ Icon, title, collapsed, onToggle, actions, children }) {
  const Chevron = collapsed ? ChevronRight : ChevronDown
  return (
    <div className="rb-rel-section">
      <div className="rb-rel-head">
        <button type="button" onClick={onToggle} aria-expanded={!collapsed} className="rb-rel-toggle">
          <Chevron aria-hidden="true" className="rb-rel-chevron" />
          <Icon aria-hidden="true" className="rb-rel-glyph" />
          <span className="rb-rel-title">{title}</span>
        </button>
        {actions}
      </div>
      {!collapsed && <div className="rb-rel-body">{children}</div>}
    </div>
  )
}

// ── A row's status, in the two places the row showed it ──
// The kit's dot at the row's start (its tone, from the one STATUS map), and,
// where the row printed a word, the kit's words at its end: Caption, in the
// second ink, where they were 7 and 8px capitals in a status colour. A
// row's dot is hidden from assistive technology when its words say it, as
// StatusBadge hides its own. (The StatusBadge pill, 63 to 137px wide, left a
// shot's name 36 to 110px of the 300px column: measured, B4b.)
function QuietDot({ status }) {
  return <StatusDot status={status} aria-hidden="true" role={undefined} aria-label={undefined} title="" />
}
function StatusWord({ status }) {
  return <span className="rb-rel-status">{statusMeta(status).label}</span>
}

// ── A row's remove control ──
// The kit's small IconButton in the kit's reserved hover slot: it shows on
// the row's hover as it did, and now on keyboard focus too (Q17b) — it used
// to be invisible while it had focus.
// Post-overhaul S3c (S3b-01): greyed with the reason for a seat that may not
// change the asset (a reviewer), as every other write in the lane is.
function RemoveButton({ title, onClick, allowed = true, reason = null }) {
  return (
    <HoverActions>
      <GatedAction allowed={allowed} reason={reason}>
        <IconButton size="sm" Icon={X} danger title={title} onClick={onClick} />
      </GatedAction>
    </HoverActions>
  )
}

// ── The pickers' search field: one field for both (R4-43) ──
// A native field in the kit's small well, as the Assets toolbar's search.
function PickerSearch({ value, onChange, placeholder, label }) {
  return (
    <div className="rb-rel-pick-search">
      <div className="rb-rel-pick-field">
        <Search aria-hidden="true" className="rb-rel-pick-search-icon" />
        <input
          type="text"
          value={value}
          onChange={e => onChange(e.target.value)}
          placeholder={placeholder}
          aria-label={label}
          autoFocus
          className="ui-input rb-rel-pick-search-input"
          data-size="sm"
        />
      </div>
    </div>
  )
}


// ═════════════════════════════════════════════════════════
// RelationsPanel — LEFT COLUMN for detail popups
// ═════════════════════════════════════════════════════════
//
// Props:
//   entityType     — 'scene' | 'shot' | 'level' | 'experience'
//   entityId       — the ID of the entity
//   assets         — all assets array
//   tasks          — all tasks array
//   ctx            — RabbitProvider context
//   onOpenAsset    — (assetId) => void — click an asset row
//   onOpenTask     — (taskId) => void — click a task row
//   onCreateTask   — () => void — click "+" to create a new task
//   canWrite       — post-overhaul S3c (S3b-01): whether this seat may change
//                    an asset's relations (since 0151, project.items.write:
//                    a reviewer may; a seat without it, or a company user on
//                    a project with no team, sees "Add asset relation" and each remove greyed with
//                    `writeReason`, and the two funnels refuse. Open by
//                    default for the callers that do not gate (the Level and
//                    Experience popups).

export default function RelationsPanel({
  entityType,
  entityId,
  assets,
  tasks,
  ctx,
  onOpenAsset,
  onOpenTask,
  onCreateTask,
  canWrite = true,
  writeReason = null,
}) {
  const [collapsedAssets, setCollapsedAssets] = useState(false)
  const [collapsedTasks, setCollapsedTasks] = useState(false)
  const [showAssetPicker, setShowAssetPicker] = useState(false)

  // Field name on asset for this entity type
  const assetField = `${entityType}_ids` // e.g. "scene_ids"
  // VW1e code review round 2 (R2-2): a level's or experience's assets are
  // its links on the ASSETS, which a cloud without 0099 does not keep: the
  // add and the removes are greyed there, saying why (as the drag is, R1-9).
  const kept = linksKept(ctx, entityType)
  const canLink = canWrite && kept
  const linkReason = canWrite ? ASSET_LINKS_ABSENT_REASON : writeReason
  // Field name on task for this entity type
  const taskField = `${entityType}_id`   // e.g. "scene_id"

  // Related assets: assets where entityId is in asset[scene_ids/shot_ids/etc.]
  const relatedAssets = useMemo(() =>
    assets.filter(a => (a[assetField] || []).includes(entityId)),
    [assets, assetField, entityId]
  )

  // Related tasks: every task ABOUT this scene, shot, level or experience —
  // any of its items (FX2, 0096: a task about two scenes is listed in both).
  // Without items (a cloud before 0096), the task's own single link, as it
  // was; a level's and an experience's never matched a task on the cloud.
  const relatedTasks = useMemo(() =>
    ctx?.taskItemsAvailable === true
      ? tasksAbout(tasks, ctx?.taskItems, entityType, entityId, true)
      : tasks.filter(t => t[taskField] === entityId),
    [tasks, taskField, entityId, entityType, ctx?.taskItems, ctx?.taskItemsAvailable]
  )

  // VW1m (2026-10-16): a related task's line names EVERY asset it is about
  // ("A, B": its live ones, A to Z), cut short by the row and whole on hover;
  // it named the task's main asset only. Without items, its one asset field.
  const itemLookup = useMemo(
    () => buildItemLookup({ items: ctx?.taskItems, available: ctx?.taskItemsAvailable === true, assets }),
    [ctx?.taskItems, ctx?.taskItemsAvailable, assets],
  )

  // Add asset relation (refused for a seat that may not write: S3b-01)
  function addAssetRelation(assetId) {
    if (!canLink) return
    const asset = assets.find(a => a.id === assetId)
    if (!asset) return
    const current = asset[assetField] || []
    if (!current.includes(entityId)) {
      ctx?.updateAsset?.(assetId, { [assetField]: [...current, entityId] })
    }
  }

  // Remove asset relation
  function removeAssetRelation(assetId) {
    if (!canLink) return
    const asset = assets.find(a => a.id === assetId)
    if (!asset) return
    const current = asset[assetField] || []
    ctx?.updateAsset?.(assetId, { [assetField]: current.filter(id => id !== entityId) })
  }

  // Unlinked assets (for picker)
  const unlinkedAssets = useMemo(() =>
    assets.filter(a => !(a[assetField] || []).includes(entityId)),
    [assets, assetField, entityId]
  )

  return (
    <Panel width="lg" side="left" className="rb-rel-panel">
      <div className="rb-rel-list">

        {/* ── Related Assets ── */}
        <RelSection
          Icon={Boxes}
          title={`Assets (${relatedAssets.length})`}
          collapsed={collapsedAssets}
          onToggle={() => setCollapsedAssets(!collapsedAssets)}
          actions={(
            <GatedAction allowed={canLink} reason={linkReason}>
              <IconButton size="sm" Icon={Plus} title="Add asset relation" onClick={() => { if (canLink) setShowAssetPicker(true) }} />
            </GatedAction>
          )}
        >
          {relatedAssets.length === 0 ? (
            <p className="rb-rel-empty">No assets linked</p>
          ) : relatedAssets.map(a => (
            <div key={a.id}
              onClick={() => onOpenAsset?.(a.id)}
              className="rb-rel-row ui-hover-host"
              data-clickable="true">
              <QuietDot status={a.status || 'not_started'} />
              <span className="rb-rel-name" title={a.name || 'Untitled'}>
                {a.name || 'Untitled'}
              </span>
              <StatusWord status={a.status || 'not_started'} />
              <RemoveButton title="Remove relation" allowed={canLink} reason={linkReason}
                onClick={e => { e.stopPropagation(); removeAssetRelation(a.id) }} />
            </div>
          ))}
        </RelSection>

        {/* ── Related Tasks ── */}
        <RelSection
          Icon={ListChecks}
          title={`Tasks (${relatedTasks.length})`}
          collapsed={collapsedTasks}
          onToggle={() => setCollapsedTasks(!collapsedTasks)}
          actions={onCreateTask && (
            <IconButton size="sm" Icon={Plus} title="Add new task" onClick={() => onCreateTask()} />
          )}
        >
          {relatedTasks.length === 0 ? (
            <p className="rb-rel-empty">No tasks linked</p>
          ) : relatedTasks.map(t => {
            const assetWords = itemLookup.idsOf(t, 'asset').map(id => itemLookup.nameOf('asset', id)).join(', ')
            return (
              <div key={t.id}
                onClick={() => onOpenTask?.(t.id)}
                className="rb-rel-row"
                data-clickable="true">
                <QuietDot status={t.status || 'waiting_to_start'} />
                <span className="rb-rel-stack">
                  <span className="rb-rel-name" title={t.title || 'Untitled'}>
                    {t.title || 'Untitled'}
                  </span>
                  {assetWords && (
                    <span className="rb-rel-sub" title={assetWords}>
                      {assetWords}
                    </span>
                  )}
                </span>
                <StatusWord status={t.status || 'waiting_to_start'} />
              </div>
            )
          })}
        </RelSection>

        {/* No relations at all: the kit's empty state (R4-13) */}
        {relatedAssets.length === 0 && relatedTasks.length === 0 && (
          <EmptyState compact Icon={Boxes} title="No assets or tasks linked yet" />
        )}
      </div>

      {/* Asset Picker overlay */}
      {showAssetPicker && (
        <AssetPickerOverlay
          assets={unlinkedAssets}
          onPick={assetId => { addAssetRelation(assetId) }}
          onClose={() => setShowAssetPicker(false)}
        />
      )}
    </Panel>
  )
}


// K4's mark for the two IN-PANEL layers (B4c). The asset picker below and
// NewTaskSidePopup are not on the kit's modal stack: in a kit Dialog host (the
// Level / Experience popup since B4c) an Escape pressed inside one used to
// close the whole popup, task draft and all — before the kit, Escape did
// nothing there. The kit Dialog skips an Escape already marked handled, so
// each layer marks the ones pressed in its OWN DOM (a portalled kit question
// opened from it still gets its Escape) and does nothing else (C1).
function markOwnEscape(e) {
  if (e.key === 'Escape' && e.currentTarget.contains(e.target)) e.preventDefault()
}

// …and neither layer is a kit Dialog, so nothing handed focus back when one
// closed: its Close, Cancel or Create took the focused control away with it,
// and focus fell to <body> (B4c review round two, measured). Each layer keeps
// what opened it — "Add new task", "Add asset relation" — captured in RENDER,
// as the kit Dialog captures it (an effect would read the layer's own
// autofocus), and on unmount hands focus back to it: only when focus has
// fallen to <body> (focus the user put elsewhere stays; React's StrictMode
// rehearsal of an unmount leaves it inside the layer, so it does nothing),
// and only while the opener is still in the page.
function useFocusBackOnClose() {
  const openerRef = useRef(null)
  if (openerRef.current === null && typeof document !== 'undefined') openerRef.current = document.activeElement
  useEffect(() => () => {
    const opener = openerRef.current
    const active = document.activeElement
    if (opener && opener !== document.body && opener.isConnected && (!active || active === document.body)) opener.focus()
  }, [])
}

// ═════════════════════════════════════════════════════════
// AssetPickerOverlay — mini-picker for adding assets
// ═════════════════════════════════════════════════════════
// Still the overlay over the sidebar it was (C1: where the picker appears is
// Audrey's call — R4-43's "one Dialog for both" is recorded, not assumed). It
// shares RelationPickerPopup's head, search field, row and empty state, so
// the two read as one component in two shells.
function AssetPickerOverlay({ assets, onPick, onClose }) {
  const [search, setSearch] = useState('')
  useFocusBackOnClose()

  const filtered = useMemo(() => {
    if (!search.trim()) return assets
    const q = search.toLowerCase()
    return assets.filter(a => (a.name || '').toLowerCase().includes(q))
  }, [assets, search])

  return (
    <div className="rb-rel-pick" onKeyDown={markOwnEscape}>
      {/* Header */}
      <div className="rb-rel-pick-head">
        <span className="rb-rel-pick-title">Link asset</span>
        <IconButton size="sm" Icon={X} title="Close" onClick={onClose} />
      </div>

      {/* Search */}
      <PickerSearch value={search} onChange={setSearch} placeholder="Search assets…" label="Search assets" />

      {/* List */}
      <div className="rb-rel-pick-list">
        {filtered.length === 0 ? (
          <EmptyState compact title={assets.length === 0 ? 'All assets already linked' : 'No matches'} />
        ) : (
          filtered.map(a => (
            <button key={a.id} type="button"
              onClick={() => onPick(a.id)}
              className="rb-rel-pick-row">
              <StatusDot status={a.status || 'not_started'} />
              <span className="rb-rel-name">
                {a.name || 'Untitled'}
              </span>
              <Plus aria-hidden="true" className="rb-rel-pick-add" />
            </button>
          ))
        )}
      </div>
    </div>
  )
}


// ═════════════════════════════════════════════════════════
// NewTaskSidePopup — task creation form for the left side
// ═════════════════════════════════════════════════════════
//
// Renders as a standalone panel; parent positions it.
//
// Props:
//   entityType      — 'scene' | 'shot' | 'level' | 'experience'
//   entityId        — auto-set on the new task
//   assets          — for asset dropdown
//   phases          — for phase dropdown
//   scenes, shots, levels, experiences — for optional relation dropdowns
//   projectMembers  — for assignee dropdown
//   roleEntries     — for role dropdown
//   project         — for feature flags
//   onConfirm(task) — called with the task data after user confirms
//   onClose         — close popup

const TASK_STATUSES_LIST = [
  'waiting_to_start','in_progress','pending_review','needs_revisions',
  'approved','final','blocked','on_hold','omitted',
]
const PRIORITIES_LIST = ['low','medium','high','urgent']

export function NewTaskSidePopup({
  entityType,
  entityId,
  assets = [],
  phases = [],
  scenes = [],
  shots = [],
  levels = [],
  experiences = [],
  projectMembers = [],
  roleEntries = [],
  project,
  onConfirm,
  onClose,
  // Post-overhaul S3c (S3b-05): told whether the form holds anything typed
  // or chosen, so the popup it sits in asks before it goes with it.
  onDirtyChange = null,
}) {
  // MO3: `[[` in the description links a thing the writer sees, as the new-asset form's does.
  const getAdapter = useRabbit()?.getAdapter
  const [initial] = useState(() => ({
    title: '',
    status: 'waiting_to_start',
    priority: 'medium',
    asset_id: null,
    phase_id: null,
    scene_id: entityType === 'scene' ? entityId : null,
    shot_id: entityType === 'shot' ? entityId : null,
    level_id: entityType === 'level' ? entityId : null,
    experience_id: entityType === 'experience' ? entityId : null,
    assignee_id: null,
    assigned_role_slug: null,
    bid_days: null,
    start_date: '',
    end_date: '',
    description: '',
  }))
  const [draft, setDraft] = useState(initial)
  // W9: the "Create task …?" question, which was `window.confirm`.
  const [confirming, setConfirming] = useState(false)
  useFocusBackOnClose()
  const dirty = Object.keys(initial).some(k => (draft[k] ?? null) !== (initial[k] ?? null))
  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])
  // Gone (created, or closed): nothing of it is left to lose.
  useEffect(() => () => { onDirtyChange?.(false) }, [onDirtyChange])

  function upd(patch) { setDraft(prev => ({ ...prev, ...patch })) }

  function handleConfirm() {
    if (!draft.title.trim()) return
    setConfirming(true)
  }

  const scenesOn = project?.scenes_enabled
  const levelsOn = project?.levels_enabled
  const experiencesOn = project?.experiences_enabled

  // Filter shots by selected scene
  const shotsForScene = draft.scene_id
    ? shots.filter(s => s.scene_id === draft.scene_id)
    : shots

  return (
    <div className="rb-rel-task" onKeyDown={markOwnEscape}>
      {/* Header: the kit Dialog's head, in sentence case */}
      <div className="rb-rel-task-head">
        <span className="rb-rel-task-title">
          <ListChecks aria-hidden="true" className="rb-rel-task-glyph" />
          New task
        </span>
        <IconButton size="sm" Icon={X} title="Close" onClick={onClose} />
      </div>

      {/* Scrollable body: the kit Field (its label the Label step) over a
          native field in the kit's small well, as B2's NewTaskPopup. An
          empty value reads in the third ink; set, in the ink (it was the
          orange). */}
      <div className="rb-rel-task-body ui-field-stack">
        {/* Title */}
        <Field label="Title *">
          <input type="text" value={draft.title} onChange={e => upd({ title: e.target.value })}
            placeholder="Task title…" autoFocus
            className="ui-input"
            data-size="sm" />
        </Field>

        {/* Status + Priority */}
        <div className="rb-rel-task-grid">
          <Field label="Status">
            {/* The kit's dot inside the field, the kit's words in the select:
                the status colour on the text and on every option is gone. */}
            <span className="rb-rel-task-status">
              <StatusDot status={draft.status} aria-hidden="true" role={undefined} aria-label={undefined} title="" />
              <select value={draft.status} onChange={e => upd({ status: e.target.value })}
                className="ui-input rb-rel-task-status-input"
                data-size="sm">
                {TASK_STATUSES_LIST.map(s => <option key={s} value={s}>{statusMeta(s).label}</option>)}
              </select>
            </span>
          </Field>
          <Field label="Priority">
            <select value={draft.priority} onChange={e => upd({ priority: e.target.value })}
              className="ui-input"
              data-size="sm">
              {PRIORITIES_LIST.map(p => <option key={p} value={p}>{fmt(p)}</option>)}
            </select>
          </Field>
        </div>

        {/* Asset + Phase */}
        <div className="rb-rel-task-grid">
          <Field label="Asset">
            <select value={draft.asset_id || ''} onChange={e => upd({ asset_id: e.target.value || null })}
              className="ui-input rb-rel-task-field"
              data-size="sm"
              data-empty={draft.asset_id ? 'false' : 'true'}>
              <option value="">—</option>
              {assets.map(a => <option key={a.id} value={a.id}>{a.name || 'Untitled'}</option>)}
            </select>
          </Field>
          <Field label="Phase">
            <select value={draft.phase_id || ''} onChange={e => upd({ phase_id: e.target.value || null })}
              className="ui-input rb-rel-task-field"
              data-size="sm"
              data-empty={draft.phase_id ? 'false' : 'true'}>
              <option value="">—</option>
              {phases.map(p => <option key={p.id} value={p.id}>{p.name || 'Untitled'}</option>)}
            </select>
          </Field>
        </div>

        {/* Scene / Shot (conditional) */}
        {scenesOn && (
          <div className="rb-rel-task-grid">
            <Field label="Scene">
              <select value={draft.scene_id || ''} onChange={e => upd({ scene_id: e.target.value || null, shot_id: null })}
                className="ui-input rb-rel-task-field"
                data-size="sm"
                data-empty={draft.scene_id ? 'false' : 'true'}
                disabled={entityType === 'scene'}>
                <option value="">—</option>
                {scenes.map(s => <option key={s.id} value={s.id}>{s.name || 'Untitled'}</option>)}
              </select>
            </Field>
            <Field label="Shot">
              <select value={draft.shot_id || ''} onChange={e => upd({ shot_id: e.target.value || null })}
                className="ui-input rb-rel-task-field"
                data-size="sm"
                data-empty={draft.shot_id ? 'false' : 'true'}
                disabled={entityType === 'shot'}>
                <option value="">—</option>
                {shotsForScene.map(s => <option key={s.id} value={s.id}>{s.name || 'Untitled'}</option>)}
              </select>
            </Field>
          </div>
        )}

        {/* Level / Experience (conditional) */}
        {(levelsOn || experiencesOn) && (
          <div className="rb-rel-task-grid">
            {levelsOn && (
              <Field label="Level">
                <select value={draft.level_id || ''} onChange={e => upd({ level_id: e.target.value || null })}
                  className="ui-input rb-rel-task-field"
                  data-size="sm"
                  data-empty={draft.level_id ? 'false' : 'true'}
                  disabled={entityType === 'level'}>
                  <option value="">—</option>
                  {levels.map(l => <option key={l.id} value={l.id}>{l.name || 'Untitled'}</option>)}
                </select>
              </Field>
            )}
            {experiencesOn && (
              <Field label="Experience">
                <select value={draft.experience_id || ''} onChange={e => upd({ experience_id: e.target.value || null })}
                  className="ui-input rb-rel-task-field"
                  data-size="sm"
                  data-empty={draft.experience_id ? 'false' : 'true'}
                  disabled={entityType === 'experience'}>
                  <option value="">—</option>
                  {experiences.map(ex => <option key={ex.id} value={ex.id}>{ex.name || 'Untitled'}</option>)}
                </select>
              </Field>
            )}
          </div>
        )}

        {/* Assignee + Role */}
        <div className="rb-rel-task-grid">
          <Field label="Assignee">
            <select value={draft.assignee_id || ''} onChange={e => upd({ assignee_id: e.target.value || null })}
              className="ui-input rb-rel-task-field"
              data-size="sm"
              data-empty={draft.assignee_id ? 'false' : 'true'}>
              <option value="">—</option>
              {projectMembers.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </Field>
          <Field label="Role">
            <select value={draft.assigned_role_slug || ''} onChange={e => upd({ assigned_role_slug: e.target.value || null })}
              className="ui-input rb-rel-task-field"
              data-size="sm"
              data-empty={draft.assigned_role_slug ? 'false' : 'true'}>
              <option value="">—</option>
              {roleEntries.map(r => <option key={r.role_slug} value={r.role_slug}>{r.role_label}</option>)}
            </select>
          </Field>
        </div>

        {/* The dates on a row of their own, then Bid days (FX10 review round
            1, R1-01): two dates and their calendars take the row, which three
            to a row could not give them without leaving Bid days too narrow
            for "12.5". Start and End first, as the Tasks table and the New
            task window order them, and so they stay in view in a 700px-tall
            window (round 2, R2-01). The figures in the mono, the dates'
            picker dark. */}
        <div className="rb-rel-task-grid">
          <Field label="Start">
            <input type="date" value={draft.start_date || ''} onChange={e => upd({ start_date: e.target.value || '' })}
              className="ui-input rb-rel-task-field rb-rel-task-date"
              data-size="sm"
              data-empty={draft.start_date ? 'false' : 'true'} />
          </Field>
          <Field label="End">
            <input type="date" value={draft.end_date || ''} onChange={e => upd({ end_date: e.target.value || '' })}
              className="ui-input rb-rel-task-field rb-rel-task-date"
              data-size="sm"
              data-empty={draft.end_date ? 'false' : 'true'} />
          </Field>
        </div>
        <div className="rb-rel-task-grid">
          <Field label="Bid days">
            <input type="number" value={draft.bid_days ?? ''} min={0} step={0.5}
              onChange={e => { const n = parseFloat(e.target.value); upd({ bid_days: isNaN(n) ? null : n }) }}
              className="ui-input rb-rel-task-number"
              data-size="sm"
              placeholder="—" />
          </Field>
        </div>

        {/* Description */}
        <Field label="Description">
          <MentionTextArea value={draft.description} onChange={v => upd({ description: v })}
            getAdapter={getAdapter}
            rows={3}
            className="ui-input"
            placeholder="Task description… ([[ links a thing)" />
        </Field>
      </div>

      {/* Footer */}
      <div className="rb-rel-task-foot">
        <Button size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" onClick={handleConfirm}
          disabled={!draft.title.trim()}>
          Create task
        </Button>
      </div>

      {/* W9 (B4b): the create question, on the kit Dialog — the same words,
          Cancel leaves the draft as it was, Create creates exactly as the
          browser's OK did. 🚨 PORTALLED: the kit Dialog does not portal, and
          this panel is drawn inside other popups' fixed layers. Create takes
          focus, as the browser's OK did. Enter on it does NOT create today:
          App.jsx's window keydown handler takes Enter on any focused button
          (it toggles the companion) — a recorded question for that handler,
          not for this dialog (no per-button Enter here: it would fire twice
          once the handler is fixed). */}
      {confirming && createPortal(
        <Dialog
          width="confirm"
          title="Create task"
          onClose={() => setConfirming(false)}
          footer={(
            <>
              <Button onClick={() => setConfirming(false)}>Cancel</Button>
              <Button variant="primary" autoFocus onClick={() => { setConfirming(false); onConfirm(draft) }}>
                Create
              </Button>
            </>
          )}
        >
          <p className="rb-rel-confirm">
            {`Create task "${draft.title}"?`}
          </p>
        </Dialog>,
        document.body,
      )}
    </div>
  )
}


// ═════════════════════════════════════════════════════════
// AssetRelationsSidebar — left sidebar for asset popup
// ═════════════════════════════════════════════════════════
//
// Shows all scenes, shots, levels, experiences an asset is
// related to. Allows adding new relations. Each database
// section is collapsible.

// Post-overhaul S3c, step 1. `ctx.scenes` / `ctx.shots` are the ACTIVE shot
// list's rows (D10), so a scene or shot only ANOTHER list holds dropped out
// of this sidebar although the asset is still linked to it (0084's
// `assets.scene_ids` / `shot_ids`). The links are read against every row
// (`ctx.allScenes` / `allShots`, in the bundle's own order) and each scene
// and shot names the list that holds it beside its name (LinkHome; Audrey:
// assets "need to clearly indicate which edit and shot version they are
// assigned to"). The Link pickers offer the active list's rows, with "Show
// all lists" for the rest. `canWrite` (S3b-01): a seat that may not change
// the asset (a reviewer) sees every link and remove greyed with the reason,
// and the funnels refuse; open by default for a caller that does not gate.
export function AssetRelationsSidebar({ asset, ctx, canWrite = true, writeReason = null }) {
  const project = ctx?.project
  const scenes = ctx?.scenes || []
  const shots = ctx?.shots || []
  const allScenes = ctx?.allScenes || scenes
  const allShots = ctx?.allShots || shots
  const levels = ctx?.levels || []
  const experiences = ctx?.experiences || []
  const homeOf = useHomeIndex(ctx)
  const listsKnown = Array.isArray(ctx?.shotLists)

  const scenesOn = project?.scenes_enabled
  const levelsOn = project?.levels_enabled
  const experiencesOn = project?.experiences_enabled

  const [collapsed, setCollapsed] = useState({})
  const [expandedScenes, setExpandedScenes] = useState(new Set())
  const [showPicker, setShowPicker] = useState(null) // 'scenes' | 'shots' | 'levels' | 'experiences' | null
  const [showAllLists, setShowAllLists] = useState(false)

  function toggle(key) { setCollapsed(prev => ({ ...prev, [key]: !prev[key] })) }
  function toggleSceneExpand(sceneId) {
    setExpandedScenes(prev => {
      const next = new Set(prev)
      next.has(sceneId) ? next.delete(sceneId) : next.add(sceneId)
      return next
    })
  }

  // Related items — among every row, not only the active list's (S3c)
  const relScenes = useMemo(() => {
    const ids = asset?.scene_ids || []
    return allScenes.filter(s => ids.includes(s.id))
  }, [allScenes, asset?.scene_ids])

  const relShots = useMemo(() => {
    const ids = asset?.shot_ids || []
    return allShots.filter(s => ids.includes(s.id))
  }, [allShots, asset?.shot_ids])

  // Group related shots by their parent scene
  const shotsByScene = useMemo(() => {
    const map = {}
    relShots.forEach(sh => {
      const sid = sh.scene_id || '__orphan__'
      if (!map[sid]) map[sid] = []
      map[sid].push(sh)
    })
    return map
  }, [relShots])

  // Orphan shots: related shots whose parent scene is NOT in relScenes
  const relSceneIdSet = useMemo(() => new Set(relScenes.map(s => s.id)), [relScenes])
  const orphanShots = useMemo(() =>
    relShots.filter(sh => !sh.scene_id || !relSceneIdSet.has(sh.scene_id)),
    [relShots, relSceneIdSet]
  )

  const relLevels = useMemo(() => {
    const ids = asset?.level_ids || []
    return levels.filter(l => ids.includes(l.id))
  }, [levels, asset?.level_ids])

  const relExperiences = useMemo(() => {
    const ids = asset?.experience_ids || []
    return experiences.filter(e => ids.includes(e.id))
  }, [experiences, asset?.experience_ids])

  // R2-2: an asset's levels and experiences only where the backend keeps them.
  const fieldKept = (field) => linksKept(ctx, field === 'level_ids' ? 'level' : field === 'experience_ids' ? 'experience' : field)
  function toggleRelation(field, id) {
    if (!canWrite || !fieldKept(field)) return
    const current = asset?.[field] || []
    const next = current.includes(id) ? current.filter(x => x !== id) : [...current, id]
    ctx?.updateAsset?.(asset.id, { [field]: next })
  }

  function removeRelation(field, id) {
    if (!canWrite || !fieldKept(field)) return
    const current = asset?.[field] || []
    ctx?.updateAsset?.(asset.id, { [field]: current.filter(x => x !== id) })
  }
  // The shot list beside a linked scene's or shot's name (S3c step 1).
  const home = (row) => (listsKnown ? <LinkHome homeOf={homeOf} id={row.id} name={row.name || 'Untitled'} /> : null)
  // The Link pickers: the active list's rows by default (S3c step 1).
  const scope = (active, all, keep) => ({
    items: pickerRows({ active, all, showAll: showAllLists, keep }),
    scope: otherListRows({ active, all }) ? { on: showAllLists, onChange: setShowAllLists } : null,
  })

  if (!asset) return null
  if (!scenesOn && !levelsOn && !experiencesOn) return null

  // Standalone sections (levels, experiences)
  const extraSections = []
  if (levelsOn) {
    extraSections.push({ key: 'levels', label: 'Levels', icon: Gamepad2, items: relLevels, field: 'level_ids', allItems: levels })
  }
  if (experiencesOn) {
    extraSections.push({ key: 'experiences', label: 'Experiences', icon: Sparkles, items: relExperiences, field: 'experience_ids', allItems: experiences })
  }

  const sceneShotCount = relScenes.length + relShots.length
  const sceneShotCollapsed = collapsed['scenes_shots']

  return (
    <Panel width="lg" side="left" className="rb-rel-panel">
      <div className="rb-rel-list">

        {/* ── Combined Scenes & Shots section ── */}
        {/* Its two link buttons sit after the toggle, where they were, as
            the kit's small IconButtons with one glyph each (they were 10px
            Film+Plus and Clapperboard+Plus pairs in an 18px target, R4-24). */}
        {scenesOn && (
          <RelSection
            Icon={Film}
            title={`Scenes & shots (${sceneShotCount})`}
            collapsed={sceneShotCollapsed}
            onToggle={() => toggle('scenes_shots')}
            actions={(
              <>
                <GatedAction allowed={canWrite} reason={writeReason}>
                  <IconButton size="sm" Icon={Film} title="Link scene" onClick={() => { if (canWrite) setShowPicker('scenes') }} />
                </GatedAction>
                <GatedAction allowed={canWrite} reason={writeReason}>
                  <IconButton size="sm" Icon={Clapperboard} title="Link shot" onClick={() => { if (canWrite) setShowPicker('shots') }} />
                </GatedAction>
              </>
            )}
          >
            {relScenes.length === 0 && orphanShots.length === 0 ? (
              <p className="rb-rel-empty">No scenes or shots linked</p>
            ) : (
              <>
                {/* Scene rows — each expandable to show child shots */}
                {relScenes.map(sc => {
                  const childShots = shotsByScene[sc.id] || []
                  const isExpanded = expandedScenes.has(sc.id)
                  const hasShots = childShots.length > 0
                  const Chevron = isExpanded ? ChevronDown : ChevronRight
                  return (
                    <div key={sc.id}>
                      {/* Scene row */}
                      <div className="rb-rel-row ui-hover-host">
                        {/* Expand chevron: the button it always was, in every
                            scene row, now named; a scene with no linked
                            shots draws no chevron in it, as before. */}
                        <IconButton size="sm"
                          Icon={hasShots ? Chevron : undefined}
                          title={`Shots in ${sc.name || 'Untitled'}`}
                          aria-expanded={hasShots ? isExpanded : undefined}
                          onClick={() => toggleSceneExpand(sc.id)} />
                        <Film aria-hidden="true" className="rb-rel-glyph" />
                        <StatusDot status={sc.status || 'not_started'} />
                        <span className="rb-rel-name" title={sc.name || 'Untitled'}>
                          {sc.name || 'Untitled'}
                        </span>
                        {home(sc)}
                        {hasShots && (
                          <span className="rb-rel-count">
                            {childShots.length}
                          </span>
                        )}
                        <RemoveButton title="Remove scene" allowed={canWrite} reason={writeReason} onClick={() => removeRelation('scene_ids', sc.id)} />
                      </div>

                      {/* Nested shots: the indent and the hairline spine
                          say the depth; the status is the same size at
                          every depth (R4-25: it was 7px here, 8 above). */}
                      {isExpanded && hasShots && (
                        <div className="rb-rel-nest">
                          {childShots.map(sh => (
                            <div key={sh.id} className="rb-rel-row ui-hover-host">
                              <Clapperboard aria-hidden="true" className="rb-rel-glyph" />
                              <QuietDot status={sh.status || 'not_started'} />
                              <span className="rb-rel-name" title={sh.name || 'Untitled'}>
                                {sh.name || 'Untitled'}
                              </span>
                              {home(sh)}
                              <StatusWord status={sh.status || 'not_started'} />
                              <RemoveButton title="Remove shot" allowed={canWrite} reason={writeReason} onClick={() => removeRelation('shot_ids', sh.id)} />
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )
                })}

                {/* Orphan shots (related but parent scene not linked) */}
                {orphanShots.length > 0 && (
                  <>
                    {relScenes.length > 0 && (
                      <div className="rb-rel-rule" />
                    )}
                    {orphanShots.map(sh => (
                      <div key={sh.id} className="rb-rel-row ui-hover-host">
                        {/* The chevron's slot, held empty */}
                        <span className="rb-rel-slot" />
                        <Clapperboard aria-hidden="true" className="rb-rel-glyph" />
                        <QuietDot status={sh.status || 'not_started'} />
                        <span className="rb-rel-name" title={sh.name || 'Untitled'}>
                          {sh.name || 'Untitled'}
                        </span>
                        {home(sh)}
                        <StatusWord status={sh.status || 'not_started'} />
                        <RemoveButton title="Remove shot" allowed={canWrite} reason={writeReason} onClick={() => removeRelation('shot_ids', sh.id)} />
                      </div>
                    ))}
                  </>
                )}
              </>
            )}
          </RelSection>
        )}

        {/* ── Levels / Experiences sections ── */}
        {extraSections.map(sec => (
          <RelSection
            key={sec.key}
            Icon={sec.icon}
            title={`${sec.label} (${sec.items.length})`}
            collapsed={collapsed[sec.key]}
            onToggle={() => toggle(sec.key)}
            actions={(
              <GatedAction allowed={canWrite && fieldKept(sec.field)} reason={canWrite ? ASSET_LINKS_ABSENT_REASON : writeReason}>
                <IconButton size="sm" Icon={Plus} title={`Add ${sec.label.toLowerCase()} relation`}
                  onClick={() => { if (canWrite && fieldKept(sec.field)) setShowPicker(sec.key) }} />
              </GatedAction>
            )}
          >
            {sec.items.length === 0 ? (
              <p className="rb-rel-empty">No {sec.label.toLowerCase()} linked</p>
            ) : sec.items.map(item => (
              <div key={item.id} className="rb-rel-row ui-hover-host">
                <QuietDot status={item.status || 'not_started'} />
                <span className="rb-rel-name" title={item.name || 'Untitled'}>
                  {item.name || 'Untitled'}
                </span>
                <StatusWord status={item.status || 'not_started'} />
                <RemoveButton title="Remove relation" allowed={canWrite && fieldKept(sec.field)} reason={canWrite ? ASSET_LINKS_ABSENT_REASON : writeReason} onClick={() => removeRelation(sec.field, item.id)} />
              </div>
            ))}
          </RelSection>
        ))}
      </div>

      {/* Picker popup (the kit Dialog, in <body>): the active list's rows,
          "Show all lists" for the rest, each row's list beside its name. */}
      {showPicker === 'scenes' && (
        <RelationPickerPopup
          title="Link scenes"
          icon={Film}
          items={scope(scenes, allScenes, asset?.scene_ids).items}
          scope={scope(scenes, allScenes, asset?.scene_ids).scope}
          homeOf={listsKnown ? homeOf : null}
          selectedIds={asset?.scene_ids || []}
          onToggle={id => toggleRelation('scene_ids', id)}
          onClose={() => setShowPicker(null)}
        />
      )}
      {showPicker === 'shots' && (
        <RelationPickerPopup
          title="Link shots"
          icon={Clapperboard}
          items={scope(shots, allShots, asset?.shot_ids).items}
          scope={scope(shots, allShots, asset?.shot_ids).scope}
          homeOf={listsKnown ? homeOf : null}
          selectedIds={asset?.shot_ids || []}
          onToggle={id => toggleRelation('shot_ids', id)}
          onClose={() => setShowPicker(null)}
        />
      )}
      {showPicker && showPicker !== 'scenes' && showPicker !== 'shots' && (() => {
        const sec = extraSections.find(s => s.key === showPicker)
        if (!sec) return null
        return (
          <RelationPickerPopup
            title={`Link ${sec.label.toLowerCase()}`}
            icon={sec.icon}
            items={sec.allItems}
            selectedIds={asset?.[sec.field] || []}
            onToggle={id => toggleRelation(sec.field, id)}
            onClose={() => setShowPicker(null)}
          />
        )
      })()}
    </Panel>
  )
}


// ═════════════════════════════════════════════════════════
// RelationPickerPopup — modal for managing asset relations
// ═════════════════════════════════════════════════════════
//
// Shows all available items (scenes/shots/levels/experiences)
// with checkboxes for toggling relations on the given asset.
//
// The kit's Dialog (it was a hand-rolled centred modal with its own
// backdrop): its backdrop still closes it, Done still closes it, and the
// kit adds Escape, the focus trap and the modal stack (Q17) — so an Escape
// here closes the picker and not the asset popup under it. 🚨 PORTALLED:
// the kit Dialog does not portal, and the asset popup that opens this
// centres itself with `transform`, which would lay a fixed child out
// inside its box. React events still bubble through the tree it was
// written in.
//
// Props:
//   title           — popup title
//   icon            — lucide icon component
//   items           — all available items (scenes/shots/etc.)
//   selectedIds     — array of currently related IDs
//   onToggle(id)    — toggle relation on/off
//   onClose()       — close popup
//   getItemName(item) — optional name accessor
//   getItemStatus(item) — optional status accessor
//   scope           — post-overhaul S3c, step 1: { on, onChange } for a
//                     scene or shot picker that offers the ACTIVE shot list's
//                     rows by default — a "Show all lists" switch under the
//                     search widens it to every row; null for none
//   homeOf          — S3c: the shot-list index (linkHomes.homeIndex); each
//                     row then names the list that holds it

export function RelationPickerPopup({
  title,
  icon: Icon,
  items,
  selectedIds = [],
  onToggle,
  onClose,
  getItemName,
  getItemStatus,
  scope = null,
  homeOf = null,
}) {
  const [search, setSearch] = useState('')

  const getName = getItemName || (item => item.name || 'Untitled')
  const getStatus = getItemStatus || (item => item.status || 'not_started')

  const filtered = useMemo(() => {
    if (!search.trim()) return items
    const q = search.toLowerCase()
    return items.filter(item => getName(item).toLowerCase().includes(q))
  }, [items, search])

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds])

  return createPortal(
    <Dialog
      width="confirm"
      className="rb-rel-picker"
      // A title that is a node names nothing: the dialog carries its title
      // as its name ("Link scenes", in sentence case — Q2).
      aria-label={title}
      title={(
        <span className="rb-rel-pick-title">
          {Icon && <Icon aria-hidden="true" className="rb-rel-pick-glyph" />}
          {title}
          <span className="rb-rel-pick-count">
            ({selectedIds.length} linked)
          </span>
        </span>
      )}
      dismissOnBackdrop
      onClose={onClose}
      footer={(
        <Button onClick={onClose}>
          Done
        </Button>
      )}
    >
      {/* Search */}
      <PickerSearch value={search} onChange={setSearch} placeholder="Search…" label="Search" />
      {scope && (
        <div className="rb-rel-pick-scope">
          <Switch checked={!!scope.on} onChange={scope.onChange} label="Show all lists" />
        </div>
      )}

      {/* Items: each row is the toggle it was, and says so (aria-pressed);
          the box is the lane's checkbox glyph, the signal when linked. */}
      <div className="rb-rel-pick-list">
        {filtered.length === 0 ? (
          <EmptyState compact title="No items found" />
        ) : (
          filtered.map(item => {
            const isSelected = selectedSet.has(item.id)
            const Box = isSelected ? CheckSquare : Square
            return (
              <button key={item.id} type="button"
                onClick={() => onToggle(item.id)}
                aria-pressed={isSelected}
                className="rb-rel-pick-row"
                data-selected={isSelected ? 'true' : 'false'}>
                <Box aria-hidden="true" className="rb-rel-pick-check" />
                <QuietDot status={getStatus(item)} />
                <span className="rb-rel-name">
                  {getName(item)}
                </span>
                {homeOf && <LinkHome homeOf={homeOf} id={item.id} name={getName(item)} />}
                <StatusWord status={getStatus(item)} />
              </button>
            )
          })
        )}
      </div>
    </Dialog>,
    document.body,
  )
}


// ═════════════════════════════════════════════════════════
// RelationBadge — clickable badge for inline in table rows
// ═════════════════════════════════════════════════════════
// The kit Chip's language in this lane's classes (R4-27): 28px, the
// control radius, the glyph and the count in the tabular mono; ONE active
// treatment — the signal as a tint and an edge, the ink unchanged — when
// anything is linked, and the second ink at rest when nothing is. It names
// itself ("Scenes: 3 linked"). Not the kit Chip: a Chip is a filter and
// announces itself pressed; this opens a picker.
export function RelationBadge({ icon: Icon, count, label, onClick }) {
  const n = count || 0
  const name = label ? `${label}: ${n} linked` : `${n} linked`
  return (
    <button type="button" onClick={onClick}
      title={name}
      aria-label={name}
      className="rb-rel-badge"
      data-active={n > 0 ? 'true' : 'false'}>
      {Icon && <Icon aria-hidden="true" className="rb-rel-badge-glyph" />}
      <span className="rb-rel-badge-count">{n}</span>
    </button>
  )
}


// ═════════════════════════════════════════════════════════
// TaskItemsTable — the task window's ITEMS, on its left (FX2, 0096; VW1m)
// ═════════════════════════════════════════════════════════
//
// Audrey (2026-10-11): "a task may be related to multiple items … we could do
// it how assets work in the scene system where its the table on the left side
// of the window." So this is the scene window's Assets group, in the same
// parts (Jakob): the group head (chevron, glyph, "Items (n)", ONE + for all
// five kinds — Hick), the rows (glyph, dot, name, status words), the remove
// at the row's end in the kit's hover slot (Fitts), and the in-column picker
// (one search over the project's assets, scenes, shots, levels and
// experiences, grouped by kind). A scene's or a shot's row names the shot
// list that holds it (LinkHome, S3c's words).
//
// VW1m (2026-10-16), her rulings (docs/design/CUSTOM_VIEWS_QUESTIONS.md,
// batches 12 and 14): "lets not have main asset be a thing. thats not needed
// and i dont like." A task's items are its items, none counting for more:
//   · no Main badge, no Move up / Move down, and none of the guards that kept
//     a row from becoming main: every row keeps Remove, alone in its slot;
//   · her Q-N1, "allow user to sort select order by date of creation/upload,
//     alphabetical, type": ONE Sort menu beside the + (three choices in one
//     place, where two buttons sat on every row — Hick). *Type*, where it
//     starts, keeps a run of rows per kind under its name, each in the
//     display order (names A to Z, scenes and shots by number) — VW1b, her
//     Q-N1b of 2026-10-17: the assets a run per asset type ("Assets ·
//     Character"); *A to Z* and *Date created* (her Q-N1a: when each item
//     itself was made) are one list, each row keeping its kind's glyph (named
//     for a screen reader there, where no kind heads it). The choice is
//     remembered on that computer, and the Files sections under the table
//     follow it (her Q-N2). Sort shows once there are two items to order;
//   · her Q-N4: an item whose row the project does not show (a trashed asset,
//     a row not loaded) is HIDDEN — not listed, not in "Items (n)", never the
//     "last item" — and shows again when its row comes back.
// Removing the task's last item asks first (Cancel focused); any other remove
// is one click and one Ctrl+Z. A seat that may not write (a reviewer) sees
// the + and every Remove greyed with the reason; Sort writes nothing and
// stays open to it.

export const ITEM_GLYPH = { asset: Boxes, scene: Film, shot: Clapperboard, level: Gamepad2, experience: Sparkles }

// The rows each kind's statuses and own names are read from: every scene and
// shot (a link may be to a row only another shot list holds, S3c), the
// project's assets, levels and experiences.
function useItemRows(ctx) {
  const assets = ctx?.assets
  const scenes = ctx?.allScenes || ctx?.scenes
  const shots = ctx?.allShots || ctx?.shots
  const levels = ctx?.levels
  const experiences = ctx?.experiences
  return useMemo(() => {
    const byId = (rows) => new Map((rows || []).filter(Boolean).map(r => [r.id, r]))
    return { asset: byId(assets), scene: byId(scenes), shot: byId(shots), level: byId(levels), experience: byId(experiences) }
  }, [assets, scenes, shots, levels, experiences])
}

// VW1m (2026-10-16): the one reading of a task's items the task window's two
// halves share — this table and the Files sections under it — through the
// model's lookup (buildItemLookup): the LIVE items only (her Q-N4), named as
// the project names them (a shot is "Scene › Shot"). Where the backend keeps
// no items (a cloud before 0096, the Dashboard's window) the task's own
// single fields are its items, one each, as the lookup reads them. Returns
// `{ rows, lookup, live }`: the rows by kind and id (statuses, own names),
// the lookup, and the live items in task_items' shape, in the stored order.
export function useTaskItemsView(task, ctx) {
  const rows = useItemRows(ctx)
  const items = ctx?.taskItems
  const available = ctx?.taskItemsAvailable === true && Array.isArray(items)
  const assets = ctx?.assets
  const scenes = ctx?.allScenes || ctx?.scenes
  const shots = ctx?.allShots || ctx?.shots
  const levels = ctx?.levels
  const experiences = ctx?.experiences
  const lookup = useMemo(
    () => buildItemLookup({ items, available, assets, scenes, shots, levels, experiences }),
    [items, available, assets, scenes, shots, levels, experiences],
  )
  const live = useMemo(() => {
    if (!task || task.id == null) return []
    if (available) return itemsOfTask(items, task.id).filter(i => lookup.isLive(i.entity_type, i.entity_id))
    return ITEM_KINDS.flatMap(kind => lookup.idsOf(task, kind)
      .map(id => ({ id: `${kind}:${id}`, task_id: task.id, entity_type: kind, entity_id: id })))
  }, [task, items, available, lookup])
  return { rows, lookup, live }
}

// VW1m (2026-10-16), her Q-N1: the Sort's choice, ONE key for every task's
// window on that computer (a person's habit, not a task's). Every read and
// write is tried: a private window, blocked site data or a full store throws,
// and the window then starts at *Type* and keeps the choice while it is open.
// VW1b (2026-10-17): ONE choice on screen too. The Tasks table's item cells
// list a task's items in the order its window does (her Q10: "the order ...
// stay as the task's window sets them"), so every reader subscribes to the
// one store: a Sort chosen in a task's window reorders the cells behind it at
// once (it was each component's own copy, read at its mount).
const ITEM_SORT_KEY = 'rabbit_task_items_sort'
const itemSortListeners = new Set()
// The choice when the browser's store refused it (blocked, or full): kept for
// this page only, as before.
let itemSortHeld = null
function readItemSort() {
  if (itemSortHeld != null) return itemSortHeld
  try {
    const kept = window.localStorage.getItem(ITEM_SORT_KEY)
    return ITEM_SORTS.includes(kept) ? kept : ITEM_SORTS[0]
  } catch {
    return ITEM_SORTS[0]
  }
}
function chooseItemSort(next) {
  if (!ITEM_SORTS.includes(next)) return
  try {
    window.localStorage.setItem(ITEM_SORT_KEY, next)
    itemSortHeld = null
  } catch {
    itemSortHeld = next
  }
  for (const heard of [...itemSortListeners]) heard()
}
function onItemSort(heard) {
  itemSortListeners.add(heard)
  // Another window of WILSON on this computer chose one.
  const fromElsewhere = (e) => { if (e.key === ITEM_SORT_KEY || e.key === null) heard() }
  window.addEventListener('storage', fromElsewhere)
  return () => { itemSortListeners.delete(heard); window.removeEventListener('storage', fromElsewhere) }
}
export function useTaskItemSort() {
  const sort = useSyncExternalStore(onItemSort, readItemSort, readItemSort)
  return [sort, chooseItemSort]
}
/** Tests only: forget a choice the store refused (module state, one page). */
export function _resetTaskItemSortForTests() {
  itemSortHeld = null
}

// The Sort menu's unchosen rows hold the check's room, so the three words
// start at one edge: an empty glyph, at the kit Menu's icon size.
function NoCheck() { return <svg aria-hidden="true" /> }

// "assets, scenes or shots": the kinds a project's picker offers, in words.
function kindsInWords(kinds) {
  const words = kinds.map(k => KIND_LABEL_PLURAL[k].toLowerCase())
  return words.length < 2 ? (words[0] || 'assets') : `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`
}

export function TaskItemsTable({ task, ctx, sort, onSort, canWrite = true, writeReason = null }) {
  const [collapsed, setCollapsed] = useState(false)
  const [picking, setPicking] = useState(false)
  // The item whose remove asks first: the task's last.
  const [lastOne, setLastOne] = useState(null)
  const { rows, lookup, live } = useTaskItemsView(task, ctx)
  const homeOf = useHomeIndex(ctx)
  const listsKnown = Array.isArray(ctx?.shotLists)
  const current = ITEM_SORTS.includes(sort) ? sort : ITEM_SORTS[0]
  // *Type*: a run of rows per kind under its name; VW1b (her Q-N1b, "The
  // asset's own type"), the assets one run per asset type, named "Assets ·
  // Character", so the order the Sort chose can be read. *A to Z*, *Date
  // created*: one run, no kind names.
  const byKind = current === 'type'
  const shown = useMemo(() => sortItemsForDisplay(live, current, lookup), [live, current, lookup])
  const kinds = useMemo(() => (byKind ? typeRunsOf(shown, lookup) : []), [shown, byKind, lookup])
  if (!task) return null

  // Every verb reports its own failure (the provider's banner); the window
  // does not throw on top of it.
  const quiet = (p) => { if (p && typeof p.catch === 'function') p.catch(() => {}) }
  function remove(item) {
    if (!canWrite) return
    if (live.length === 1) { setLastOne(item); return }
    quiet(ctx?.removeTaskItem?.(item.id))
  }
  function pick(kind, entityId) {
    if (!canWrite) return
    quiet(ctx?.addTaskItem?.({ task_id: task.id, entity_type: kind, entity_id: entityId }))
  }
  const nameOf = (item) => lookup.nameOf(item.entity_type, item.entity_id) || `Untitled ${item.entity_type}`
  const lastName = lastOne ? nameOf(lastOne) : null
  const sortChoices = [
    { header: 'Sort items by' },
    ...ITEM_SORTS.map(s => ({ label: ITEM_SORT_LABEL[s], Icon: s === current ? Check : NoCheck, onClick: () => onSort?.(s) })),
  ]

  function itemRow(item) {
    const kind = item.entity_type
    const Glyph = ITEM_GLYPH[kind]
    const row = rows[kind]?.get(item.entity_id) || null
    const name = nameOf(item)
    return (
      <div key={item.id} className="rb-rel-row ui-hover-host">
        {byKind
          ? <Glyph aria-hidden="true" className="rb-rel-glyph" />
          : <Glyph role="img" aria-label={KIND_LABEL[kind]} className="rb-rel-glyph" />}
        <QuietDot status={row?.status || 'not_started'} />
        <span className="rb-rel-stack">
          <span className="rb-rel-name" title={name}>{name}</span>
          {listsKnown && (kind === 'scene' || kind === 'shot') && (
            <LinkHome homeOf={homeOf} id={item.entity_id} name={row?.name || 'Untitled'} />
          )}
        </span>
        <StatusWord status={row?.status || 'not_started'} />
        <RemoveButton title={`Remove ${name}`} allowed={canWrite} reason={writeReason} onClick={() => remove(item)} />
      </div>
    )
  }

  return (
    <div className="rb-rel-list rb-rel-items">
      <RelSection
        Icon={ListTree}
        title={`Items (${live.length})`}
        collapsed={collapsed}
        onToggle={() => setCollapsed(c => !c)}
        actions={(
          <>
            {live.length > 1 && (
              <MenuButton title={`Sort items: ${ITEM_SORT_LABEL[current]}`} Icon={ArrowUpDown} minWidth={160} items={sortChoices} />
            )}
            <GatedAction allowed={canWrite} reason={writeReason}>
              <IconButton size="sm" Icon={Plus} title="Add an item" onClick={() => { if (canWrite) setPicking(true) }} />
            </GatedAction>
          </>
        )}
      >
        {live.length === 0 ? (
          <p className="rb-rel-empty">{`No items yet. Add the ${kindsInWords(pickerKinds(ctx, live))} this task is about.`}</p>
        ) : byKind ? kinds.map(g => {
          const words = g.type == null ? KIND_LABEL_PLURAL[g.kind] : `${KIND_LABEL_PLURAL.asset} · ${assetTypeLabel(g.type)}`
          return (
            <div key={g.key} className="rb-rel-kind" role="group" aria-label={words}>
              <span className="rb-rel-kind-label" aria-hidden="true">{words}</span>
              {g.items.map(itemRow)}
            </div>
          )
        }) : shown.map(itemRow)}
      </RelSection>

      {picking && (
        <TaskItemPickerOverlay ctx={ctx} items={live} lookup={lookup}
          onPick={pick} onClose={() => setPicking(false)} />
      )}

      {lastOne && createPortal(
        <Dialog
          width="confirm"
          title="Remove the last item"
          onClose={() => setLastOne(null)}
          footer={(
            <>
              <Button autoFocus onClick={() => setLastOne(null)}>Cancel</Button>
              <Button variant="danger" onClick={() => { const it = lastOne; setLastOne(null); quiet(ctx?.removeTaskItem?.(it.id)) }}>
                Remove
              </Button>
            </>
          )}
        >
          <p className="rb-rel-confirm">
            {`Remove “${lastName}”? It is this task's only item: the Timeline and the Budget will show the task under no asset, scene or shot until you add one.`}
          </p>
        </Dialog>,
        document.body,
      )}
    </div>
  )
}

// The kinds a project's picker offers: assets always; scenes and shots, levels
// and experiences where the project turns them on (the window's old pickers'
// rule) or the task already names one. VW1b (2026-10-17): the Tasks table's
// item columns and its Group menu read the same rule over every task's items
// (`items` is any list of `{ entity_type }`), so a column is there exactly
// when the window would offer its kind.
export function pickerKinds(ctx, items) {
  const p = ctx?.project
  const has = (kind) => items.some(i => i.entity_type === kind)
  return ITEM_KINDS.filter(kind => {
    if (kind === 'asset') return true
    if (kind === 'scene' || kind === 'shot') return !!p?.scenes_enabled || has(kind)
    if (kind === 'level') return !!p?.levels_enabled || has(kind)
    return !!p?.experiences_enabled || has(kind)
  })
}

// ── What the window's picker and the Tasks table's item cells share ──────────
// VW1b (2026-10-17; the design's §4.6, step 0 review finding 9): the window's
// picker adds (every kind, a row the task names not offered); the cell's
// picker ticks (one kind, every row, the task's ticked). They share these,
// so neither forks the other: whether "Show all lists" adds anything, each
// kind's rows (the ACTIVE shot list's scenes and shots unless all lists are
// shown, D10, and any row in `keep` whatever its list), the search's match,
// and the lookup's words for a row.

/** Whether "Show all lists" has scenes or shots to add (another list holds some). */
export function itemPickerScopeOn(ctx) {
  const scenes = ctx?.scenes || []
  const shots = ctx?.shots || []
  return otherListRows({ active: scenes, all: ctx?.allScenes || scenes })
    || otherListRows({ active: shots, all: ctx?.allShots || shots })
}

/** A row's words in the pickers: the lookup's (a shot "Scene › Shot"). */
function offerName(lookup, kind, row) {
  return lookup?.nameOf(kind, row.id) || row.name || `Untitled ${kind}`
}

// What tells two rows apart when their names are the same (her Q10: "two
// assets with the same name show their type and phase"): an asset's type and
// phase; a scene's number; a shot's number (its scene is already in its
// name). Nothing for a level or an experience.
function tellApart(kind, row, phaseById) {
  if (kind === 'asset') {
    const phase = row.phase_id ? phaseById.get(row.phase_id)?.name : null
    return [assetTypeLabel(row.type), phase || 'No phase'].join(' · ')
  }
  if (kind === 'scene' && row.scene_number != null && row.scene_number !== '') return `Scene ${row.scene_number}`
  if (kind === 'shot' && row.shot_number != null && row.shot_number !== '') return `Shot ${row.shot_number}`
  return null
}

/**
 * The rows a picker offers for one kind, in the project's order, matched by
 * the search (`query`, any case), each `{ row, name, apart }`: `apart` says
 * what tells it from another row of the same name, null when its name is its
 * own.
 */
export function itemPickerOffers(ctx, kind, { lookup, showAll = false, keep = [], query = '' } = {}) {
  const scenes = ctx?.scenes || []
  const shots = ctx?.shots || []
  const rows = {
    asset: () => ctx?.assets || [],
    scene: () => pickerRows({ active: scenes, all: ctx?.allScenes || scenes, showAll, keep }),
    shot: () => pickerRows({ active: shots, all: ctx?.allShots || shots, showAll, keep }),
    level: () => ctx?.levels || [],
    experience: () => ctx?.experiences || [],
  }[kind]?.() || []
  const named = rows.filter(r => r && r.id != null).map(r => ({ row: r, name: offerName(lookup, kind, r) }))
  const seen = new Map()
  for (const o of named) {
    const k = o.name.toLowerCase()
    seen.set(k, (seen.get(k) || 0) + 1)
  }
  const phaseById = new Map((ctx?.phases || []).map(p => [p.id, p]))
  const q = String(query || '').trim().toLowerCase()
  return named
    .filter(o => !q || o.name.toLowerCase().includes(q))
    .map(o => ({ ...o, apart: seen.get(o.name.toLowerCase()) > 1 ? tellApart(kind, o.row, phaseById) : null }))
}

// AssetPickerOverlay's shell, over the same column, for all five kinds: one
// search, then a group per kind, each row an add. A row the task already
// names is not offered. Scenes and shots are the ACTIVE shot list's (D10),
// with "Show all lists" for the rest, as the window's old pickers were.
// VW1m (2026-10-16): a row's words are the model's lookup's, as the table's.
// VW1b: its rows, scope and match are the shared ones above.
function TaskItemPickerOverlay({ ctx, items, lookup, onPick, onClose }) {
  const [search, setSearch] = useState('')
  const [showAllLists, setShowAllLists] = useState(false)
  useFocusBackOnClose()
  const kinds = pickerKinds(ctx, items)
  const scopeOn = kinds.includes('scene') && itemPickerScopeOn(ctx)
  const taken = new Set(items.map(i => `${i.entity_type}:${i.entity_id}`))
  const q = search.trim().toLowerCase()
  const groups = kinds.map(kind => ({
    kind,
    offers: itemPickerOffers(ctx, kind, { lookup, showAll: showAllLists, query: search })
      .filter(o => !taken.has(`${kind}:${o.row.id}`)),
  })).filter(g => g.offers.length > 0)
  const total = groups.reduce((n, g) => n + g.offers.length, 0)

  return (
    <div className="rb-rel-pick rb-rel-items-pick" onKeyDown={markOwnEscape}>
      <div className="rb-rel-pick-head">
        <span className="rb-rel-pick-title">Add an item</span>
        <IconButton size="sm" Icon={X} title="Close" onClick={onClose} />
      </div>
      <PickerSearch value={search} onChange={setSearch}
        placeholder={`Search ${kinds.map(k => KIND_LABEL_PLURAL[k].toLowerCase()).join(', ')}…`}
        label="Search the project's items" />
      {scopeOn && (
        <div className="rb-rel-pick-scope">
          <Switch checked={showAllLists} onChange={setShowAllLists} label="Show all lists" />
        </div>
      )}
      <div className="rb-rel-pick-list">
        {total === 0 ? (
          <EmptyState compact title={q ? 'No matches' : 'Everything here is already an item'} />
        ) : groups.map(g => {
          const Glyph = ITEM_GLYPH[g.kind]
          return (
            <div key={g.kind} className="rb-rel-kind" role="group" aria-label={KIND_LABEL_PLURAL[g.kind]}>
              <span className="rb-rel-kind-label" aria-hidden="true">
                {`${KIND_LABEL_PLURAL[g.kind]} (${g.offers.length})`}
              </span>
              {g.offers.map(({ row, name }) => (
                <button key={row.id} type="button" className="rb-rel-pick-row"
                  title={`Add ${name}`} aria-label={`Add ${name}`} onClick={() => onPick(g.kind, row.id)}>
                  <Glyph aria-hidden="true" className="rb-rel-glyph" />
                  <StatusDot status={row.status || 'not_started'} />
                  <span className="rb-rel-name">{name}</span>
                  <Plus aria-hidden="true" className="rb-rel-pick-add" />
                </button>
              ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}
