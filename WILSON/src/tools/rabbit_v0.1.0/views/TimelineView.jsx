// ============================================================
// RABBIT — TimelineView (Notion-style two-panel timeline)
// ============================================================
//
// Layout:
//
//   ┌────────────────────────────────────────────────────────┐
//   │ Header strip                                            │
//   ├────────────────────────────────────────────────────────┤
//   │ Summary band                                            │
//   ├────────────────────────────────────────────────────────┤
//   │ ▼ OVERVIEW — month/year axis, project ± years           │
//   │   ╔═════ visible window frame (drag to scroll) ═════╗  │
//   │   ║ phase / task bars (compressed)                   ║  │
//   │   ╚═══════════════════════════════════════════════════╝  │
//   ├────────────────────────────────────────────────────────┤
//   │ ▼ DETAIL — day/week axis, zoomed gantt                  │
//   │   Phase / Task labels           │ axis + bars            │
//   │   …                              │ ▓▓▓▓▓                  │
//   └────────────────────────────────────────────────────────┘
//
// Notion-isms baked in:
//
//   • Two synchronized panes — overview is the "navigator",
//     detail is the zoomed gantt.
//   • Drag the frame on the overview to scroll the detail.
//   • Drag empty space on either pane to draw a new task.
//   • Drag a bar body to move it; drag a bar edge to squash
//     or stretch (resize) it.
//   • Phases are temporal containers with their own bar — the
//     same drag affordances apply.
//
// Hierarchy / grouping:
//
//   • Phases are ALWAYS rendered as group headers, even with
//     no children, so the user can see what they just created.
//   • A task can attach to a phase directly (phase_id). VW1m
//     (2026-10-16): one with no phase of its own sits in the
//     phase all its assets share, else under Unphased
//     (phaseOfTask, below).
//   • Orphan tasks (no asset, no phase) get an "Orphan tasks"
//     bucket at the bottom.
//
// Data model adds (round-trip through the generic sub-entity
// upsert routes — no schema migration needed):
//
//   • phase.start_date / phase.end_date  (ISO YYYY-MM-DD)
//   • task.phase_id                      (uuid, optional)

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback, forwardRef } from 'react'
import {
  CalendarDays, Layers, Boxes, ListChecks,
  AlertTriangle, Plus, X, Trash2, Save, ChevronLeft, ChevronRight, ChevronDown,
  Settings as SettingsIcon, HelpCircle, Lock, Unlock, Crosshair,
  Undo2, Redo2, Maximize2, Upload, Download, Check,
  Users, Film, Gamepad2, Sparkles, Diamond,
} from 'lucide-react'
import { useRabbit } from '../state/RabbitProvider'
// Session 23: useRosterMembers, NOT useTeamMembers. useTeamMembers early-returns
// when `adapter.listTeamMembers` is missing, and that method exists ONLY on
// localServerAdapter — so in cloud mode it silently yielded an empty roster and
// the "Assigned to" dropdown here could never be populated. useRosterMembers is
// the adapter-agnostic one: workspace_directory() in supabase mode, the legacy
// registry in local_server. Same `{ members }` shape, so this is a drop-in.
import { useRosterMembers } from '../../../components/TeamMembers/useRosterMembers'
// Session 29 — this view had NO permission gate of any kind. It was the only
// task-creating surface in R.A.B.B.I.T. without one, so a reviewer (or anyone
// with no seat on a staffed project) was offered a dozen ways to create a task
// and got `new row violates row-level security policy for table "tasks"` back.
// useProjectAccess assembles the gate context — including `ready`, which must
// never be omitted; see its header.
import { useProjectAccess } from '../state/useProjectAccess'
import { usePermissions } from '../../../permissions/usePermissions'
import { canWorkOnTask, taskWorkDeniedReason } from '../../../permissions/projectRoleMatrix'
import GatedAction from '../../../permissions/GatedAction'
import FileManager from '../components/FileManager'
import TaskDetailPopup from '../components/TaskDetailPopup'
// Post-overhaul S3c, step 1: the undo keys' "is the settings drawer in front
// of me?" (the Bins and Scenes keys ask it too), and which shot list a linked
// scene or shot is in (D10's tooltip, Audrey's "clearly indicate").
import { drawerOnScreen, visibleDialogCount } from './bins/binUi'
// Post-overhaul S5b (constraint 9): Remove from this version, or Delete.
import { removalQuestion } from '../state/versionWords'
// Post-overhaul S5d: bid versions on the Timeline, past the money gate only —
// the version bar and its rates (TimelineVersions.jsx), the questions' one
// host (S5c's, mounted here with the Timeline's own `ask`), and what a
// version VIEWED read-only draws (timelineVersionView.js).
import { TimelineVersionBar, VersionRates, sameRates } from './TimelineVersions'
import VersionQuestions from './budget/VersionQuestions'
import { versionView } from './timelineVersionView'
import { selectCriticalPath } from '../state/selectors'
import { useHomeIndex } from './scenes/LinkHome'
// Audrey's rule of 2026-10-02: a task linked outside the active list reads
// as not assigned in group-by-scene, never dropped, and says where it points.
import { activeIdsOf, linksInActive, NO_SCENE_GROUP } from './scenes/linkHomes'
// VW1m (2026-10-16), Audrey: "lets not have main asset be a thing ... make
// the grouping a group in the timeline as well". A task's items are read one
// way (buildItemLookup), and grouped by asset, scene, shot, level or
// experience a task sits in the row of its combination of them.
import { ITEM_KINDS, KIND_FIELD, NO_KIND_LABEL, buildItemLookup, itemsOfTask, tasksAbout } from '../state/taskItemsModel'
// VW1d (2026-10-25): the project's groupings as rows (design §4.11).
import { isGroupingLive } from '../state/tableViewsModel'
// Track A bundle A2 (2026-09-06): Phase 7's predecessor warning on the phase
// editor (ruling 9), and the confirm before a dependency re-wire (ruling 7).
import { useDependencyStatusGuard } from '../components/DependencyStatusGuard'
import DependencyRewireModal from '../components/DependencyRewireModal'
import MilestoneTrashModal from '../components/MilestoneTrashModal'
import { resolveRewireDrop, describeRewire } from './dependencyRewire'
import { RABBIT_HELP_SIDEBAR_ITEMS, RabbitHelpContent } from '../rabbitHelpContent.jsx'
import TaskTemplateManager from '../../../components/TaskTemplates/TaskTemplateManager'
import {
  RABBIT_SCHEDULER_PROMPT,
  RABBIT_TASK_RECOMMENDER_PROMPT,
  RABBIT_PHASE_GENERATOR_PROMPT,
} from '../prompts.js'
import {
  loadHolidays, saveHolidays,
  parseHolidayCSV, exportHolidayCSV,
  countWorkingDays,
} from '../holidays.js'
// UI overhaul B3: every state this file used to decide inline (hover, drop
// target, selected, locked, dragging, a bar's tone) is a named variant there.
import './rabbitTimeline.css'
// UI overhaul B3 (Q22, the minimap as a priority): the minimap's rows, axis,
// span readout and snap marks, computed and tested outside this file.
// Post-overhaul S5p (P1-32b): the gantt's one weekend mask and its one
// x ↔ day pair (weekendMask, dayAtX, xAtDay, visibleDayRange), which the pane
// draws with and every conversion of the gantt's scroll reads with.
import { minimapLayout, minimapTicks, spanLabel, snapLeft, offWindow, estimateWidth, buildAxisTicks, isMonthStartShown, dayIndexAtX, weekendMask, dayAtX, xAtDay, visibleDayRange } from './timelineMinimap.js'
// Post-overhaul S1 (rulings B3–B5): every stored date is read as the LOCAL
// day it names and written as local y-m-d, through the one shared helper.
import { parseIsoDate, toIsoDate } from '../dates.js'
// Post-overhaul S1 (ruling B7): the minimap's window animates for one
// response duration after the gantt's zoom changes.
import { DURATION } from '../../../ui/tokens.js'
import { IconButton } from '../../../ui/IconButton'
import { Button } from '../../../ui/Button'
import { Toolbar } from '../../../ui/Toolbar'
import { Tabs } from '../../../ui/Tabs'
import { Stat } from '../../../ui/Stat'
import { Dialog } from '../../../ui/Dialog'
import { Drawer } from '../../../ui/Drawer'
import { Switch } from '../../../ui/Switch'
import { EmptyState } from '../../../ui/EmptyState'
import { Card } from '../../../ui/Card'

// ─── Constants ──────────────────────────────────────────────

// Detail-pane zoom levels. Day view is the most zoomed-in: cells
// are large enough to read individual day numbers and weekends.
const ZOOM_LEVELS = [
  { id: 'day',     label: 'Day',     dayPx: 56,  axisFormat: 'day'     },
  { id: 'week',    label: 'Week',    dayPx: 22,  axisFormat: 'week'    },
  { id: 'month',   label: 'Month',   dayPx: 8,   axisFormat: 'month'   },
  { id: 'quarter', label: 'Quarter', dayPx: 4,   axisFormat: 'quarter' },
]

// Per-zoom row heights — day view gets a taller row so each
// cell has space for the day number and a comfortable bar.
const ROW_PX_BY_ZOOM = {
  day:     56,
  week:    34,
  month:   30,
  quarter: 28,
}

const DEFAULT_ROW_PX  = 30
const HEADER_PX        = 44
const LABEL_W          = 240
// The minimap: a 24px axis, a body sized by minimapLayout() (124px, the old
// fixed body, up to five phases; taller past that so no phase is ever cut,
// timelineMinimap.js), a 10px scrollbar and 2px of border: 160px at rest.
const OVERVIEW_HEADER  = 24
const OVERVIEW_SCROLLBAR_H = 10                   // infinite-wrap horizontal scrollbar
const OVERVIEW_ROW_PX       = 14                  // legacy fallback / OverviewBar baseline
const EDGE_GRAB_PX     = 6
const MIN_DRAG_PX      = 4

// Overview is permanently locked to a weeks-or-larger view.
// Smallest granularity = "week"; the user is never allowed to
// zoom the minimap into per-day mode.
const OVERVIEW_ZOOM = ZOOM_LEVELS.find(z => z.id === 'week') || ZOOM_LEVELS[1]

const TODAY = startOfDay(new Date())

// Settings persistence key — survives reload, scoped to RABBIT.
const RABBIT_SETTINGS_KEY = 'rabbit-timeline-settings-v1'

// ── Project type template defaults ──
// Each project type maps to which database modules should be
// toggled on by default when creating a new project of that type.
// Users can edit these defaults in the RABBIT system settings panel.
const PROJECT_TYPE_LIST = [
  'commercial', 'film', 'series', 'music_video', 'branded_content',
  'social', 'animation', 'documentary', 'video_game', 'interactive_experience', 'experiential_activation', 'other',
]

export const DEFAULT_PROJECT_TYPE_TEMPLATES = {
  commercial:               { scenes_enabled: true,  levels_enabled: false, experiences_enabled: false, uses_realtime_engine: false },
  film:                     { scenes_enabled: true,  levels_enabled: false, experiences_enabled: false, uses_realtime_engine: false },
  series:                   { scenes_enabled: true,  levels_enabled: false, experiences_enabled: false, uses_realtime_engine: false },
  music_video:              { scenes_enabled: true,  levels_enabled: false, experiences_enabled: false, uses_realtime_engine: false },
  branded_content:          { scenes_enabled: false, levels_enabled: false, experiences_enabled: true,  uses_realtime_engine: false },
  social:                   { scenes_enabled: false, levels_enabled: false, experiences_enabled: false, uses_realtime_engine: false },
  animation:                { scenes_enabled: true,  levels_enabled: false, experiences_enabled: false, uses_realtime_engine: false },
  documentary:              { scenes_enabled: true,  levels_enabled: false, experiences_enabled: false, uses_realtime_engine: false },
  video_game:               { scenes_enabled: false, levels_enabled: true,  experiences_enabled: false, uses_realtime_engine: true  },
  interactive_experience:   { scenes_enabled: false, levels_enabled: true,  experiences_enabled: true,  uses_realtime_engine: true  },
  experiential_activation:  { scenes_enabled: false, levels_enabled: false, experiences_enabled: true,  uses_realtime_engine: false },
  other:                    { scenes_enabled: false, levels_enabled: false, experiences_enabled: false, uses_realtime_engine: false },
}

const DEFAULT_SETTINGS = {
  showWeekends: true,
  sortOrder:    'asc',  // 'asc' = earliest first (default), 'desc' = latest first
  groupBy:      'phase',
  projectTypeTemplates: DEFAULT_PROJECT_TYPE_TEMPLATES,
}

export function loadRabbitSettings() {
  try {
    const raw = localStorage.getItem(RABBIT_SETTINGS_KEY)
    if (!raw) return { ...DEFAULT_SETTINGS }
    const parsed = JSON.parse(raw)
    return { ...DEFAULT_SETTINGS, ...parsed }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}
export function saveRabbitSettings(s) {
  try { localStorage.setItem(RABBIT_SETTINGS_KEY, JSON.stringify(s)) } catch {}
}

// ============================================================
// TimelineView
// ============================================================

// While a bid version is VIEWED every write affordance stands down (F2:
// "viewing a version is read-only") and says why in these words: the
// toolbar's create buttons (GatedAction), every bar, row and drop zone.
const VIEWING_READ_ONLY = 'Viewing a bid version is read-only: Current goes back to the live schedule.'
// While a bid version step runs the Timeline takes no change (S5d review
// round 1, R1-02): a drag made then joined the step's undo entry, or was taken
// back by its "Stopped part way" toast. Round 2 (R2-01, R2-05): the step is
// the provider's `versionStep` — any step, started anywhere, however this view
// was mounted — and it stops holding the Timeline once it has stalled.
const VERSION_STEP_RUNNING = 'A bid version step is still running: the Timeline takes changes again when it ends.'
const NO_RATES = {}

export default function TimelineView({ settings, patchSettings, holidays, pageActive = false, canSeeMoney = false }) {
  const ctx = useRabbit()
  const project = ctx?.project
  // The LIVE rows. While a bid version is viewed (S5d, below) the gantt draws
  // the version's own phases, tasks, key dates and arrows instead, through the
  // same names from there on (`phases`, `tasks`, `dependencies`, `milestones`).
  const livePhases = ctx?.phases || []
  const assets = ctx?.assets || []
  const liveTasks  = ctx?.tasks  || []
  const liveDependencies = ctx?.dependencies || []
  const scenes      = ctx?.scenes || []
  const shots       = ctx?.shots || []
  const levels      = ctx?.levels || []
  const experiences = ctx?.experiences || []
  const liveMilestones  = ctx?.milestones || []
  const teamAssignments = ctx?.teamAssignments || []

  const tm = useRosterMembers()

  // ── Write gate (Session 29) ───────────────────────────────
  // Mirrors ProjectTasksView.jsx:211-219 exactly — same action, same four
  // fields. The DB is the authority (`tasks_insert` requires
  // can_write_project(project_id), 0013); this exists so the user is TOLD
  // rather than refused in Postgres' words.
  //
  // 🚨 canWrite is threaded into every sub-pane rather than each one deriving
  // its own. The Timeline has ~12 create affordances funnelling through
  // openNewTask, and gating only the funnel would leave all twelve visible and
  // inert — which is precisely the S23 "the button does nothing" defect. The
  // funnel and the affordances move together.
  //
  // Post-overhaul S5d: and while a bid version is VIEWED, canWrite is false
  // for every pane (F2: viewing is read-only — no drag, no create, no inline
  // edit, no delete), with the reason in the words above. The project's own
  // gate is `projectCanWrite`; the read-only strip below says IT, not the view.
  const { canWrite: projectCanWrite, writeReason: projectWriteReason, gateCtx } = useProjectAccess()
  // Build 6 (0150/0151): the signed-in person, for the task editor's
  // per-task gate (canWorkOnTask, below the editor's state).
  const { userId: permsUserId } = usePermissions()
  const userId = ctx?.authUserId || permsUserId || null

  // ── Viewing a bid version (post-overhaul S5d, step 2) ─────────────────────
  // F2's first sentence: "viewing a version is read-only". Choosing a version
  // in the version bar that is not the OPEN one shows THAT version's schedule
  // from its snapshot — nothing written, nothing set aside or brought back —
  // through the same props and memos as the live rows (`schedule` →
  // `overviewSpan`): a span move the re-anchoring keeps, never a remount
  // (S5p's rule: a remount starts a new anchor and the first-mount centring
  // throws the gantt back to today). Only past the money gate (F10). It is a
  // look, not a state: leaving the tab unmounts the view and Current comes
  // back. The open version IS what Current shows; under a lock nothing is
  // viewed (F9: the control is greyed); a version gone, opened (Edit this
  // version), locked or out of reach ends the look in the render it happens.
  const [viewedId, setViewedId] = useState(null)
  const openVersionId = project?.open_budget_version_id || null
  const budgetLocked = project?.budget_active === true
  const viewedVersion = canSeeMoney && viewedId && !budgetLocked && viewedId !== openVersionId
    ? ((ctx?.budgetVersions || []).find(v => v.id === viewedId) || null)
    : null
  const setAsideTasks = ctx?.setAsideTasks
  const setAsideDependencies = ctx?.setAsideDependencies
  const view = useMemo(
    () => (viewedVersion ? versionView(viewedVersion, { tasks: liveTasks, setAsideTasks, dependencies: liveDependencies, setAsideDependencies }) : null),
    [viewedVersion, liveTasks, setAsideTasks, liveDependencies, setAsideDependencies]
  )
  if (viewedId && !view) setViewedId(null)
  const viewing = !!view
  const phases = view ? view.phases : livePhases
  const tasks = view ? view.tasks : liveTasks
  const dependencies = view ? view.dependencies : liveDependencies
  const milestones = view ? view.milestones : liveMilestones
  const versionStepRunning = ctx?.versionStep === 'running'
  const canWrite = projectCanWrite && !viewing && !versionStepRunning
  const writeReason = viewing ? VIEWING_READ_ONLY : (versionStepRunning ? VERSION_STEP_RUNNING : projectWriteReason)
  // Build 6 (0150/0151): a task's BAR follows that task's own gate. A
  // reviewer may move and resize their own task (its dates are its fields:
  // tasks_update's own-task arm), so its bar drags for them on both charts,
  // and grouped by phase it drops on another phase's row (its phase_id, one
  // of its fields: DetailPane's canDropTask); its dependency grip, a drop on
  // an item's row (its items) and widening its phase stay canWrite, as every
  // phase bar and every other control does. Both stand down while a bid
  // version is viewed or a step runs, as canWrite does.
  const taskMove = useMemo(() => ({
    canMove: (task) => canWrite || (!viewing && !versionStepRunning && !!task && canWorkOnTask(gateCtx, task, userId)),
    reasonFor: (task) => (canWrite ? null
      : viewing ? VIEWING_READ_ONLY
      : versionStepRunning ? VERSION_STEP_RUNNING
      : taskWorkDeniedReason(gateCtx, task, userId)),
  }), [canWrite, viewing, versionStepRunning, gateCtx, userId])

  // ── Dependency-write failures (Phase 2 of the 2026-08-10 build pass) ──────
  // Audrey, 2026-08-10: "i was able to grab the line from the dependency task
  // but i could not attach it to another this is crucial to work."
  //
  // The three dependency gestures used to end in `.catch(() => {})`. The write
  // was rejected by PostgREST, optimistic() rolled the arrow back, and the user
  // saw a line appear and vanish with no explanation — the same "it just
  // stopped working" shape the read-only strip below was written to prevent.
  //
  // 🚨 DELETING THE CATCH IS NOT ENOUGH ON ITS OWN. optimistic() does call
  // setError and rethrow, and `error` IS exposed on the Rabbit context — but
  // nothing in the repo reads it. Dropping the catch would convert a silent
  // failure into an unhandled promise rejection: still silent. The handler has
  // to be local, which is also the only mutation-failure idiom this tool has
  // (TaskEditor.handleSave below, NewTaskPopup, ProjectAssetsView).
  const [depError, setDepError] = useState(null)

  // unwrap() throws `new Error('[supabase] ' + message)` and DROPS .code, so a
  // schema mismatch and an RLS refusal are indistinguishable here. The raw text
  // is internal vocabulary — "Could not find the 'kind' column of
  // 'task_dependencies' in the schema cache" — so it goes in the tooltip and a
  // plain sentence goes on the strip.
  //
  // The three call sites use `.then(undefined, onErr)` rather than `.catch`: a
  // two-argument then handles a rejection of the mutation ONLY, so a throw
  // inside a success path stays visible instead of being swallowed the way a
  // trailing .catch would swallow it. That is the same mistake, one link
  // further down the chain.
  //
  // 🚨 AND THERE IS DELIBERATELY NO setDepError(null) ON SUCCESS. The rewire
  // gesture (beginDependencyRewire) fires onUnlinkDependency and then
  // onLinkTasks/onLinkPhases without awaiting either, so the two settle in
  // network order. Clearing on success meant a slow-but-successful UNLINK could
  // land after a failed LINK and wipe its message — leaving the user with the
  // original arrow genuinely deleted, no new arrow, and nothing on screen
  // saying so. That is the silent failure this whole block exists to remove,
  // reintroduced as a race. The banner is dismissible and any later failure
  // replaces it, so letting it persist costs nothing; clearing it can cost the
  // user a dependency.
  //
  // R1 (2026-10-27): the rewire is ONE awaited call now (the provider's
  // rewireDependency), so that race is gone; the rule stays, at no cost. A
  // refused link puts the old link back, so "the change was not saved" stays
  // true — unless the put-back was refused too (`oldLinkLost`), and then the
  // strip says the old link is gone.
  const onDependencyError = useCallback((action) => (err) => {
    setDepError({
      message: err?.oldLinkLost
        ? `Could not ${action}, and the old link could not be put back: it was removed.`
        : `Could not ${action}. The change was not saved.`,
      detail:  err?.message || String(err),
    })
  }, [])

  const [zoomId, setZoomId] = useState('week')
  const zoom = ZOOM_LEVELS.find(z => z.id === zoomId) || ZOOM_LEVELS[1]
  const DAY_PX = zoom.dayPx
  const ROW_PX = ROW_PX_BY_ZOOM[zoomId] || DEFAULT_ROW_PX

  // ── collapsed phases (persisted) ─────────────────────────
  // Stored as a localStorage-backed Set of phase ids. This is
  // kept independent from the phase record so it doesn't depend
  // on the backend persisting a `collapsed` field — click the
  // chevron and the next render sees the collapse immediately.
  const COLLAPSE_KEY = 'rabbit-collapsed-phases-v1'
  const [collapsedPhaseIds, setCollapsedPhaseIds] = useState(() => {
    try {
      const raw = localStorage.getItem(COLLAPSE_KEY)
      if (raw) return new Set(JSON.parse(raw))
    } catch {}
    return new Set()
  })
  const toggleCollapsed = useCallback((phaseId) => {
    if (!phaseId) return
    setCollapsedPhaseIds(prev => {
      const next = new Set(prev)
      if (next.has(phaseId)) next.delete(phaseId)
      else next.add(phaseId)
      try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...next])) } catch {}
      return next
    })
  }, [])

  // ── group-by mode ─────────────────────────────────────────
  const [groupBy, setGroupBy] = useState(settings.groupBy || 'phase')
  const handleGroupByChange = useCallback((mode) => {
    setGroupBy(mode)
    // Don't persist into settings — it's a per-session view toggle
  }, [])

  // ── Undo / redo keyboard shortcuts ──────────────────────
  // Ctrl+Z (Cmd+Z on mac) → undo, Ctrl+Shift+Z / Ctrl+Y → redo.
  // Skipped while the user is typing inside an input / textarea /
  // contenteditable so the editor modal still gets normal text undo.
  //
  // 🚨 S4a-07 (post-overhaul S3c, step 1): every page stays mounted and this
  // listens on the WINDOW, so from another page Ctrl+Z undid R.A.B.B.I.T.'s
  // last edit (measured by S4a: a task renamed on the Timeline came back from
  // D.O.G.). It acts only while R.A.B.B.I.T. is the page on screen
  // (`pageActive`, Rabbit.jsx's `currentPage === 'rabbit'`, as Scenes and
  // Bins take it), and stands down under the settings drawer, which is not on
  // the kit's overlay stack (S4a trap 10), and under any kit question at the
  // confirm width, as the Budget's keys do. The page's own popups keep the
  // keys, as they always did (C1) — and only those: review round 1 (R1-05)
  // measured R.A.B.B.I.T.'s Help (a reading-width Dialog) over the Timeline
  // and a Ctrl+Z pressed in it undoing a task's priority underneath. A kit
  // Dialog on screen beyond the page's own (`ownDialogsRef`, set below where
  // they are) stands the keys down.
  //
  // Post-overhaul S5d: and while a bid version is VIEWED (by the view state —
  // the version bar is no dialog, so ownDialogsRef cannot see it): the undo
  // stack is the live schedule's, which is not on screen, and an Undo there
  // would change rows the person is not looking at. The key is left alone,
  // not cancelled, as off the page. And while a bid version step runs
  // (review round 1, R1-02; the provider's versionStep since round 2): an Undo
  // then would take back the step, not the edit before it.
  const pageActiveRef = useRef(pageActive)
  pageActiveRef.current = pageActive
  const standDownRef = useRef(false)
  standDownRef.current = viewing || versionStepRunning
  const ownDialogsRef = useRef(0)
  useEffect(() => {
    function onKey(e) {
      if (!pageActiveRef.current) return
      if (standDownRef.current) return
      if (drawerOnScreen() || document.querySelector('.ui-dialog[data-width="confirm"]') !== null) return
      if (visibleDialogCount() > ownDialogsRef.current) return
      const t = e.target
      if (t && typeof t.closest === 'function' && t.closest('.ui-drawer')) return
      const tag = t?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable) return
      const mod = e.ctrlKey || e.metaKey
      if (!mod) return
      const k = (e.key || '').toLowerCase()
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault()
        ctx?.undo?.()
      } else if ((k === 'z' && e.shiftKey) || (k === 'y' && !e.shiftKey)) {
        e.preventDefault()
        ctx?.redo?.()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [ctx])

  // Day-grain showWeekends switch only matters at day zoom — at
  // larger zooms the visible cells are weeks/months and weekends
  // can't be skipped meaningfully.
  const hideWeekends = !settings.showWeekends && zoomId === 'day'

  // ── editor ───────────────────────────────────────────────
  const [editor, setEditor] = useState(null)
  // Ruling 38's "Recently deleted" panel for key dates.
  const [trashOpen, setTrashOpen] = useState(false)
  const closeEditor = () => setEditor(null)
  // Build 6 (0150/0151): the editor on ONE existing task gates that task's
  // fields by canWorkOnTask (a reviewer's own task is theirs to change),
  // standing down as canWrite does while a bid version is viewed or a step
  // runs. Creating a task and deleting one stay canWrite (the entity gate).
  // (Existing tasks open the task window today, openEditTask below, so this
  // is the editor's own rule for the day one opens here.)
  const editorTask = editor?.mode === 'task' && editor.taskId
    ? (liveTasks.find(t => t.id === editor.taskId) || null)
    : null
  const canWorkEditorTask = !!editorTask && !viewing && !versionStepRunning
    && (projectCanWrite || canWorkOnTask(gateCtx, editorTask, userId))
  const editorTaskReason = !editorTask ? null
    : viewing ? VIEWING_READ_ONLY
    : versionStepRunning ? VERSION_STEP_RUNNING
    : projectCanWrite ? null
    : taskWorkDeniedReason(gateCtx, editorTask, userId)

  // Shared task-detail popup (same component used in Tasks tab)
  const [detailTaskId, setDetailTaskId] = useState(null)
  // Review round 2 (R2-02): the popup is on screen only while its task is.
  // One whose task a Ctrl+Z took back draws nothing (TaskDetailPopup), and
  // its id still counted as one of the page's own dialogs, so Help over the
  // page read as "no more than its own" and Ctrl+Z undid under it (S3b's
  // lesson in ScenesView: the page's own surfaces are the ones that RENDER).
  // Such an id is let go, so a Ctrl+Y that brings the task back does not
  // re-open the popup by itself. Post-overhaul S5d: the popup reads the LIVE
  // task, so it is never shown over a viewed bid version (whose rows carry
  // the same ids) — choosing a version closes it, by this same rule. Nor while
  // a bid version step runs (R1-02, R2-01): its fields write as they change,
  // and a change then joined the step's undo entry. A click then opens nothing.
  const detailTaskShown = !!detailTaskId && !viewing && !versionStepRunning && liveTasks.some(t => t.id === detailTaskId)
  useEffect(() => {
    if (detailTaskId && !detailTaskShown) setDetailTaskId(null)
  }, [detailTaskId, detailTaskShown])
  // The page's own kit Dialogs on screen: the undo keys act under these and
  // no others (R1-05). The task and phase editors are this page's own
  // hand-rolled surfaces, not kit Dialogs, and are not counted.
  ownDialogsRef.current = (trashOpen ? 1 : 0) + (detailTaskShown ? 1 : 0)

  // Session 29 — the three CREATE funnels refuse when the caller cannot write.
  //
  // 🚨 This alone would be the WRONG fix, and the brief for this session says so
  // in capitals: every affordance would stay visible and do nothing, which is
  // the S23 "the button does nothing" defect in a new place. It is here as the
  // second half of a pair — the affordances are greyed with a reason (see
  // DetailZoomToolbar, DetailPane's two drop-zone renderers, and the drag
  // handlers), and these guards catch anything that is ever added without one.
  //
  // Unlike the edit funnels below, these do not fall back to a read-only view:
  // a blank form nobody can save has nothing to read.
  //
  // VW1m (2026-10-16): the draft starts with what the row it came from gives
  // (prefillFromRow, below) and nothing else. It started with the project's
  // FIRST asset and FIRST phase whatever the row: emptyTaskDraft read
  // camelCase keys and every caller sent snake_case.
  const openNewTask = (prefill = {}) => {
    if (!canWrite) return
    setEditor({
      mode:   'task',
      taskId: null,
      draft:  emptyTaskDraft(prefill),
    })
  }
  const openNewPhase = (prefill = {}) => {
    if (!canWrite) return
    setEditor({
      mode:    'phase',
      phaseId: null,
      draft:   emptyPhaseDraft(prefill),
    })
  }
  const openNewMilestone = (prefill = {}) => {
    if (!canWrite) return
    setEditor({
      mode:        'milestone',
      milestoneId: null,
      draft:       emptyMilestoneDraft(prefill),
    })
  }
  const openEditMilestone = (ms) => setEditor({
    mode:        'milestone',
    milestoneId: ms.id,
    draft: {
      title:       ms.title || '',
      date:        toDateInputValue(ms.date),
      color:       ms.color || '#f59e0b',
      description: ms.description || '',
      phase_id:    ms.phase_id || '',
    },
  })
  // Existing tasks open the shared detail popup instead of the editor
  const openEditTask = (task) => setDetailTaskId(task.id)
  const openEditPhase = (phase) => setEditor({
    mode:    'phase',
    phaseId: phase.id,
    draft: {
      name:            phase.name || '',
      description:     phase.description || '',
      parent_phase_id: phase.parent_phase_id || '',
      start_date:      toDateInputValue(phase.start_date),
      end_date:        toDateInputValue(phase.end_date),
      status:          phase.status || 'not_started',
    },
  })
  const openEditAsset = (asset) => setEditor({
    mode:    'asset',
    assetId: asset.id,
    draft: {
      name:        asset.name || '',
      description: asset.description || '',
      phase_id:    asset.phase_id || '',
      start_date:  toDateInputValue(asset.start_date),
      due_date:    toDateInputValue(asset.due_date),
      status:      asset.status || 'not_started',
      type:        asset.type || '',
    },
  })

  // ── all milestones (user-created + synthetic project bounds) ──
  const allMilestones = useMemo(() => {
    const list = [...milestones]
    // Project start/end dates are always shown as milestones
    if (project?.start_date) {
      list.push({
        id: '__project_start__',
        title: 'Project Start',
        date: project.start_date,
        color: '#22c55e',
        isProjectBound: true,
      })
    }
    if (project?.end_date) {
      list.push({
        id: '__project_end__',
        title: 'Project End',
        date: project.end_date,
        color: '#ef4444',
        isProjectBound: true,
      })
    }
    return list
  }, [milestones, project?.start_date, project?.end_date])

  // ── derived data ─────────────────────────────────────────
  // Post-overhaul S5d: a viewed version's critical path is its own — its
  // tasks' bid days over the arrows between its rows (the selector the
  // provider runs on the live ones).
  const criticalSet = useMemo(() => {
    const path = view ? selectCriticalPath(view.tasks, view.dependencies) : (ctx?.selectCriticalPath?.() || [])
    return new Set(path)
  }, [ctx, view])

  // VW1m (2026-10-16): a task's items, read one way — its LIVE items (her
  // Q-N4: an item in the trash is hidden, back on restore), through the
  // model's lookup over every row the project shows. A viewed bid version
  // reads its own snapshot's items (versionTaskItems). `taskItemsAvailable`
  // is the provider's yes or no: where the backend keeps no items (and a
  // stand-in ctx that does not say), a task's single fields are its items.
  const taskItems = ctx?.taskItems
  const taskItemsOn = ctx?.taskItemsAvailable === true
  const allScenes = ctx?.allScenes || scenes
  const allShots = ctx?.allShots || shots
  const itemLookup = useMemo(
    () => buildItemLookup({
      items: view ? versionTaskItems(view) : taskItems,
      available: view ? true : taskItemsOn,
      assets, scenes: allScenes, shots: allShots, levels, experiences,
    }),
    [view, taskItems, taskItemsOn, assets, allScenes, allShots, levels, experiences]
  )
  // VW1m review round 1 (R1-3): while a version is viewed, its saved ids
  // (live or since gone), so a link to a row the project no longer has says
  // so in the task's tooltip again, as S5d made it; the live Timeline hands
  // none over.
  const savedIdsOf = useMemo(() => (view ? savedIdsReader(versionTaskItems(view)) : null), [view])

  const schedule = useMemo(
    () => buildSchedule({ phases, assets, tasks, dependencies, itemLookup }),
    [phases, assets, tasks, dependencies, itemLookup]
  )

  // Post-overhaul S3c: group-by-scene reads the ACTIVE list (D10). A task
  // linked to a scene or shot it does not hold reads as not assigned instead
  // of dropping out (Audrey's rule of 2026-10-02), and the provider's lookups
  // over every row say in its tooltip what it points at; every scene and
  // shot row says in its tooltip which list holds it.
  const sceneById = ctx?.sceneById
  const shotById = ctx?.shotById
  const homeOf = useHomeIndex(ctx)
  // VW1d (2026-10-25; design §4.11, step 0 review finding 8): the project's
  // groupings on the Tasks table (her Q-D2; Q-D4: "make the grouping a group
  // in the timeline as well. do not add a new group button in timeline view
  // though"), each with every item live (Q-N4), as rows even while empty.
  // The builders' one extra input, and this memo's. Not while a bid version
  // is viewed: its rows are its own snapshot's (S5d), and a grouping is the
  // live project's.
  const groupingsOf = ctx?.groupingsOf
  const taskGroupings = useMemo(() => {
    if (typeof groupingsOf !== 'function' || view) return null
    const out = {}
    for (const kind of ITEM_KINDS) {
      out[kind] = groupingsOf('tasks', kind).filter(g => isGroupingLive(g, itemLookup.isLive)).map(g => g.entity_ids.map(String))
    }
    return out
  }, [groupingsOf, itemLookup, view])
  const rows = useMemo(
    () => buildRowsByGrouping({
      groupBy, phases, assets, tasks, schedule,
      sortOrder: settings.sortOrder, collapsedSet: collapsedPhaseIds,
      teamAssignments, teamMembers: tm?.members || [],
      scenes, shots, levels, experiences,
      sceneById, shotById, homeOf, itemLookup, savedIdsOf, groupings: taskGroupings,
    }),
    [groupBy, phases, assets, tasks, schedule, settings.sortOrder, collapsedPhaseIds,
     teamAssignments, tm?.members, scenes, shots, levels, experiences, sceneById, shotById, homeOf, itemLookup, savedIdsOf, taskGroupings]
  )
  // VW1m (2026-10-16): each group's header row by the id its drop target,
  // its drop zone and its tasks' rows carry (phaseHint): what a drop on it
  // or a new task from it reads (its `items`, whether it only groups).
  const groupRowById = useMemo(() => {
    const m = new Map()
    for (const r of rows) if (r.kind === 'phase' && r.phase?.id != null) m.set(r.phase.id, r)
    return m
  }, [rows])

  // VW1m (2026-10-16): what a new task made from a row starts with (her
  // batch 14 note: "a new task made from a row starts with its items and
  // phase"). Grouped by phase, the row's phase; grouped by asset, scene,
  // shot, level or experience, the row's items (an item's row: that item; a
  // combination's: all of them; a No … row: none) and no phase; grouped by
  // team, neither. The row's id was passed as the new task's phase whatever
  // the grouping (an asset's id in phase_id, which the cloud refuses).
  const prefillFromRow = (rowId) => {
    if (groupBy === 'phase') return { phase_id: rowId && phases.some(p => p.id === rowId) ? rowId : '' }
    return { items: (rowId != null && groupRowById.get(rowId)?.items) || null }
  }

  // VW1m (2026-10-16): a task's stored item ids of a kind (every one, shown
  // or not), and the ones the Timeline does not show: an item not live (her
  // Q-N4: in the trash, hidden, back on restore) or, grouped by scene, a
  // scene or shot outside the active list (Audrey's rule of 2026-10-02: its
  // link kept). Where the backend keeps no items, the task's one field.
  const storedIdsOf = (taskId, kind) => {
    if (taskItemsOn) return itemsOfTask(taskItems, taskId, kind).map(i => i.entity_id)
    const v = liveTasks.find(t => t.id === taskId)?.[KIND_FIELD[kind]]
    return v == null || v === '' ? [] : [v]
  }
  const activeIds = { scene: new Set(scenes.map(s => s.id)), shot: new Set(shots.map(s => s.id)) }
  const notShownIdsOf = (taskId, kind) => (taskItemsOn
    ? storedIdsOf(taskId, kind).filter(id => !itemLookup.isLive(kind, id) || (activeIds[kind] && !activeIds[kind].has(id)))
    : [])

  // VW1m (2026-10-16): a task dropped on another row (its bar, or the grip
  // in the label column). Grouped by phase it takes that phase, as before.
  // Grouped by asset, scene, shot, level or experience it takes that row's
  // items, kind by kind, through the provider's one undoable verb (her
  // ruling: "dragging a bar onto a row gives the task that row's items"; a
  // No … row: none of the kind) — the items it has that the Timeline does
  // not show are kept. It wrote the row's id into phase_id. Grouped by team
  // there is nothing to take (the bar's drop changes its dates only), so the
  // pane is given no handler.
  // VW1m review round 2 (R2-2): a drop refused or failed says why, in this
  // tab's "Not saved" strip, as a dependency's failed write does. It was
  // swallowed: the provider's ctx.error is shown on the Scenes tab only.
  const onMoveError = (taskId) => (err) => {
    const why = err?.message || String(err)
    const title = liveTasks.find(t => t.id === taskId)?.title || 'Untitled task'
    setDepError({ message: `Could not move “${title}”: ${why}`, detail: why })
  }
  const moveTaskToRow = groupBy === 'team' ? undefined : (taskId, rowId) => {
    if (groupBy === 'phase') {
      ctx.updateTask(taskId, { phase_id: rowId || null }).then(undefined, onMoveError(taskId))
      return
    }
    const want = rowId != null ? groupRowById.get(rowId)?.items : null
    if (!want) return
    const same = (a, b) => a.length === b.length && a.every(id => b.some(x => String(x) === String(id)))
    const writes = []
    for (const [kind, ids] of Object.entries(want)) {
      const next = [...ids, ...notShownIdsOf(taskId, kind)]
      if (!same(next, storedIdsOf(taskId, kind))) writes.push([kind, next])
    }
    if (writes.length === 0) return
    // Review round 1 (R1-4): where the backend keeps no items (a cloud
    // before 0096) setTaskItemsOfKind refuses (requireTaskItemsOn), and a
    // task has one item of a kind at most, its own field: the drop writes
    // the fields, in one patch, as the Tasks table's drop does.
    if (!taskItemsOn) {
      ctx.updateTask(taskId, Object.fromEntries(writes.map(([kind, ids]) => [KIND_FIELD[kind], ids[0] ?? null]))).then(undefined, onMoveError(taskId))
      return
    }
    // Review round 2 (R2-3): every kind in ONE step queued whole
    // (ctx.setTaskItemsOfKinds). ctx.runBatch around the queued verb opened
    // the batch at the drop, before the step's turn came.
    Promise.resolve(ctx.setTaskItemsOfKinds(taskId, writes)).then(undefined, onMoveError(taskId))
  }
  // The group-by-scene header's read-only "Shot list: Title · vN" (D18; S5
  // owns any selector here).
  const activeListLabel = ctx?.activeShotList ? ctx.formatShotListLabel?.(ctx.activeShotList) || '' : ''

  const summary = useMemo(
    () => buildSummary({ phases, assets, tasks, schedule, criticalSet, holidays }),
    [phases, assets, tasks, schedule, criticalSet, holidays]
  )

  // Overview span: project min ‑ 6mo … project max + 18mo, with
  // a sane default when there's no content yet so the user has
  // something to draw on.
  const overviewSpan = useMemo(() => computeOverviewSpan(schedule), [schedule])

  // ── the gantt's weekend mask (post-overhaul S5p, P1-32b) ─────────────
  // With "Show weekends" off at Day zoom, Saturday and Sunday take no
  // column. The mask said so in DetailPane alone, and everything here turned
  // the gantt's scroll into days as `scrollLeft / DAY_PX` — so with weekends
  // hidden Week → Day moved the gantt from 14 Sep to 11 Dec 2026 (+88 days),
  // the minimap's window sat on 15 Sep – 6 Oct while the gantt showed
  // December, Today put 10 Dec at the left with today off screen, and the
  // switch kept the scroll's pixels instead of its date (measured in the app,
  // OUTSTANDING P1-32b). It lives here now: DetailPane draws with it, and the
  // six conversions below read with it through timelineMinimap.js's one pair,
  // dayAtX and its inverse xAtDay.
  const dayMask = useMemo(
    () => (hideWeekends ? weekendMask(overviewSpan.start, overviewSpan.days, DAY_PX) : null),
    [hideWeekends, overviewSpan.start, overviewSpan.days, DAY_PX]
  )
  const maskDays = dayMask ? dayMask.mask : null

  // ── detail-pane scroll wiring ────────────────────────────
  // We track where the detail container is scrolled + its measured
  // width so the overview frame can mirror what's visible.
  const detailRef = useRef(null)
  // The day at the gantt's left edge, from overviewSpan.start, as a day
  // POSITION: half a column into a Thursday is that Thursday + 0.5. Post-
  // overhaul S5p (P1-32b): it was the scroll in px, which means a day only in
  // the scale and the mask it was made in.
  const [detailStartDay, setDetailStartDay] = useState(0)
  const [detailViewportW, setDetailViewportW]   = useState(800)
  // The same day as of the last scroll event: the ANCHOR that a change of
  // scale, mask or span puts back. Post-overhaul S1 (review round 1): the
  // re-anchoring below must know where the gantt was from BEFORE a zoom or
  // span change, and the DOM's scroll cannot give it — by the time a layout
  // effect runs, a narrower chart (zooming out) has already clamped
  // `scrollLeft` to its new maximum, so the anchor day was wrong and the
  // gantt jumped (Week → Quarter moved the left edge from 15 Sep 2026 to
  // 16 May, measured). S5p records it as a DAY, so putting it back needs
  // neither the old scale nor the old mask.
  const anchorDayRef = useRef(0)
  // The scale and mask the gantt on screen is drawn with, for the scroll
  // listener below, which outlives renders. Written when a render COMMITS
  // (S5p review round 1, R1-03): a render that never commits — one a
  // transition or Suspense would interrupt, none here today — must not leave
  // the listener reading days in a scale or mask the DOM does not have. A
  // layout effect runs before the browser can send any scroll event, and
  // before the listener's own first read.
  const geometryRef = useRef({ dayPx: DAY_PX, mask: maskDays })
  useLayoutEffect(() => { geometryRef.current = { dayPx: DAY_PX, mask: maskDays } })

  // S1 review round 2: attached when the gantt EXISTS. With `[]` it ran
  // once, and a Timeline opened while the project was still loading (the
  // no-project return below renders no gantt) never listened — the scroll
  // state, and the re-anchoring's anchor, went stale for good.
  const hasProject = !!project
  useEffect(() => {
    const el = detailRef.current
    if (!el) return
    function onScroll() {
      const g = geometryRef.current
      anchorDayRef.current = dayAtX(el.scrollLeft, g.dayPx, g.mask)
      setDetailStartDay(anchorDayRef.current)
    }
    function onResize() { setDetailViewportW(el.clientWidth) }
    onResize()
    onScroll()
    el.addEventListener('scroll', onScroll)
    const ro = new ResizeObserver(onResize)
    ro.observe(el)
    return () => {
      el.removeEventListener('scroll', onScroll)
      ro.disconnect()
    }
  }, [hasProject])

  // First mount: scroll detail to today so the user lands on
  // something useful instead of the very start of the buffer.
  // S5p: today's x through the mask, like every conversion here.
  const didCenterOnTodayRef = useRef(false)
  useEffect(() => {
    if (didCenterOnTodayRef.current) return
    const el = detailRef.current
    if (!el) return
    const todayDays = daysBetween(overviewSpan.start, TODAY)
    el.scrollLeft = Math.max(0, xAtDay(todayDays, DAY_PX, maskDays) - 200)
    anchorDayRef.current = dayAtX(el.scrollLeft, DAY_PX, maskDays) // S1 review round 2: a scripted scroll is a scroll
    didCenterOnTodayRef.current = true
  }, [overviewSpan.start, DAY_PX, maskDays])

  // ── viewport stabilization ──────────────────────────────
  // When the user drags a task or phase, the schedule rebuilds and
  // overviewSpan may shift its start date earlier or later. The
  // detail container's scrollLeft is in pixels relative to that
  // start, so a span shift would yank the user's viewport sideways.
  // We compensate by adjusting scrollLeft by the same number of
  // days the span moved, so whatever date the user was looking at
  // stays in the same place on screen. Same compensation when
  // DAY_PX changes (zoom level switch) — keep the centered date
  // anchored under the cursor instead of jumping to scrollLeft 0.
  // Post-overhaul S5p (P1-32b): and when the weekends are hidden or shown
  // (`hideWeekends`, which it did not watch: the switch kept the scroll's
  // pixels and the date under them changed, 11 Dec → 14 Sep). The anchor is
  // a DAY and the new x comes from the new mask, so all three put back the
  // date that was at the left edge — or, if that day is hidden now, the
  // next shown one.
  //
  // Post-overhaul S1 (ruling B7): a LAYOUT effect, and it sets the
  // scroll state itself. As a passive effect it ran after the paint, so a
  // zoom change first painted the minimap's window with the NEW scale and
  // the OLD scroll (a wrong box), and the scroll event corrected it on the
  // next render. Now the corrected scroll and the state that places the
  // window land in the same pass, before anything is painted, and the
  // window's animation runs from the old box to the right one.
  const prevSpanStartRef = useRef(overviewSpan.start)
  const prevDayPxRef     = useRef(DAY_PX)
  const prevHideWeekendsRef = useRef(hideWeekends)
  useLayoutEffect(() => {
    const el = detailRef.current
    if (!el) return
    const prevStart = prevSpanStartRef.current
    const prevPx    = prevDayPxRef.current
    const currStart = overviewSpan.start
    const currPx    = DAY_PX

    // Where the same calendar day lands AFTER the update: the anchor (the
    // day at the left edge as of the last scroll — never the DOM's scroll,
    // which a narrower chart has already clamped by now, S1 review round 1),
    // moved by however far the span's start moved, through the new mask.
    const startDeltaDays = (prevStart && currStart) ? daysBetween(currStart, prevStart) : 0
    const newScrollLeft = xAtDay(anchorDayRef.current + startDeltaDays, currPx, maskDays)

    // Post-overhaul S5d review round 1 (R1-03): an anchor the span move left
    // BEFORE the new chart's first day (a viewed bid version whose schedule
    // starts after the date at the left) scrolls to that first day — the
    // browser clamps a negative scroll to 0 — and the anchor is read back. A
    // `>= 0` guard skipped it with weekends shown (xAtDay is unclamped there),
    // keeping the old pixels, which on the new chart are another date: the
    // gantt jumped by the span's move, and Current did not come back.
    if (Number.isFinite(newScrollLeft)) {
      // Only re-anchor when something actually moved — avoids fighting
      // the user's own scroll events.
      const startMoved = prevStart && currStart && +prevStart !== +currStart
      const zoomChanged = prevPx !== currPx
      const weekendsChanged = prevHideWeekendsRef.current !== hideWeekends
      if (startMoved || zoomChanged || weekendsChanged) {
        el.scrollLeft = newScrollLeft
        // Read back: the browser clamps to the new scroll width. It is the
        // baseline for the next change too.
        anchorDayRef.current = dayAtX(el.scrollLeft, currPx, maskDays)
        setDetailStartDay(anchorDayRef.current)
      }
    }

    prevSpanStartRef.current = currStart
    prevDayPxRef.current     = currPx
    prevHideWeekendsRef.current = hideWeekends
  }, [overviewSpan.start, DAY_PX, hideWeekends, maskDays])

  // A zoom tab's change (the four tabs, or the keyboard on them — the only
  // writer of zoomId). Post-overhaul S1 (ruling B7): it fixes the view's left
  // date IN THE SAME RENDER as the new scale. A render with the new scale and
  // the old position puts the minimap's window in a wrong box — measured, Day
  // → Quarter put it past the minimap's right edge, which unmounts it, and a
  // remounted window has nothing to animate from (it jumped). The click is
  // the last moment the DOM's scroll is in the old scale (and mask), so the
  // anchor is read here too, as a day, and the layout effect above puts it
  // back in the new scale and reads back the browser's clamp. Post-overhaul
  // S5p: a day is the same day in any scale, so the state needs no
  // converting (it carried px as px / DAY_PX × the new px, which with
  // weekends hidden was not the same day).
  const changeZoom = useCallback((id) => {
    const next = ZOOM_LEVELS.find((z) => z.id === id)
    const el = detailRef.current
    if (next && el && next.dayPx !== DAY_PX) {
      anchorDayRef.current = dayAtX(el.scrollLeft, DAY_PX, maskDays)
      setDetailStartDay(anchorDayRef.current)
    }
    setZoomId(id)
  }, [DAY_PX, maskDays])

  // Visible window in days from overviewSpan.start: the minimap's window.
  // S5p: across the gantt's width through the mask, so with weekends hidden
  // it spans the calendar the gantt shows (it counted shown columns as days).
  const { start: visibleStartDays, end: visibleEndDays } =
    visibleDayRange(detailStartDay, detailViewportW - LABEL_W, DAY_PX, maskDays)

  // The gantt scrolled so `dayOffset` is at its left edge: the minimap's
  // click and its window's drag (scrollDetailToDate). Post-overhaul S5p:
  // through the mask, and a callback on the scale and the mask — it was a
  // plain function that scrollDetailToDate's useCallback([overviewSpan.start])
  // captured afresh only when the schedule was rebuilt (computeOverviewSpan
  // makes a new start Date each time, moved or not), so it kept the scale of
  // the last render that rebuilt it: Week's 22px from the moment the Timeline
  // opened, until an edit. Measured in the app at Day zoom, a minimap click
  // landed 207 days early with weekends shown, 154 with them hidden.
  const scrollDetailToDay = useCallback((dayOffset) => {
    const el = detailRef.current
    if (!el) return
    el.scrollLeft = Math.max(0, xAtDay(dayOffset, DAY_PX, maskDays))
    anchorDayRef.current = dayAtX(el.scrollLeft, DAY_PX, maskDays)
  }, [DAY_PX, maskDays])

  // Center the detail viewport on today (or any date offset). Used
  // by the Crosshair button next to the detail-zoom toolbar so the
  // user can snap back to "now" with one click no matter how far
  // they've panned. S5p: today's x through the mask (with weekends hidden
  // it put 10 Dec at the left and today off screen).
  function centerDetailOnToday() {
    const el = detailRef.current
    if (!el) return
    const todayDays = daysBetween(overviewSpan.start, TODAY)
    const viewportContentW = Math.max(100, (el.clientWidth || detailViewportW) - LABEL_W)
    const targetPx = xAtDay(todayDays, DAY_PX, maskDays) - viewportContentW / 2
    el.scrollLeft = Math.max(0, targetPx)
    anchorDayRef.current = dayAtX(el.scrollLeft, DAY_PX, maskDays)
  }

  // ── overview measurement ────────────────────────────────
  // Overview is a fixed-width minimap whose internal scale is
  // derived from container width: every overviewSpan day fits.
  const overviewRef = useRef(null)
  const [overviewWidth, setOverviewWidth] = useState(1000)
  useEffect(() => {
    const el = overviewRef.current
    if (!el) return
    function onResize() { setOverviewWidth(el.clientWidth) }
    onResize()
    const ro = new ResizeObserver(onResize)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // ── minimap window state (zoom + pan independent of detail) ──
  // The minimap is now a free-floating window over an infinite
  // calendar. Zoom is measured in days (half a year to ten years,
  // with snap points at 1/2/5 years). Center is a calendar date —
  // null means "auto-fit to project + detail scroll".
  const MINIMAP_ZOOM_MIN_DAYS = 183          // ~6 months
  const MINIMAP_ZOOM_MAX_DAYS = 1825         // ~5 years (hard cap)
  const MINIMAP_SNAP_DAYS     = [365, 730, 1825] // 1y, 2y, 5y
  const MINIMAP_SNAP_PX       = 10           // snap tolerance in slider px

  const [minimapZoomDays, setMinimapZoomDays]   = useState(null)
  const [minimapCenterDate, setMinimapCenterDate] = useState(null)

  // Derived minimap span. Falls back to the full overviewSpan when
  // the user hasn't overridden either value yet — so the minimap
  // behaves like it did before until the user touches a control.
  const minimapSpan = useMemo(() => {
    const defaultDays = Math.max(
      MINIMAP_ZOOM_MIN_DAYS,
      Math.min(MINIMAP_ZOOM_MAX_DAYS, overviewSpan.days || 365)
    )
    const days = minimapZoomDays ?? defaultDays
    const defaultCenter = addDays(overviewSpan.start, Math.floor((overviewSpan.days || 0) / 2))
    const center = minimapCenterDate ?? defaultCenter
    const start = addDays(center, -Math.floor(days / 2))
    const end   = addDays(start, days)
    return { start, end, days, center }
  }, [minimapZoomDays, minimapCenterDate, overviewSpan.start, overviewSpan.days])

  const MINIMAP_DAY_PX = overviewWidth / Math.max(1, minimapSpan.days)

  // Calendar-date window the detail pane is showing. Used by the
  // minimap to position its frame rectangle in date space rather
  // than overview-buffer space.
  const visibleStartDate = addDays(overviewSpan.start, Math.max(0, Math.round(visibleStartDays)))
  const visibleEndDate   = addDays(overviewSpan.start, Math.max(0, Math.round(visibleEndDays)))

  // Translate a calendar date click on the minimap back into the
  // detail pane's day-offset coordinate system.
  const scrollDetailToDate = useCallback((date) => {
    if (!date) return
    const days = daysBetween(overviewSpan.start, date)
    scrollDetailToDay(days)
  }, [overviewSpan.start, scrollDetailToDay])

  // Pan the minimap by a number of days (positive = move forward
  // in time). Initializes the center-date state from the current
  // derived center on first touch so the initial drag doesn't jump.
  const panMinimap = useCallback((deltaDays) => {
    setMinimapCenterDate(prev => {
      const base = prev ?? addDays(overviewSpan.start, Math.floor((overviewSpan.days || 0) / 2))
      return addDays(base, Math.round(deltaDays))
    })
  }, [overviewSpan.start, overviewSpan.days])

  // Zoom the minimap, optionally pivoting on a specific date so
  // the date under the cursor stays put while the span changes
  // around it.
  const zoomMinimap = useCallback((nextDays, pivotDate) => {
    const clamped = Math.max(MINIMAP_ZOOM_MIN_DAYS, Math.min(MINIMAP_ZOOM_MAX_DAYS, Math.round(nextDays)))
    setMinimapZoomDays(clamped)
    if (pivotDate) {
      const prevDays  = minimapSpan.days
      const prevStart = minimapSpan.start
      const pivotOffsetDays = daysBetween(prevStart, pivotDate)
      const pivotFrac = pivotOffsetDays / Math.max(1, prevDays)
      const newStart  = addDays(pivotDate, -Math.round(pivotFrac * clamped))
      const newCenter = addDays(newStart, Math.floor(clamped / 2))
      setMinimapCenterDate(newCenter)
    }
  }, [minimapSpan.days, minimapSpan.start])

  // "Fit to project" — snap the minimap window to exactly the
  // project's first task/phase → last task/phase range, ignoring
  // the ±6mo/18mo padding the detail buffer uses.
  const fitMinimapToProject = useCallback(() => {
    const inner = totalSpan(schedule)
    const innerDays = Math.max(1, daysBetween(inner.start, inner.end))
    setMinimapZoomDays(innerDays)
    setMinimapCenterDate(addDays(inner.start, Math.floor(innerDays / 2)))
  }, [schedule])

  // "Center on today" — move the minimap window so today sits in
  // the middle. Preserves the current zoom level.
  const centerMinimapOnToday = useCallback(() => {
    setMinimapCenterDate(TODAY)
  }, [])

  // ── The bid version bar (post-overhaul S5d) — past the money gate only ──
  // The rates a bid is compared with and saved with: read only here, by
  // VersionRates (mounted below only past the gate, F10), and held with the
  // project they are the rates OF (S5c round 2, R2-02: a provider-wide epoch
  // is not per project; until the new project's are handed up, nothing is
  // called unsaved and nothing can be saved with the old ones). Handed up
  // only when they differ, so a hook that hands a fresh but equal answer
  // each render cannot loop.
  const [versionRates, setVersionRates] = useState(null)
  const onVersionRates = useCallback((next) => {
    setVersionRates(prev => (prev && prev.projectId === next.projectId && prev.ratesPending === next.ratesPending
      && sameRates(prev.roleRates, next.roleRates) ? prev : next))
  }, [])
  const ratesHere = !!versionRates && versionRates.projectId === (project?.id ?? null)
  const roleRates = ratesHere ? versionRates.roleRates : NO_RATES
  const ratesPending = ratesHere ? versionRates.ratesPending : 'Reading the rate card…'
  // The questions bid versions ask (VersionQuestions: S5c's one host, mounted
  // here with the Timeline's own `ask`; none counts in ownDialogsRef, so the
  // undo keys stand down under each).
  const [ask, setAsk] = useState(null)
  // What the gantt shows: a version (read-only) or the live schedule. A popup
  // or an editor on screen is of a live row, so it goes with the look.
  const chooseView = useCallback((id) => {
    setViewedId(id || null)
    if (id) setEditor(null)
  }, [])
  // The undo toast's Undo waits while a version is viewed (review round 2,
  // R2-04): it is the live schedule's, as the keys' and the toolbar's are, and
  // it took back a live step under the version on screen. Held with the
  // reason, not dismissed (round 1's R1-04 dismissed it when the look began):
  // a toast raised by a step still in flight then, or a held "Stopped part
  // way" toast, keeps its Undo for Current.
  const holdUndo = ctx?.holdUndo
  useEffect(() => {
    if (!holdUndo) return undefined
    holdUndo(viewing ? VIEWING_READ_ONLY : null)
    return () => holdUndo(null)
  }, [holdUndo, viewing])

  // ── early return: no project ─────────────────────────────
  // P1-74: the kit EmptyState in sentence case, as every R.A.B.B.I.T. view
  // draws it; it was a capitalised span in two inline hexes.
  if (!project) {
    return (
      <div className="h-full flex items-center justify-center" style={{ backgroundColor: 'var(--color-paper)' }}>
        <EmptyState Icon={CalendarDays} title="No project loaded" />
      </div>
    )
  }

  // Detail chart geometry.
  const totalDays = overviewSpan.days
  const chartW = totalDays * DAY_PX

  // Today line offset in detail pane.
  const todayDays = daysBetween(overviewSpan.start, TODAY)

  // ── render ───────────────────────────────────────────────
  return (
    <div className="h-full flex flex-col" style={{ backgroundColor: '#1c1917' }}>
      {/* ── The bid version bar: the Timeline's FIRST row (FX3) ──────────────
          Audrey, 2026-10-11: "move that to right under the project title ...
          first you see the project you are in then below is what version you
          are working off of." The project title is Rabbit.jsx's
          ProjectContextBar, the chrome above every tab, which the Timeline
          does not own; so the bar is the first thing the Timeline draws,
          directly under it, its label in the title bar's label column
          (rabbitTimeline.css). Every control, state and sentence is S5d's,
          past the money gate only (F10). It was the zoom toolbar's second row. */}
      {canSeeMoney && (
        <TimelineVersionBar
          ctx={ctx}
          roleRates={roleRates}
          ratesPending={ratesPending}
          viewedId={viewing ? viewedId : null}
          onView={chooseView}
          onAsk={setAsk}
        />
      )}
      {/* ── Read-only notice (Session 29) ───────────────────────────────────
          Greying a control explains that control. It cannot explain a GESTURE:
          "drag empty space to draw a task", "drag a bar to move it", "drag the
          arrow head to rewire a dependency" have no rendered affordance to grey
          out, and they are half of how this screen is used. Withdrawing them
          silently would be the same "it just stopped working" complaint that
          started this investigation, so the reason is stated once, here, where
          it covers every gesture on the pane at once. Post-overhaul S5d: it
          says the PROJECT's gate; a viewed bid version says its own read-only
          in the version bar (since FX3 the row above this one). */}
      {!projectCanWrite && projectWriteReason && (
        <div
          className="flex items-center gap-2 px-3 py-1.5 text-dense"
          style={{ backgroundColor: '#292524', borderBottom: '1px solid #44403c', color: '#a8a29e' }}
        >
          <Lock className="w-3 h-3 shrink-0" style={{ color: '#78716c' }} />
          <span className="text-label uppercase shrink-0" style={{ color: '#78716c' }}>Read only</span>
          <span className="truncate" title={projectWriteReason}>{projectWriteReason}</span>
        </div>
      )}

      {/* ── Dependency write failure (Phase 2) ──────────────────────────────
          Same slot and the same reasoning as the read-only strip above: a drag
          gesture has no rendered control to hang a message on, so the message
          lives at pane level. Dismissible, because unlike the read-only state
          this is a transient event rather than a property of the project. */}
      {depError && (
        <div
          className="flex items-center gap-2 px-3 py-1.5 text-dense"
          style={{ backgroundColor: '#1c1917', borderBottom: '1px solid #7f1d1d', color: '#fca5a5' }}
        >
          <AlertTriangle className="w-3 h-3 shrink-0" />
          <span className="text-label uppercase shrink-0">Not saved</span>
          <span className="truncate" title={depError.detail}>{depError.message}</span>
          <button
            type="button"
            onClick={() => setDepError(null)}
            className="ml-auto shrink-0 opacity-70 hover:opacity-100"
            title="Dismiss"
            aria-label="Dismiss error"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* ── Summary + minimap controls (single consolidated row) ── */}
      <SummaryBand
        summary={summary}
        minimapZoomDays={minimapSpan.days}
        minimapMinDays={MINIMAP_ZOOM_MIN_DAYS}
        minimapMaxDays={MINIMAP_ZOOM_MAX_DAYS}
        minimapSnapDays={MINIMAP_SNAP_DAYS}
        onMinimapZoomChange={(days) => zoomMinimap(days)}
        onMinimapFitProject={fitMinimapToProject}
        onMinimapCenterToday={centerMinimapOnToday}
      />

      {/* ── Overview pane (top half) ── */}
      <OverviewPane
        ref={overviewRef}
        groupBy={groupBy}
        phases={phases}
        assets={assets}
        tasks={tasks}
        itemLookup={itemLookup}
        schedule={schedule}
        criticalSet={criticalSet}
        span={minimapSpan}
        dayPx={MINIMAP_DAY_PX}
        sortOrder={settings.sortOrder}
        visibleStartDate={visibleStartDate}
        visibleEndDate={visibleEndDate}
        zoomMinDays={MINIMAP_ZOOM_MIN_DAYS}
        zoomMaxDays={MINIMAP_ZOOM_MAX_DAYS}
        scenes={scenes}
        shots={shots}
        levels={levels}
        experiences={experiences}
        teamAssignments={teamAssignments}
        teamMembers={tm?.members || []}
        onScrollDetailToDate={scrollDetailToDate}
        onPanMinimap={panMinimap}
        onZoomMinimap={zoomMinimap}
        onUpdateTask={(taskId, patch) => ctx.updateTask(taskId, patch).catch(() => {})}
        onUpdatePhase={(phaseId, patch) => ctx.updatePhase(phaseId, patch).catch(() => {})}
        // S5d: a viewed version's bar opens nothing — the popup and the
        // editor read the LIVE row, which the version's row is not.
        onEditTask={viewing ? undefined : openEditTask}
        onEditPhase={viewing ? undefined : openEditPhase}
        taskMove={taskMove}
        canWrite={canWrite}
        writeReason={writeReason}
        milestones={allMilestones}
        detailZoom={zoomId}
      />

      {/* ── The legend, once, for both charts (B3c) ── */}
      <TimelineLegend />

      {/* ── The bid version bar's rates: read only past the money gate (F10) ── */}
      {canSeeMoney && (
        <VersionRates epoch={ctx?.rateOverridesEpoch ?? 0} projectId={project?.id ?? null} onRates={onVersionRates} />
      )}

      {/* ── Detail-pane zoom toolbar (sits between minimap + gantt) ── */}
      <DetailZoomToolbar
        zoomId={zoomId}
        onChange={changeZoom}
        onCenterToday={centerDetailOnToday}
        sortOrder={settings.sortOrder}
        onSortOrderChange={(o) => patchSettings({ sortOrder: o })}
        // S5d: Undo and Redo stand down while a version is viewed (the keys
        // too, above): the stack is the live schedule's. And while a bid
        // version step runs (R1-02, R2-01).
        canUndo={!!ctx?.canUndo && !viewing && !versionStepRunning}
        canRedo={!!ctx?.canRedo && !viewing && !versionStepRunning}
        onUndo={() => ctx?.undo?.()}
        onRedo={() => ctx?.redo?.()}
        onNewPhase={() => openNewPhase()}
        onNewTask={() => openNewTask()}
        onNewMilestone={() => openNewMilestone()}
        onOpenMilestoneTrash={() => setTrashOpen(true)}
        canWrite={canWrite}
        writeReason={writeReason}
        groupBy={groupBy}
        onGroupByChange={handleGroupByChange}
        project={project}
        shotListLabel={activeListLabel}
      />
      {canSeeMoney && (
        <VersionQuestions
          ctx={ctx}
          ask={ask}
          setAsk={setAsk}
          roleRates={roleRates}
          currency={project?.budget_currency || 'USD'}
          ratesPending={ratesPending}
        />
      )}

      {/* ── Detail pane (bottom half) ── */}
      <DetailPane
        scrollRef={detailRef}
        rows={rows}
        span={overviewSpan}
        totalDays={totalDays}
        chartW={chartW}
        dayPx={DAY_PX}
        rowPx={ROW_PX}
        zoom={zoom}
        zoomId={zoomId}
        dayMask={dayMask}
        criticalSet={criticalSet}
        todayDays={todayDays}
        dependencies={dependencies}
        phases={phases}
        groupBy={groupBy}
        onCreateTaskFromDates={(startDate, endDate, rowId) =>
          openNewTask({
            ...prefillFromRow(rowId),
            start_date: toDateInputValue(startDate),
            end_date:   toDateInputValue(endDate),
          })
        }
        onUpdateTask={(taskId, patch) => ctx.updateTask(taskId, patch).catch(() => {})}
        onUpdatePhase={(phaseId, patch) => ctx.updatePhase(phaseId, patch).catch(() => {})}
        onMovePhaseAndChildren={(phaseId, deltaDays, phasePatch) => {
          // Move a phase bar AND every task that lives inside it (or
          // any of its sub-phases) by the same number of days, so the
          // user's drag preserves each task's offset within the phase.
          // The whole composite is wrapped in ctx.runBatch so it
          // commits as a SINGLE undo step (one Ctrl+Z reverts the
          // entire drag, not one task at a time).
          // VW1m (2026-10-16): only a phase moves as a phase. A header that
          // only groups (a combination, a scene, shot, level, experience,
          // team member or No … row) passed its own id to updatePhase.
          if (groupRowById.get(phaseId)?.groupOnly) return undefined
          if (!deltaDays) {
            return ctx.updatePhase(phaseId, phasePatch).catch(() => {})
          }
          return ctx.runBatch(async () => {
            // BFS: collect this phase + every descendant sub-phase id.
            const affectedPhaseIds = new Set([phaseId])
            const stack = [phaseId]
            while (stack.length) {
              const currentId = stack.pop()
              for (const p of phases) {
                if (p.parent_phase_id === currentId && !affectedPhaseIds.has(p.id)) {
                  affectedPhaseIds.add(p.id)
                  stack.push(p.id)
                }
              }
            }
            // VW1m (2026-10-16): a task's phase by the one rule (its own,
            // else the phase its assets share), so the tasks that move are
            // the ones the rows draw inside the phase. It read the task's
            // main asset's phase.
            const phaseById = Object.fromEntries(phases.map(p => [p.id, p]))
            const assetById = Object.fromEntries(assets.map(a => [a.id, a]))
            // Find every task whose effective phase id is inside the
            // affected set, and that has at least one explicit date to
            // shift. Tasks with no explicit dates derive from the DAG
            // and will follow naturally on the next render.
            const taskUpdates = []
            for (const t of tasks) {
              const effectivePhaseId = phaseOfTask(t, { phaseById, assetById, lookup: itemLookup })
              if (!effectivePhaseId || !affectedPhaseIds.has(effectivePhaseId)) continue
              const tStart = parseDate(t.start_date)
              const tEnd   = parseDate(t.end_date)
              if (!tStart && !tEnd) continue
              const patch = {}
              if (tStart) patch.start_date = toIsoDate(addDays(tStart, deltaDays))
              if (tEnd)   patch.end_date   = toIsoDate(addDays(tEnd,   deltaDays))
              taskUpdates.push(ctx.updateTask(t.id, patch).catch(() => {}))
            }
            const phaseUpdate = ctx.updatePhase(phaseId, phasePatch).catch(() => {})
            return Promise.all([phaseUpdate, ...taskUpdates])
          })
        }}
        onToggleCollapse={(phase) => toggleCollapsed(phase.id)}
        onLinkTasks={(predId, succId) => ctx.linkTasks(predId, succId).then(
          undefined, onDependencyError('link those tasks'))}
        onLinkPhases={(predId, succId) => ctx.linkPhases(predId, succId).then(
          undefined, onDependencyError('link those phases'))}
        onUnlinkDependency={(depId) => ctx.unlinkDependency(depId).then(
          undefined, onDependencyError('remove that dependency'))}
        // R1: Replace link, one gesture (the unlink awaited, then the link; a
        // refused link puts the old one back; one undo step).
        onRewireDependency={(depId, succId, kind) => ctx.rewireDependency(depId, succId).then(
          undefined, onDependencyError(kind === 'phase' ? 'link those phases' : 'link those tasks'))}
        // Drag-drop a task onto another row: moveTaskToRow above (VW1m: a
        // phase by phase, the row's items by asset, scene, shot, level or
        // experience, nothing by team). The buildSchedule pass re-derives
        // the phase span on the next render.
        onMoveTaskToPhase={moveTaskToRow}
        onNewTaskInPhase={(rowId, startDate, endDate) => {
          // Clicking the empty drop zone under an expanded phase
          // opens a blank task editor prefilled with that phase (VW1m:
          // or, under a group of items, with that group's items).
          // If the user clicked on a specific X position in the
          // chart area, the start/end dates are derived from the
          // cursor position so the new task begins where the user
          // intends.
          openNewTask({
            ...prefillFromRow(rowId),
            start_date: startDate ? toDateInputValue(startDate) : '',
            end_date:   endDate   ? toDateInputValue(endDate)   : '',
          })
        }}
        // S5d: while a version is viewed nothing opens — the popup and the
        // editors read the LIVE row, which the version's row is not.
        onEditTask={viewing ? undefined : openEditTask}
        onEditPhase={viewing ? undefined : openEditPhase}
        onEditAsset={viewing ? undefined : openEditAsset}
        onUpdateAsset={(assetId, patch) => ctx.updateAsset(assetId, patch).catch(() => {})}
        taskMove={taskMove}
        canWrite={canWrite}
        writeReason={writeReason}
        milestones={allMilestones}
        onEditMilestone={viewing ? undefined : openEditMilestone}
      />

      {/* ── Editor — new task / new phase / edit phase only. It edits live
          rows: choosing a bid version to view closes it (chooseView), and
          nothing opens one while a version is viewed (S5d). ── */}
      {editor && (
        <TaskEditor
          editor={editor}
          assets={assets}
          phases={phases}
          ctx={ctx}
          onClose={closeEditor}
          canWrite={editorTask ? canWorkEditorTask : canWrite}
          writeReason={editorTask ? editorTaskReason : writeReason}
          entityWrite={canWrite}
          entityReason={writeReason}
        />
      )}

      {/* ── Recently deleted key dates (ruling 38) ── */}
      <MilestoneTrashModal
        open={trashOpen}
        onClose={() => setTrashOpen(false)}
        onList={ctx?.listTrashedMilestones}
        onRestore={ctx?.restoreMilestone}
        canWrite={canWrite}
        writeReason={writeReason}
        // The 30-day countdown is a cloud fact: purge_soft_deleted runs on a
        // pg_cron job there (0014 §4) and nothing purges on the desktop, so
        // the panel must not promise a deadline the Local Server will never
        // meet.
        purgeScheduled={ctx?.adapterMode !== 'local_server'}
        adapterMode={ctx?.adapterMode}
      />

      {/* ── Shared task detail popup (same component as Tasks tab; never over
          a viewed bid version, S5d — detailTaskShown says the same) ── */}
      {detailTaskShown && (
        <TaskDetailPopup
          taskId={detailTaskId}
          ctx={ctx}
          onClose={() => setDetailTaskId(null)}
        />
      )}

    </div>
  )
}

// ============================================================
// OverviewPane — minimap + frame
// ============================================================
//
// UI overhaul B3 (Q22, "every phase drawn, no silent truncation after six,
// legible labels"). Exported so timelineMinimapRender.test.jsx can mount it
// and count what it draws against the data. What that test reads, and so
// what this component must keep writing:
//   data-minimap-body        the body, its inline height = minimapLayout().bodyH
//   data-minimap-row=<id>    one per phase, inline top / height, inside the body
//   data-minimap-bar         the phase's bar (OverviewBar)
//   data-minimap-edge        before | after: a phase wholly off the window,
//                            marked at that edge instead of an empty row
//   data-minimap-name        a phase's name, Caption step, while rows are 18px+
//   data-minimap-tick-label  an axis label, Caption step, in a parent whose
//                            inline `left` is the tick's
// scripts/timeline-minimap-count.mjs counts the same in the running app, at
// every zoom; it finds the bars by their `title`, which is unchanged.

export const OverviewPane = forwardRef(function OverviewPane({
  groupBy, phases, assets, tasks, schedule, criticalSet,
  // VW1m (2026-10-16): the task items' lookup, for a phase's task count
  // (phaseOfTask); none (the minimap's own tests) reads the single fields.
  itemLookup = null,
  span, dayPx, sortOrder,
  visibleStartDate, visibleEndDate,
  zoomMinDays = 183, zoomMaxDays = 3650,
  scenes, shots, levels, experiences, teamAssignments, teamMembers,
  onScrollDetailToDate,
  onPanMinimap, onZoomMinimap,
  onUpdateTask, onUpdatePhase,
  onEditTask, onEditPhase,
  // Session 29 — the minimap's bars are draggable too, and that drag commits
  // real date changes (onUpdateTask / onUpdatePhase above). Gating only the
  // detail pane would have left the whole defect reachable from the top half
  // of the same screen.
  canWrite = true, writeReason = null,
  // Build 6: a task bar's own gate ({ canMove(task), reasonFor(task) }),
  // TimelineView's; none (the minimap's own tests), the pane's canWrite.
  taskMove = null,
  milestones = [],
  // Post-overhaul S1 (ruling B7): the gantt's zoom id. Only the four zoom
  // tabs (and the arrow keys on them) change it; when it changes, the
  // window animates to its new size (below).
  detailZoom = null,
}, forwardedRef) {
  // S1 (B7): after the gantt's zoom changes, the window slides to its new
  // box over one --duration-response (200ms); otherwise scroll-follow, the
  // frame's drag, Fit, Today, the zoom slider, Ctrl+wheel and click-to-jump
  // move it instantly (a move that lands while it slides — a scroll straight
  // after the click — slides with it; review round 1 measured it). The flag
  // is raised in the SAME render as the new zoom (an update during render,
  // React's pattern for state that follows a prop), so the window's new box
  // is first drawn under the transition.
  const [frameAnimate, setFrameAnimate] = useState(false)
  const [animatedZoom, setAnimatedZoom] = useState(detailZoom)
  const frameEdgeRef = useRef(null)
  if (detailZoom !== animatedZoom) {
    setAnimatedZoom(detailZoom)
    setFrameAnimate(true)
  }
  // The flag drops when the slide ENDS — the outline's transitionend — so it
  // never cuts a slide short (review round 1: a timer started at the commit
  // dropped it before a slide that began a frame or two later had finished,
  // and the window jumped 1–10px). Nothing slides under reduced motion or
  // when the box did not change; then a fallback of three response
  // durations drops it.
  useEffect(() => {
    if (!frameAnimate) return undefined
    const el = frameEdgeRef.current
    const done = (e) => { if (!e || e.target === el) setFrameAnimate(false) }
    el?.addEventListener('transitionend', done)
    const t = setTimeout(done, DURATION.response * 3)
    return () => { el?.removeEventListener('transitionend', done); clearTimeout(t) }
  }, [frameAnimate, animatedZoom])

  // The minimap ALWAYS shows phases regardless of the active
  // group-by mode. Phases are the project's backbone and the
  // minimap should always reflect them so the user can orient
  // within the timeline at a glance.
  const overviewRows = useMemo(
    () => buildOverviewRows({ phases, assets, tasks, schedule, sortOrder, itemLookup }),
    [phases, assets, tasks, schedule, sortOrder, itemLookup]
  )

  // Hover popup state. When the mouse enters a phase bar we
  // record the hovered row + the mouse viewport coordinates so a
  // fixed-position tooltip can render name / task count / dates.
  const [hoverPopup, setHoverPopup] = useState(null) // { row, x, y }

  // The minimap is now a panning viewport — BG drag pans the
  // minimap window, frame drag scrolls the detail pane, click
  // jumps the detail pane to that date. Task creation moves to
  // the header + Task button.
  const bgRef = useRef(null)
  const [isPanning, setIsPanning] = useState(false)
  // Suppress the click-to-jump handler when the user has just
  // finished a pan drag — otherwise mouseup at the end of a drag
  // fires a click and snaps the detail pane to whatever day the
  // cursor happened to land on.
  const suppressNextClickRef = useRef(false)

  function handleBackgroundMouseDown(e) {
    // React to any mousedown that wasn't already consumed by a bar
    // or the frame (both of which call stopPropagation). This lets
    // the user grab-and-pan from anywhere in the minimap body —
    // including the empty space between bars and even directly on
    // the row wrapper divs, which used to reject the pan because
    // their target wasn't bgRef.current.
    if (e.button !== 0) return
    e.preventDefault()
    let startX = e.clientX
    let moved = false
    setIsPanning(true)
    function onMove(ev) {
      const dx = ev.clientX - startX
      if (Math.abs(dx) > 1) {
        // Pan by full-pixel increments; reset anchor after each
        // handled chunk so we don't accumulate rounding error.
        const ddays = -dx / dayPx
        onPanMinimap?.(ddays)
        startX = ev.clientX
        if (Math.abs(dx) > MIN_DRAG_PX) moved = true
      }
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      setIsPanning(false)
      if (moved) suppressNextClickRef.current = true
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  function handleFrameMouseDown(e) {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const startVisibleDate = visibleStartDate
    const containerRect = bgRef.current?.getBoundingClientRect()
    // Auto-pan: when the frame is dragged near the edge of the
    // minimap viewport, start scrolling the minimap in that
    // direction so the frame can travel infinitely.
    const EDGE_ZONE = 24 // px from container edge to trigger pan
    const PAN_SPEED = 3  // days per animation frame
    let panDir = 0       // -1 left, 0 stop, +1 right
    let rafId = null
    function autoPan() {
      if (panDir !== 0) {
        onPanMinimap?.(panDir * PAN_SPEED)
      }
      rafId = requestAnimationFrame(autoPan)
    }
    rafId = requestAnimationFrame(autoPan)
    function onMove(ev) {
      const dx = ev.clientX - startX
      const ddays = dx / dayPx
      const newStart = addDays(startVisibleDate, Math.round(ddays))
      onScrollDetailToDate?.(newStart)
      // Check if cursor is near the edge of the container
      if (containerRect) {
        const relX = ev.clientX - containerRect.left
        if (relX < EDGE_ZONE) {
          panDir = -1
        } else if (relX > containerRect.width - EDGE_ZONE) {
          panDir = 1
        } else {
          panDir = 0
        }
      }
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      if (rafId) cancelAnimationFrame(rafId)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  // Click-to-jump on the background (without drag): scroll the
  // detail pane so the clicked date sits at the center of the
  // visible window. Skip if the click originated on a bar or the
  // frame (detected by walking up the DOM looking for a marker)
  // or if the previous mouseup finished a pan-drag.
  function handleBackgroundClick(e) {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false
      return
    }
    // Walk up from the click target — if it (or any ancestor up to
    // bgRef) is marked as non-jumpable, bail out. Bars and the
    // frame both set data-minimap-nojump="1" so clicking them
    // doesn't also scroll the detail pane.
    let node = e.target
    while (node && node !== bgRef.current) {
      if (node.dataset && node.dataset.minimapNojump) return
      node = node.parentNode
    }
    const rect = bgRef.current.getBoundingClientRect()
    const x = e.clientX - rect.left
    const clickedDate = addDays(span.start, Math.round(x / dayPx))
    const visibleDays = Math.max(1, daysBetween(visibleStartDate, visibleEndDate))
    const targetStart = addDays(clickedDate, -Math.floor(visibleDays / 2))
    onScrollDetailToDate?.(targetStart)
  }

  // Wheel handler: horizontal wheel pans (including Shift+vertical);
  // Ctrl/Cmd + wheel zooms pivoted on the cursor's date.
  function handleWheel(e) {
    // Ignore wheel events on the frame/bars so their own handling
    // (scroll detail pane) doesn't fight this.
    const delta = e.deltaX !== 0 ? e.deltaX : (e.shiftKey ? e.deltaY : 0)
    const ctrlZoom = e.ctrlKey || e.metaKey
    if (ctrlZoom && e.deltaY !== 0) {
      e.preventDefault()
      const rect = bgRef.current?.getBoundingClientRect()
      if (!rect) return
      const x = e.clientX - rect.left
      const pivotDate = addDays(span.start, Math.round(x / dayPx))
      // Zoom factor 1.15× per wheel notch.
      const factor = e.deltaY > 0 ? 1.15 : 1 / 1.15
      onZoomMinimap?.(span.days * factor, pivotDate)
      return
    }
    if (delta !== 0) {
      e.preventDefault()
      const ddays = delta / dayPx
      onPanMinimap?.(ddays)
    }
  }

  // Frame placement in minimap pixel space, derived from calendar
  // dates so the frame stays on the correct dates when the user
  // zooms or pans the minimap independently.
  const frameLeftDays  = daysBetween(span.start, visibleStartDate)
  const frameRightDays = daysBetween(span.start, visibleEndDate)
  const frameLeft      = frameLeftDays  * dayPx
  const frameWidth     = Math.max(8, (frameRightDays - frameLeftDays) * dayPx)
  const todayLeft      = daysBetween(span.start, TODAY) * dayPx
  // Off-screen flags for the arrow indicator — true when the
  // detail pane's visible window has panned entirely past the
  // minimap's current view.
  const frameOffLeft  = frameRightDays < 0
  const frameOffRight = frameLeftDays  > span.days

  // Every phase gets a row (Q22). The minimap draws phases only
  // (buildOverviewRows emits no task rows), so every row has the one
  // height minimapLayout() gives this many phases: 22px up to five, the
  // old picture; shorter, then a taller body, past that — never a row
  // below the body's bottom edge, which is how the sixth phase used to
  // vanish. The containment overlay shares the same layout.
  const layout = useMemo(() => minimapLayout(overviewRows.length), [overviewRows.length])
  const rowLayouts = useMemo(() => {
    const items = overviewRows.map((_, i) => ({ top: i * layout.rowH, height: layout.rowH }))
    return { items, totalHeight: items.length * layout.rowH }
  }, [overviewRows, layout.rowH])
  const innerH = rowLayouts.totalHeight
  const bodyW = span.days * dayPx
  // A line at every month, a label on a stride that leaves every label its
  // own room, the year written where it changes (V1-07: the labels used to
  // print over each other at the default span).
  const { ticks } = useMemo(() => minimapTicks(span.start, span.days, dayPx), [span.start, span.days, dayPx])
  // The hover card, for a phase's bar and for its edge marker alike.
  const phaseHover = (r) => ({
    enter: (e) => { if (r.kind === 'phase') setHoverPopup({ row: r, x: e.clientX, y: e.clientY }) },
    move: (e) => { if (r.kind === 'phase') setHoverPopup({ row: r, x: e.clientX, y: e.clientY }) },
    leave: () => { setHoverPopup(prev => (prev && prev.row.key === r.key) ? null : prev) },
  })

  return (
    <div
      ref={forwardedRef}
      className="flex-shrink-0 relative rb-tl-ov"
      style={{
        height: OVERVIEW_HEADER + layout.bodyH + OVERVIEW_SCROLLBAR_H + 2,
        overflow: 'hidden',
      }}
    >
      {/* Axis header */}
      <div
        className="relative w-full rb-tl-ov-axis"
        style={{ height: OVERVIEW_HEADER }}
      >
        {ticks.map(tick => (
          <div
            key={tick.key}
            className="absolute top-0 bottom-0 flex flex-col justify-end pb-0.5 px-1 rb-tl-ov-tick"
            data-major={tick.major ? 'true' : 'false'}
            style={{
              left: tick.offset * dayPx,
            }}
          >
            {tick.label && (
              <span data-minimap-tick-label className="text-caption whitespace-nowrap rb-tl-ov-tick-label">
                {tick.label}
              </span>
            )}
          </div>
        ))}
      </div>

      {/* Body — bars + frame + pan cursor. Its height is minimapLayout()'s
          bodyH: every row lies wholly inside it, whatever the phase count. */}
      <div
        ref={bgRef}
        data-minimap-body
        className="relative w-full rb-tl-ov-body"
        data-panning={isPanning ? 'true' : 'false'}
        style={{
          height: layout.bodyH,
          overflow: 'hidden',
        }}
        onMouseDown={handleBackgroundMouseDown}
        onClick={handleBackgroundClick}
        onWheel={handleWheel}
      >
        <div className="relative h-full" style={{ minHeight: innerH }}>
          {/* Month boundary divider lines — extend through the full
              minimap body so months are clearly separated. */}
          {ticks.map(tick => (
            <div
              key={`mb-${tick.key}`}
              className="absolute top-0 bottom-0 pointer-events-none rb-tl-ov-grid"
              data-major={tick.major ? 'true' : 'false'}
              style={{
                left: tick.offset * dayPx,
                width: 1,
              }}
            />
          ))}

          {/* Today line — only drawn when today lies inside the
              minimap's current visible span. */}
          {todayLeft >= 0 && todayLeft <= span.days * dayPx && (
            <div
              className="absolute top-0 bottom-0 pointer-events-none rb-tl-ov-today"
              style={{ left: todayLeft, width: 1 }}
            />
          )}

          {/* Milestone lines in minimap. A key date's colour is data: it
              reaches the sheet as --rb-tl-ms (warning amber without one). They
              sit above the frame's outline (7), which sits above the bars. */}
          {milestones.map(ms => {
            const msDate = parseDate(ms.date)
            if (!msDate) return null
            const msDays = daysBetween(span.start, msDate)
            if (msDays < 0 || msDays > span.days) return null
            const msX = msDays * dayPx
            return (
              <div key={`ovr-ms-${ms.id}`} className="absolute top-0 bottom-0" style={{ left: msX, width: 1, zIndex: 8 }}>
                <div className="absolute top-0 bottom-0 pointer-events-none rb-tl-ov-ms-line" style={{ width: 1, '--rb-tl-ms': ms.color }} />
                <div
                  data-minimap-nojump="1"
                  className="pointer-events-auto cursor-pointer rb-tl-ov-ms"
                  onMouseEnter={(e) => setHoverPopup({ row: { kind: 'milestone', label: ms.title, milestone: ms, start: msDate }, x: e.clientX, y: e.clientY })}
                  onMouseMove={(e) => setHoverPopup(prev => prev?.row?.kind === 'milestone' && prev.row.milestone?.id === ms.id ? { ...prev, x: e.clientX, y: e.clientY } : prev)}
                  onMouseLeave={() => setHoverPopup(prev => prev?.row?.milestone?.id === ms.id ? null : prev)}
                  style={{
                    position: 'absolute', top: -2, left: -5, width: 11, height: 11,
                    transform: 'rotate(45deg)',
                    '--rb-tl-ms': ms.color,
                  }}
                />
              </div>
            )
          })}

          {/* Containment rails — draw a tree branch from each phase
              row down to its child task rows so tasks visually attach
              to their parent phase. Dependencies are intentionally
              NOT drawn here. */}
          <OverviewContainmentOverlay
            rows={overviewRows}
            rowLayouts={rowLayouts}
            span={span}
            dayPx={dayPx}
          />

          {/* Rows — one per phase (data-minimap-row), each wholly inside
              the body. A phase on the window draws its bar; a phase wholly
              off it draws an edge marker at the side it went to (never an
              empty row); a phase without dates keeps its name. Names ride
              the row while rows are 18px or taller (the hover card keeps
              every name at any size). */}
          {overviewRows.map((r, i) => {
            const rowLayout = rowLayouts.items[i]
            const box = r.start && r.end ? overviewBarBox(r, span, dayPx) : null
            // offWindow() by date, and by pixel for a bar that meets an edge
            // without a visible pixel of its own.
            const side = box && (offWindow(r.start, r.end, span.start, span.end)
              || (box.left + box.width <= 0 ? 'before' : box.left >= bodyW ? 'after' : null))
            const name = r.label || 'Untitled phase'
            const hover = phaseHover(r)
            const place = layout.named && box && !side ? minimapNamePlace(box, bodyW, name) : null
            return (
              <div
                key={r.key}
                data-minimap-row={r.phaseId}
                className="absolute left-0 right-0"
                style={{
                  top: rowLayout.top,
                  height: rowLayout.height,
                }}
              >
                {box && !side && (
                  <OverviewBar
                    row={r}
                    span={span}
                    dayPx={dayPx}
                    rowH={rowLayout.height}
                    critical={r.kind === 'task' && criticalSet.has(r.task?.id)}
                    onUpdateTask={onUpdateTask}
                    onUpdatePhase={onUpdatePhase}
                    onEditTask={onEditTask}
                    onEditPhase={onEditPhase}
                    canWrite={r.kind === 'task' && taskMove ? taskMove.canMove(r.task) : canWrite}
                    writeReason={r.kind === 'task' && taskMove ? taskMove.reasonFor(r.task) : writeReason}
                    onHoverEnter={hover.enter}
                    onHoverMove={hover.move}
                    onHoverLeave={hover.leave}
                  />
                )}
                {side && (
                  <MinimapEdge
                    row={r}
                    side={side}
                    rowH={rowLayout.height}
                    name={layout.named ? name : null}
                    onHoverEnter={hover.enter}
                    onHoverMove={hover.move}
                    onHoverLeave={hover.leave}
                  />
                )}
                {place && (
                  <span
                    data-minimap-name
                    className="absolute text-caption truncate rb-tl-ov-name"
                    data-place={place.where}
                    style={place.style}
                  >
                    {name}
                  </span>
                )}
                {!box && layout.named && (
                  <span
                    data-minimap-name
                    className="absolute text-caption truncate rb-tl-ov-name"
                    data-place="undated"
                    style={{ left: 6, maxWidth: Math.max(0, bodyW - 12) }}
                  >
                    {name} · no dates
                  </span>
                )}
              </div>
            )
          })}

          {/* Visible-window frame. Post-overhaul S1 (review round 1): it
              is ALWAYS drawn — the body clips it (overflow hidden), and an
              edge arrow still says where it went when it is wholly off the
              minimap. It was drawn only while it touched the minimap, so a
              zoom-tab change that moved it off or back on popped instead of
              sliding (a new element has nothing to animate from). */}
          {(
            <>
              {/* The frame you DRAG: below the bars (zIndex 5), so a bar
                  inside the window still takes its own click and drag
                  (review risk 5); it carries the window's tint. 1px in
                  from the body's top and bottom, as it always was: that
                  is its hit area, unchanged. */}
              <div
                data-minimap-nojump="1"
                className="absolute cursor-grab active:cursor-grabbing rb-tl-ov-frame"
                data-animate={frameAnimate ? 'true' : 'false'}
                style={{
                  left: frameLeft,
                  width: Math.max(8, frameWidth),
                  top: 1,
                  bottom: 1,
                  zIndex: 5,
                }}
                onMouseDown={handleFrameMouseDown}
                title="Drag to scroll the detail pane"
              />
              {/* The frame you SEE (TL-18): its outline, a separate layer
                  ABOVE the bars that takes no pointer events, so it reads
                  over them and changes no hit test. The same box. */}
              <div
                ref={frameEdgeRef}
                aria-hidden="true"
                className="absolute rb-tl-ov-frame-edge"
                data-animate={frameAnimate ? 'true' : 'false'}
                style={{
                  left: frameLeft,
                  width: Math.max(8, frameWidth),
                  top: 1,
                  bottom: 1,
                }}
              />
            </>
          )}
        </div>
      </div>

      {/* ── Infinite horizontal scrollbar ──
          Below the body, a thin bar with a fixed-width thumb that
          the user can grab to pan the minimap. When the thumb is
          dragged past either edge of the track, it snaps back to
          the center visually — but the timeline keeps scrolling in
          the same direction, giving an "infinite" feel. This is
          what Notion's timeline scrollbar does. The bar sits at
          exactly OVERVIEW_SCROLLBAR_H pixels tall; the pane's height
          is the axis + the body + this bar + 2px of border. */}
      <MinimapScrollbar
        dayPx={dayPx}
        height={OVERVIEW_SCROLLBAR_H}
        onPan={onPanMinimap}
      />

      {/* Off-frame indicator — when the detail pane's visible
          window is completely outside the minimap's current view,
          show a small arrow at the corresponding edge so the user
          knows which way to pan/zoom to find it. Clicking the
          arrow centers the minimap on the detail window. The kit's
          IconButton (its title is its name), on a docked chip so it
          reads over the bars (review TL-13: never an orange fill).
          B3d (review round 2): the chip sits at the top, over the date
          axis, where it sat 4px into the rows and covered the first two
          rows' names and off-window wedges ("Development" read
          "elopment"). */}
      {frameOffLeft && (
        <span className="absolute rb-tl-ov-away" data-side="before" style={{ top: 0 }}>
          <IconButton
            size="sm"
            icon={ChevronLeft}
            title="Detail view is off-screen (left) — click to pan"
            onClick={(e) => {
              e.stopPropagation()
              onPanMinimap?.(daysBetween(addDays(span.start, Math.floor(span.days / 2)), visibleStartDate))
            }}
          />
        </span>
      )}
      {frameOffRight && (
        <span className="absolute rb-tl-ov-away" data-side="after" style={{ top: 0 }}>
          <IconButton
            size="sm"
            icon={ChevronRight}
            title="Detail view is off-screen (right) — click to pan"
            onClick={(e) => {
              e.stopPropagation()
              onPanMinimap?.(daysBetween(addDays(span.start, Math.floor(span.days / 2)), visibleStartDate))
            }}
          />
        </span>
      )}

      {/* Phase hover tooltip — fixed-position popup anchored to
          the cursor. Shows the phase name, task count, and date
          range. Only renders when the user is hovering a phase
          row (its bar or its edge marker) or a key date in this
          minimap. B3 (TL-38): the kit's floating surface, one
          chrome for both; the hovered object's colour is a mark
          inside it (a phase's tone, a key date's own diamond),
          never the card's border. The name is sans; the count and
          the dates are figures, so they keep the mono (Q4). */}
      {hoverPopup && (hoverPopup.row?.kind === 'phase' || hoverPopup.row?.kind === 'milestone') && (
        <div
          className="fixed pointer-events-none rb-tl-pop"
          data-kind={hoverPopup.row.kind === 'milestone' ? 'milestone' : 'phase'}
          style={{
            left: hoverPopup.x + 14,
            top:  hoverPopup.y + 14,
            // A key date's own colour is user data: handed to the sheet, which
            // falls back to the warning amber when there is none.
            '--rb-tl-ms': hoverPopup.row.milestone?.color,
          }}
        >
          {hoverPopup.row.kind === 'milestone' ? (
            <>
              <div className="flex items-center gap-2">
                <Diamond className="w-3 h-3 flex-shrink-0 rb-tl-pop-ms" aria-hidden="true" />
                <div className="text-dense font-semibold truncate rb-tl-pop-title">
                  {hoverPopup.row.label || 'Untitled milestone'}
                </div>
              </div>
              {hoverPopup.row.milestone?.description && (
                <div className="text-caption mt-1 truncate rb-tl-pop-text">{hoverPopup.row.milestone.description}</div>
              )}
              <div className="text-caption font-mono tabular-nums mt-0.5 rb-tl-pop-meta">
                {hoverPopup.row.start ? formatTooltipDate(hoverPopup.row.start) : '— no date —'}
              </div>
              {hoverPopup.row.milestone?.isProjectBound && (
                <div className="text-label mt-1 uppercase rb-tl-pop-meta">project bound</div>
              )}
            </>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <span
                  className="flex-shrink-0 rb-tl-tone rb-tl-pop-dot"
                  data-shape="phase"
                  data-status={hoverPopup.row.phase?.status || undefined}
                  aria-hidden="true"
                />
                <div className="text-dense font-semibold truncate rb-tl-pop-title">
                  {hoverPopup.row.label || 'Untitled phase'}
                </div>
              </div>
              <div className="text-caption font-mono tabular-nums mt-1 rb-tl-pop-text">
                {hoverPopup.row.taskCount ?? 0} task{(hoverPopup.row.taskCount ?? 0) === 1 ? '' : 's'}
              </div>
              <div className="text-caption font-mono tabular-nums rb-tl-pop-meta">
                {hoverPopup.row.start && hoverPopup.row.end
                  ? `${formatTooltipDate(hoverPopup.row.start)} → ${formatTooltipDate(hoverPopup.row.end)}`
                  : '— no dates —'}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
})

// ── Minimap geometry, shared so the bar and its name cannot disagree ──

/** A minimap bar's box in the body's pixels (OverviewBar draws exactly this). */
function overviewBarBox(row, span, dayPx) {
  const offsetDays = daysBetween(span.start, row.start)
  const lengthDays = Math.max(0.5, daysBetween(row.start, row.end))
  return { left: offsetDays * dayPx, width: Math.max(2, lengthDays * dayPx) }
}

/** Where a drawn bar's name goes: inside the bar's visible part when it fits
    there with 6px either side (by estimateWidth(), which is at or above the
    real width, so a name placed inside never overflows), else after the bar,
    else before it, else wherever there is most room, truncated. Returns the
    inline geometry and which it chose (the sheet inks a name on a bar and a
    name on the paper differently). */
const NAME_PAD = 6
function minimapNamePlace(box, bodyW, name) {
  const need = estimateWidth(name)
  const visL = Math.max(0, box.left)
  const visR = Math.min(bodyW, box.left + box.width)
  const room = {
    inside: visR - visL - 2 * NAME_PAD,
    after: bodyW - visR - 2 * NAME_PAD,
    before: visL - 2 * NAME_PAD,
  }
  const where = ['inside', 'after', 'before'].find((k) => room[k] >= need)
    || ['inside', 'after', 'before'].reduce((a, b) => (room[b] > room[a] ? b : a))
  const maxWidth = Math.max(0, room[where])
  if (where === 'before') return { where, style: { right: bodyW - visL + NAME_PAD, maxWidth } }
  return { where, style: { left: (where === 'inside' ? visL : visR) + NAME_PAD, maxWidth } }
}

/** A phase wholly outside the minimap window: a mark in its tone at the edge
    it went past, and its name beside the mark while rows are 18px or taller.
    Not a control: it takes the hover card, and a press on it pans or jumps
    exactly as the empty row under it always did (no data-minimap-nojump). */
function MinimapEdge({ row, side, rowH, name, onHoverEnter, onHoverMove, onHoverLeave }) {
  const barH = Math.max(4, rowH - 4)
  return (
    <div
      data-minimap-edge={side}
      className="absolute flex items-center rb-tl-ov-edge"
      data-side={side}
      style={{ top: 2, height: barH }}
      onMouseEnter={onHoverEnter}
      onMouseMove={onHoverMove}
      onMouseLeave={onHoverLeave}
    >
      <span
        className="rb-tl-tone rb-tl-ov-edge-mark"
        data-shape="phase"
        data-status={row.phase?.status || undefined}
      />
      {name && (
        <span data-minimap-name className="text-caption truncate rb-tl-ov-edge-name">{name}</span>
      )}
    </div>
  )
}

// Short human date for hover popups: "Apr 8, 2026"
function formatTooltipDate(d) {
  if (!d) return ''
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
  return `${months[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`
}

// ============================================================
// MinimapScrollbar — infinite-wrap horizontal scrollbar
// ============================================================
//
// A thin horizontal bar with a fixed-width thumb that pans the
// minimap via `onPan(deltaDays)`. The trick that makes it feel
// infinite: the thumb starts centered, and every time the drag
// would carry the thumb past either edge of the track, the thumb
// position snaps back to the center of the track WITHOUT moving
// the timeline — so the user can keep dragging indefinitely.
//
// Conversion: 1px of mouse movement = 1 / dayPx days of pan,
// matching the scale of the minimap's own pixel space so the
// bar's visual motion and the timeline motion feel 1:1.
function MinimapScrollbar({ dayPx, height, onPan }) {
  const trackRef = useRef(null)
  const [trackW, setTrackW] = useState(0)
  const [thumbOffset, setThumbOffset] = useState(0)  // px from center
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    const el = trackRef.current
    if (!el) return
    const measure = () => setTrackW(el.clientWidth || 0)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Thumb geometry: fixed 35% of the track with sensible min/max.
  const THUMB_W = Math.max(48, Math.min(220, trackW * 0.35))
  const maxOffset = Math.max(0, (trackW - THUMB_W) / 2)

  function onThumbMouseDown(e) {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    setDragging(true)
    let prevX = e.clientX
    function onMove(ev) {
      const dx = ev.clientX - prevX
      if (dx === 0) return
      prevX = ev.clientX
      // Convert pixel drag to a day pan — same scale as the
      // minimap's own day-pixel so the visible window moves at
      // 1:1 speed with the cursor.
      if (dayPx > 0) onPan?.(dx / dayPx)
      setThumbOffset(prev => {
        const next = prev + dx
        // Wrap back to center when the thumb would leave the
        // track. This does NOT rewind the timeline — the pan
        // we just applied stands.
        if (Math.abs(next) >= maxOffset) return 0
        return next
      })
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      setDragging(false)
      // On release, ease the thumb back to the center so the
      // next interaction always starts from a known position.
      setThumbOffset(0)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  // Clicking the track outside the thumb pans by one thumb width
  // in the clicked direction — classic scrollbar page-scroll.
  function onTrackMouseDown(e) {
    if (e.button !== 0) return
    if (e.target !== trackRef.current) return
    const rect = trackRef.current.getBoundingClientRect()
    const clickX = e.clientX - rect.left
    const thumbCenter = trackW / 2 + thumbOffset
    const dir = clickX < thumbCenter ? -1 : 1
    if (dayPx > 0) onPan?.(dir * THUMB_W / dayPx)
  }

  return (
    <div
      ref={trackRef}
      onMouseDown={onTrackMouseDown}
      data-minimap-nojump="1"
      className="relative w-full rb-tl-mm-track"
      style={{
        height,
        userSelect: 'none',
      }}
    >
      <div
        onMouseDown={onThumbMouseDown}
        className="absolute rounded-full rb-tl-mm-thumb"
        data-dragging={dragging ? 'true' : 'false'}
        style={{
          top: 2,
          bottom: 2,
          left: `calc(50% + ${thumbOffset}px - ${THUMB_W / 2}px)`,
          width: THUMB_W,
        }}
        title="Drag to pan the timeline — keeps scrolling past the edges"
      />
    </div>
  )
}

// ============================================================
// OverviewContainmentOverlay — draws phase→task tree rails on
// the minimap so the user can see at a glance which tasks belong
// to which phase. NOT a dependency renderer — these are pure
// containment branches. Tasks that have no parent phase get no
// rail.
// ============================================================

function OverviewContainmentOverlay({ rows, rowLayouts, span, dayPx }) {
  // Group child task row indices by their parent phase id, and
  // remember each phase row's own index.
  const { phaseIndex, childrenByPhase } = useMemo(() => {
    const phaseIndex = {}      // phaseId → row index
    const childrenByPhase = {} // phaseId → array of row indices
    rows.forEach((r, i) => {
      if (r.kind === 'phase' && r.phaseId) {
        phaseIndex[r.phaseId] = i
      }
    })
    rows.forEach((r, i) => {
      if (r.kind === 'task' && r.parentPhaseId && phaseIndex[r.parentPhaseId] !== undefined) {
        if (!childrenByPhase[r.parentPhaseId]) childrenByPhase[r.parentPhaseId] = []
        childrenByPhase[r.parentPhaseId].push(i)
      }
    })
    return { phaseIndex, childrenByPhase }
  }, [rows])

  if (!rows.length) return null

  // Use variable row heights if the parent supplied a layout map;
  // otherwise fall back to the legacy fixed row height.
  function rowTop(i) {
    if (rowLayouts?.items?.[i]) return rowLayouts.items[i].top
    return i * OVERVIEW_ROW_PX
  }
  function rowHeight(i) {
    if (rowLayouts?.items?.[i]) return rowLayouts.items[i].height
    return OVERVIEW_ROW_PX
  }
  function rowCenterY(i) {
    return rowTop(i) + rowHeight(i) / 2
  }
  const totalH = rowLayouts?.totalHeight ?? rows.length * OVERVIEW_ROW_PX
  // The SVG covers the entire body area; child x positions come
  // from row.start dates × dayPx.
  // B3c: the gantt's containment rail (a 40% screen of the ink). The
  // minimap emits phase rows only, so this draws nothing today (B3b).
  const RAIL_COLOR = 'color-mix(in srgb, var(--color-ink) 40%, var(--color-paper))'
  const RAIL_WIDTH = 1

  // Helper: compute the X pixel of a row's bar left edge.
  function rowLeftX(r) {
    if (!r?.start) return null
    const offsetDays = daysBetween(span.start, r.start)
    return offsetDays * dayPx
  }

  const segments = []
  for (const phaseId of Object.keys(childrenByPhase)) {
    const phaseRowIdx = phaseIndex[phaseId]
    const phaseRow = rows[phaseRowIdx]
    if (!phaseRow) continue
    const childIdxs = childrenByPhase[phaseId]
    if (!childIdxs.length) continue

    // Origin: vertical center of the phase row, just under its bar
    // — we anchor on the LEFT edge of the phase bar so the rail
    // hangs cleanly below it.
    const phaseBarLeft = rowLeftX(phaseRow)
    if (phaseBarLeft == null) continue
    const phaseRowCenterY = rowCenterY(phaseRowIdx)
    // Indent the rail 4px right of the phase bar's left edge so it
    // visually emerges from inside the phase.
    const railX = phaseBarLeft + 4

    // Find the deepest child row so the rail terminates at the
    // last task center, not below it.
    const lastChildIdx = childIdxs[childIdxs.length - 1]
    const lastChildCenterY = rowCenterY(lastChildIdx)

    // Vertical rail.
    segments.push(
      <line
        key={`rail-v-${phaseId}`}
        x1={railX}
        y1={phaseRowCenterY + 1}
        x2={railX}
        y2={lastChildCenterY}
        stroke={RAIL_COLOR}
        strokeWidth={RAIL_WIDTH}
        strokeLinecap="round"
        opacity={0.55}
      />
    )

    // One horizontal connector per child.
    for (const ci of childIdxs) {
      const childRow = rows[ci]
      const childLeft = rowLeftX(childRow)
      if (childLeft == null) continue
      const childCenterY = rowCenterY(ci)
      // Connector goes from rail X horizontally over to the child
      // task bar's left edge. If the child starts to the LEFT of
      // the rail (rare but possible when a task starts before its
      // phase), draw the connector toward it anyway — a leftward
      // line still reads as containment.
      segments.push(
        <line
          key={`rail-h-${phaseId}-${childRow.task?.id || ci}`}
          x1={railX}
          y1={childCenterY}
          x2={childLeft}
          y2={childCenterY}
          stroke={RAIL_COLOR}
          strokeWidth={RAIL_WIDTH}
          strokeLinecap="round"
          opacity={0.55}
        />
      )
    }
  }

  if (!segments.length) return null

  return (
    <svg
      className="absolute top-0 left-0 pointer-events-none"
      width="100%"
      height={totalH}
      style={{ zIndex: 2, overflow: 'visible' }}
    >
      {segments}
    </svg>
  )
}

// ============================================================
// OverviewBar — compressed bar with squash/stretch + click
// ============================================================

function OverviewBar({ row, span, dayPx, rowH, critical, onUpdateTask, onUpdatePhase, onEditTask, onEditPhase, canWrite = true, writeReason = null, onHoverEnter, onHoverMove, onHoverLeave }) {
  // The box OverviewPane placed this bar's name against (one helper, so the
  // name and the bar cannot disagree).
  const { left, width } = overviewBarBox(row, span, dayPx)
  // Fall back to legacy constant if the parent didn't pass a row
  // height (e.g. during the first paint or from legacy callers).
  const effectiveRowH = rowH || OVERVIEW_ROW_PX
  // Inside-row padding so the bar sits comfortably, leaving a tiny
  // 2px gutter top and bottom.
  const barH = Math.max(4, effectiveRowH - 4)

  // The bar's tone, named: a phase bar or a task bar (data-shape), its
  // status (data-status) and, for a task, whether it is on the critical
  // path (data-critical). The palette those name is `.rb-tl-tone` in
  // rabbitTimeline.css (UI overhaul B3), transcribed unchanged from the
  // barTone() it replaces. An unset status is the default tone.
  const toneStatus = (row.kind === 'phase' ? row.phase?.status : row.task?.status) || undefined

  function onMouseDown(e) {
    if (e.button !== 0) return
    e.stopPropagation()
    const rect = e.currentTarget.getBoundingClientRect()
    const offsetX = e.clientX - rect.left
    const isLeftEdge  = offsetX < EDGE_GRAB_PX
    const isRightEdge = offsetX > rect.width - EDGE_GRAB_PX
    const mode = isLeftEdge ? 'resize-start' : isRightEdge ? 'resize-end' : 'move'

    const origStart = row.start
    const origEnd   = row.end
    const startMouseX = e.clientX
    let moved = false

    function onMove(ev) {
      // Session 29 — see DetailBar's equivalent guard. Click-to-view survives;
      // drag-to-move does not.
      if (!canWrite) return
      const dx = ev.clientX - startMouseX
      if (Math.abs(dx) > MIN_DRAG_PX) moved = true
      const ddays = Math.round(dx / dayPx)
      let newStart = origStart
      let newEnd   = origEnd
      if (mode === 'move') {
        newStart = addDays(origStart, ddays)
        newEnd   = addDays(origEnd, ddays)
      } else if (mode === 'resize-start') {
        newStart = addDays(origStart, ddays)
        if (newStart >= newEnd) newStart = addDays(newEnd, -1)
      } else if (mode === 'resize-end') {
        newEnd = addDays(origEnd, ddays)
        if (newEnd <= newStart) newEnd = addDays(newStart, 1)
      }
      // No live preview here — keeping the overview cheap. The
      // detail pane has the live preview.
      e.currentTarget._draftStart = newStart
      e.currentTarget._draftEnd   = newEnd
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      if (!moved) {
        // Treat as click → open editor (none while a bid version is viewed,
        // post-overhaul S5d: no handler is handed down then).
        if (row.kind === 'phase') onEditPhase?.(row.phase)
        else if (row.kind === 'task') onEditTask?.(row.task)
        return
      }
      const ds = e.currentTarget?._draftStart || origStart
      const de = e.currentTarget?._draftEnd   || origEnd
      const patch = { start_date: toIsoDate(ds), end_date: toIsoDate(de) }
      if (row.kind === 'phase') onUpdatePhase(row.phase.id, patch)
      else if (row.kind === 'task') onUpdateTask(row.task.id, patch)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const isPhase = row.kind === 'phase'
  return (
    <div
      onMouseDown={onMouseDown}
      onMouseEnter={onHoverEnter}
      onMouseMove={onHoverMove}
      onMouseLeave={onHoverLeave}
      data-minimap-nojump="1"
      data-minimap-bar
      className="absolute rounded-control rb-tl-tone rb-tl-ov-bar"
      data-shape={isPhase ? 'phase' : 'task'}
      data-status={toneStatus}
      data-critical={critical ? 'true' : 'false'}
      data-writable={canWrite ? 'true' : 'false'}
      style={{
        left, width,
        top: 2,
        height: barH,
        // Lift bars above the visible-window frame (zIndex 5) so
        // hover/click still hit the bar even when it sits inside
        // the frame rectangle. The frame's empty whitespace
        // remains draggable because it still occupies the gaps.
        // The frame's OUTLINE (zIndex 7) is drawn above the bars
        // and takes no pointer events (B3, TL-18).
        zIndex: 6,
      }}
      title={canWrite
        ? `${row.label} · drag to move · drag edges to resize`
        // "click to view" only where a click opens something (S5d: a viewed
        // bid version's bars open nothing).
        : [row.label, (isPhase ? onEditPhase : onEditTask) ? 'click to view' : null, writeReason || 'read only'].filter(Boolean).join(' · ')}
    />
  )
}

// ============================================================
// DetailPane — zoomed gantt with drag affordances
// ============================================================

// Exported for its render test (timelineMinimapRender.test.jsx: the header's
// ticks and the grid's month lines, with weekends shown and hidden), as
// OverviewPane is; TimelineView is its one caller.
export function DetailPane({
  scrollRef, rows, span, totalDays, chartW, dayPx, rowPx, zoom, zoomId,
  dayMask = null,
  criticalSet, todayDays,
  dependencies, phases,
  onCreateTaskFromDates,
  onUpdateTask, onUpdatePhase, onMovePhaseAndChildren,
  onToggleCollapse,
  onLinkTasks, onLinkPhases, onUnlinkDependency, onRewireDependency,
  onMoveTaskToPhase,
  onEditTask, onEditPhase,
  onEditAsset, onUpdateAsset,
  onNewTaskInPhase,
  // Session 29 — every drag affordance in this pane writes directly
  // (drag-to-draw creates a task, dragging a bar moves it, dragging a row
  // reparents it). None of them was gated, so a reviewer's drag reached the
  // database and came back as a raw RLS policy string.
  canWrite = true, writeReason = null,
  // Build 6: a task bar's own gate for moving and resizing it
  // ({ canMove(task), reasonFor(task) }, TimelineView's); its other
  // gestures stay canWrite. None: canWrite.
  taskMove = null,
  milestones = [],
  onEditMilestone,
  // VW1m review round 2 (R2-9): what the new-task row's title names.
  groupBy = 'phase',
}) {
  // When weekends are hidden in day view Sat/Sun day columns are masked
  // out: their day-pixel width collapses to 0 (a prefix sum, so X positions
  // still come out right and bars get cleanly squashed where weekends used
  // to be). Post-overhaul S5p (P1-32b): the mask is TimelineView's
  // (timelineMinimap.js's weekendMask), which converts the gantt's scroll to
  // days with the same one; the pane built its own and was the only part of
  // the Timeline that knew which columns were hidden. No mask: weekends shown.
  const hideWeekends = !!dayMask
  // VW1m review round 2 (R2-9): grouped by asset, scene, shot, level,
  // experience or team the new-task row adds to a row, not a phase (its
  // title said "this phase" in every grouping).
  const newTaskRowTitle = groupBy === 'phase'
    ? 'Click to add a new task to this phase'
    : 'Click to add a new task to this row'

  // Helper: convert a day-offset to its visible X coordinate honoring
  // the weekend mask. Used everywhere a bar would otherwise just
  // multiply by dayPx. S5p: the one pair's xAtDay — a shown day's column
  // start, a hidden day's next shown day, as before for every whole day on
  // the chart (0 … totalDays). Two differences, both with weekends hidden
  // only, and both what weekends shown already drew: a fraction of a day is
  // that fraction of a column — a zero-length bar's half day (its
  // Math.max(0.5, …)) is half a column, where the pane's own mask rounded it
  // up to a whole one; and a day past the chart's end is the chart's end, not
  // the last day's start — so, when the chart's last day is a shown one, the
  // "+ New task" ghost within seven days of the end is one column wider,
  // still capped at the chart's width (a chart that ends on a weekend, as the
  // fixtures' does, draws it as before).
  function dayToX(dayOffset) {
    return xAtDay(dayOffset, dayPx, dayMask?.mask)
  }
  const effectiveChartW = dayMask ? dayMask.totalPx : chartW

  const phasesById = useMemo(() => Object.fromEntries((phases || []).map(p => [p.id, p])), [phases])

  // The header's ticks: timelineMinimap.js's buildAxisTicks since S1 (ruling
  // B2, option B): every tick keeps its line, a label prints only where it
  // fits before the next tick, a month's start always wins, and with weekends
  // hidden a month whose 1st is a weekend shows on its first shown day.
  const ticks = useMemo(() => buildAxisTicks(span.start, totalDays, zoom, {
    ...(dayMask ? {
      hidden: (i) => !!dayMask.mask[i]?.hidden,
      xOf: (i) => dayMask.mask[i]?.offsetPx ?? i * zoom.dayPx,
    } : {}),
    end: effectiveChartW,
  }), [span.start, totalDays, zoom, dayMask, effectiveChartW])

  // Row index lookup for dependency arrow positioning.
  // For each visible row, we know its y-center and bar x-range.
  const rowIndexByTaskId  = useMemo(() => {
    const m = {}
    rows.forEach((r, i) => { if (r.kind === 'task'  && r.task)  m[r.task.id]  = i })
    return m
  }, [rows])
  const rowIndexByPhaseId = useMemo(() => {
    const m = {}
    rows.forEach((r, i) => { if (r.kind === 'phase' && r.phase) m[r.phase.id] = i })
    return m
  }, [rows])

  // Live dependency-drag state — a rubber-band line following the
  // cursor while the user drags from one bar's right-edge handle.
  // Shape: { fromKind, fromId, startX, startY, curX, curY }
  const [depDrag, setDepDrag] = useState(null)

  // Dependency-rewire drag — user grabs the arrow head of an
  // existing dependency and drags it. While active, the overlay
  // renders that dep's line from the predecessor to the cursor.
  // On release:
  //   - dropped on a same-kind bar other than the original
  //     successor → unlink old, link new (rewire)
  //   - dropped on the same bar                          → no-op
  //   - dropped anywhere else (empty space, wrong kind)  → unlink (disconnect)
  const [depRewire, setDepRewire] = useState(null)
  // { depId, kind, predId, origSuccId, curX, curY }

  // Audrey's ruling 7 (2026-09-04): a re-wire is confirmed before it writes.
  // { depId, kind, predId, oldSuccId, newSuccId } while the modal is open.
  const [pendingRewire, setPendingRewire] = useState(null)
  const taskById = useMemo(() => {
    const m = {}
    rows.forEach(r => { if (r.kind === 'task' && r.task) m[r.task.id] = r.task })
    return m
  }, [rows])
  function commitRewire(p) {
    // R1 (2026-10-27): ONE call, the provider's rewireDependency — the unlink
    // awaited, then the link; a refused link (commonest: the target edge
    // already exists) puts the old edge back, and a rewire that lands is one
    // undo step (docs/OUTSTANDING.md's atomicity entry, closed). Before, the
    // two halves ran here side by side, unawaited, and a refused link was a
    // pure delete.
    onRewireDependency?.(p.depId, p.newSuccId, p.kind)
    setPendingRewire(null)
  }

  function beginDependencyRewire({ dep, kind, predId, origSuccId }) {
    // Session 29 — rewiring UNLINKS the old dependency and LINKS a new one, so
    // it is a write on both halves. Dropping it on empty space deletes the
    // dependency outright, which makes an ungated rewire the most destructive
    // gesture on this screen.
    if (!canWrite) return
    const containerEl = scrollRef.current
    if (!containerEl) return
    setDepRewire({
      depId: dep.id, kind, predId, origSuccId,
      curX: 0, curY: 0,
    })
    function onMove(ev) {
      const el = scrollRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const x = ev.clientX - rect.left + el.scrollLeft - LABEL_W
      const y = ev.clientY - rect.top  + el.scrollTop  - HEADER_PX
      setDepRewire(d => d ? { ...d, curX: x, curY: y } : d)
    }
    function onUp(ev) {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      // Resolve drop target by walking up from the DOM element
      // under the cursor, same as beginDependencyDrag.
      const hit = document.elementFromPoint(ev.clientX, ev.clientY)
      let node = hit
      let targetKey = null
      while (node && node !== document.body) {
        if (node.dataset && node.dataset.rowBar) {
          targetKey = node.dataset.rowBar
          break
        }
        node = node.parentNode
      }
      const drop = resolveRewireDrop({ targetKey, kind, predId, origSuccId })
      if (drop.action === 'rewire') {
        // Valid rewire — ask first (ruling 7). commitRewire does the
        // unlink-then-link after "Replace link"; "Keep old link" writes nothing.
        setPendingRewire({ depId: dep.id, kind, predId, oldSuccId: origSuccId, newSuccId: drop.newSuccId })
      } else if (drop.action === 'disconnect') {
        // Dropped on empty space / self / wrong kind → disconnect, unchanged.
        onUnlinkDependency?.(dep.id)
      }
      // 'cancel': dropped back on the original successor — nothing to do.
      setDepRewire(null)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  // Dependency-drag handler — called by DetailBar's handle mousedown.
  // We resolve the target bar on mouseup via elementFromPoint and
  // walk up to find a data-row-key that matches the source kind.
  //
  // Session 29: the handle itself is withheld when !canWrite, so this is
  // already unreachable — the guard inside is defence in depth for the same
  // reason handleSave has one.
  function beginDependencyDrag({ fromKind, fromId, startX, startY }) {
    if (!canWrite) return
    setDepDrag({ fromKind, fromId, startX, startY, curX: startX, curY: startY })
    function onMove(ev) {
      // Translate viewport coords → scroll-container coords.
      const containerEl = scrollRef.current
      if (!containerEl) return
      const rect = containerEl.getBoundingClientRect()
      const x = ev.clientX - rect.left + containerEl.scrollLeft - LABEL_W
      const y = ev.clientY - rect.top  + containerEl.scrollTop  - HEADER_PX
      setDepDrag(d => d ? { ...d, curX: x, curY: y } : d)
    }
    function onUp(ev) {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      // Resolve drop target.
      const el = document.elementFromPoint(ev.clientX, ev.clientY)
      let node = el
      let targetKey = null
      while (node && node !== document.body) {
        if (node.dataset && node.dataset.rowBar) { targetKey = node.dataset.rowBar; break }
        node = node.parentNode
      }
      if (targetKey) {
        const [kind, id] = targetKey.split(':')
        if (kind === fromKind && id && id !== fromId) {
          if (kind === 'task')  onLinkTasks?.(fromId, id)
          if (kind === 'phase') onLinkPhases?.(fromId, id)
        }
      }
      setDepDrag(null)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  // Split dependencies into task-kind and phase-kind, and filter
  // to only those whose endpoints are currently visible rows
  // (collapsed phases hide their descendants, so deps that would
  // vanish behind a collapsed phase are skipped).
  const visibleDeps = useMemo(() => {
    const out = []
    for (const d of dependencies || []) {
      const kind = d.kind || 'task'
      const predIdx = kind === 'task'
        ? rowIndexByTaskId[d.predecessor_id]
        : rowIndexByPhaseId[d.predecessor_id]
      const succIdx = kind === 'task'
        ? rowIndexByTaskId[d.successor_id]
        : rowIndexByPhaseId[d.successor_id]
      if (predIdx == null || succIdx == null) continue
      out.push({ dep: d, kind, predIdx, succIdx })
    }
    return out
  }, [dependencies, rowIndexByTaskId, rowIndexByPhaseId])

  // Drag-to-create on the chart background of any row that
  // exposes a phase/asset hint. Bar-level drags handle their
  // own mousedown and stopPropagation so they don't reach here.
  function makeBackgroundMouseDown(row) {
    // Session 29 — a gesture, not a control. There is no button here to grey
    // out, so the honest treatment is to stop offering it: the drag simply
    // never starts, the row's `title` carries the reason on hover, and the
    // read-only banner above the timeline states it once, prominently.
    if (!canWrite) return undefined
    return function (e) {
      if (e.button !== 0) return
      const containerEl = e.currentTarget
      const rect = containerEl.getBoundingClientRect()
      const startX = e.clientX - rect.left
      let endX = startX
      let preview = null
      const previewEl = document.createElement('div')
      previewEl.style.position = 'absolute'
      previewEl.style.top = '4px'
      previewEl.style.bottom = '4px'
      // The drawn task's preview, on the kit's tokens (B3c): a tint of the
      // signal in a 1px dashed signal line, the control radius. Built
      // imperatively because it lives only for the drag.
      previewEl.style.borderRadius = 'var(--radius-control)'
      previewEl.style.backgroundColor = 'color-mix(in srgb, var(--color-signal) 25%, transparent)'
      previewEl.style.border = '1px dashed var(--color-signal)'
      previewEl.style.pointerEvents = 'none'
      previewEl.style.zIndex = '6'
      containerEl.appendChild(previewEl)
      function applyPreview() {
        const lo = Math.min(startX, endX)
        const hi = Math.max(startX, endX)
        previewEl.style.left = `${lo}px`
        previewEl.style.width = `${hi - lo}px`
        preview = { lo, hi }
      }
      applyPreview()
      function onMove(ev) {
        endX = ev.clientX - rect.left
        applyPreview()
      }
      function onUp() {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        previewEl.remove()
        if (!preview || preview.hi - preview.lo < MIN_DRAG_PX) return
        // S1 (ruling B8a, review round 1): the task covers every day cell
        // the drag swept, from the cell under one end of it to the cell
        // under the other (the weekend mask honoured), at least one day.
        // Its end date is the day AFTER the last cell, because a bar is drawn
        // up to the start of its end day (how the Timeline has always drawn
        // an end). It rounded each end to the nearest column edge; floored
        // (S1's first cut), the cell you let go on was never drawn and a drag
        // across two cells made a one-day task. `hi - 1`: letting go exactly
        // on a column edge does not take the next day.
        const startIdx  = dayIndexAtX(preview.lo, dayPx, dayMask?.mask)
        const endIdx    = Math.max(startIdx + 1, dayIndexAtX(preview.hi - 1, dayPx, dayMask?.mask) + 1)
        const startDate = addDays(span.start, startIdx)
        const endDate   = addDays(span.start, endIdx)
        // Asset row without a bar: set the asset's dates instead of creating a task
        if (row.assetRef && (!row.start || !row.end)) {
          onUpdateAsset?.(row.assetRef.id, {
            start_date: toIsoDate(startDate),
            due_date:   toIsoDate(endDate),
          })
          return
        }
        // VW1m (2026-10-16): the row's id alone; the Timeline reads what a
        // new task from it starts with (its phase, or its group's items).
        onCreateTaskFromDates(startDate, endDate, row.phaseHint || null)
      }
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    }
  }

  // ─── Task reparent drag (direct grip handler) ────────────
  //
  // After exhausting HTML5 DnD, React pointer events, and
  // window-level mousedown delegation — none of which worked
  // reliably in Electron on Windows — we use a dedicated grip
  // icon on each task row with a DIRECT onMouseDown handler.
  // This is unambiguous: the user clicks the grip, we start the
  // drag, no click/drag disambiguation, no event delegation,
  // no competing interactions.
  const [reparentHoverPhaseId, setReparentHoverPhaseId] = useState(null)
  const [reparentGhost, setReparentGhost] = useState(null)  // { x, y, label }
  const [dropZoneHover, setDropZoneHover] = useState(null)  // { phaseId, mouseX }
  // The row under the pointer, by its key, so the label half and the chart
  // half of a phase or task row light up together (TL-03: one row, one
  // hover — the label row's hover never painted, the chart row had none).
  // A visual state only: no click, drag or drop reads it. The drop-zone
  // rows keep their own shared hover, dropZoneHover above.
  const [hoverRowKey, setHoverRowKey] = useState(null)
  // W9 (B3c): the dependency a click asked to remove, while the kit Dialog
  // asks "Remove this dependency?" (it was window.confirm inside the SVG).
  const [askUnlinkId, setAskUnlinkId] = useState(null)
  const suppressNextClickRef = useRef(false)

  // ─── Drag preview state for ghost overlays ───────────────
  // phaseDragPreview: while a phase bar is being moved, this records
  //   the dragged phase id + the live deltaDays. We use it to render
  //   translucent ghost copies of every contained task / sub-phase
  //   bar at their shifted positions, so the user sees exactly where
  //   the whole subtree will land.
  const [phaseDragPreview, setPhaseDragPreview] = useState(null) // { phaseId, deltaDays }
  // reparentTaskPreview: while a task is being dragged (either by
  //   the grip handle or by the bar body), this records the task's
  //   id + its current dates + its current phase id. When combined
  //   with reparentHoverPhaseId, we render a task-shaped ghost in
  //   the target phase's row so the user knows where it would fall.
  const [reparentTaskPreview, setReparentTaskPreview] = useState(null) // { taskId, start, end, currentPhaseId }

  // BFS the phase tree to find every descendant of the dragged
  // phase. The dragged phase itself is included so callers can
  // check membership uniformly; the renderer skips it explicitly
  // because its own DetailBar already moves with the cursor.
  const phaseDragAffectedIds = useMemo(() => {
    if (!phaseDragPreview) return null
    const set = new Set([phaseDragPreview.phaseId])
    const stack = [phaseDragPreview.phaseId]
    while (stack.length) {
      const cur = stack.pop()
      for (const p of phases || []) {
        if (p.parent_phase_id === cur && !set.has(p.id)) {
          set.add(p.id)
          stack.push(p.id)
        }
      }
    }
    return set
  }, [phaseDragPreview, phases])

  // Find the best row index to anchor a reparent ghost in. We
  // prefer the drop-zone row of the target phase (it sits right
  // under the phase's children, which is where a reparented task
  // visually lands), then fall back to the phase row itself, then
  // the synthetic Unphased row for the __unphased__ sentinel.
  function findGhostRowForPhase(phaseId) {
    if (!phaseId) return -1
    if (phaseId === '__unphased__') {
      for (let i = 0; i < rows.length; i++) {
        if (rows[i].key === 'ph-unphased') return i
      }
      return -1
    }
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]
      if (r.kind === 'drop-zone' && r.phase?.id === phaseId) return i
    }
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]
      if (r.kind === 'phase' && r.phase?.id === phaseId) return i
    }
    return -1
  }

  function findPhaseIdAtPoint(x, y) {
    if (typeof document === 'undefined') return null
    const el = document.elementFromPoint(x, y)
    if (!el) return null
    let node = el
    while (node && node !== document.body) {
      if (node.dataset && node.dataset.phaseDropTarget) {
        return node.dataset.phaseDropTarget
      }
      node = node.parentElement
    }
    return null
  }

  // Build 6 (0150/0151): a task dropped on another row, by its bar or by the
  // grip in the label column. Grouped by phase the drop changes the task's
  // phase, one of its own fields, so it follows the task's own gate as its
  // bar's dates do (a reviewer's own task: tasks_update's own-task arm).
  // Grouped by an asset, scene, shot, level or experience it changes the
  // task's items, which stay the entity gate's (canWrite); grouped by team
  // there is no drop.
  const canDropTask = (task) => !!onMoveTaskToPhase
    && (groupBy === 'phase' && taskMove ? taskMove.canMove(task) : canWrite)

  function startTaskDrag(e, task) {
    // Reparenting a task writes phase_id. Same reasoning as
    // makeBackgroundMouseDown: a gesture cannot be greyed, so it is withdrawn.
    // VW1m (2026-10-16): and where a drop takes nothing (grouped by team,
    // no handler is given), there is no drag to start.
    if (!canDropTask(task)) return
    if (e.button !== 0) return
    // preventDefault here is CRITICAL: it blocks the browser's
    // default text-selection drag behavior so our mousemove
    // handlers get clean events.
    e.preventDefault()
    e.stopPropagation()
    const taskId = task.id
    const taskLabel = task.title || 'Untitled task'
    const startX = e.clientX
    const startY = e.clientY
    let active = false

    setReparentGhost({ x: e.clientX, y: e.clientY, label: taskLabel })

    // Seed the in-row ghost preview with the task's current dates.
    // The ghost only renders when reparentHoverPhaseId is set, so
    // it costs nothing if the user never crosses a different phase.
    const taskRowIdx = rowIndexByTaskId[taskId]
    const taskRow = taskRowIdx != null ? rows[taskRowIdx] : null
    if (taskRow && taskRow.start && taskRow.end) {
      setReparentTaskPreview({
        taskId,
        start: taskRow.start,
        end:   taskRow.end,
        // VW1m (2026-10-16): the row it sits in first — grouped by an item
        // kind, the task's own phase is never a row there.
        currentPhaseId: taskRow.phaseHint || task.phase_id || null,
      })
    }

    function onMove(ev) {
      if (!active) {
        const dx = ev.clientX - startX
        const dy = ev.clientY - startY
        if (Math.hypot(dx, dy) < 3) {
          setReparentGhost({ x: ev.clientX, y: ev.clientY, label: taskLabel })
          return
        }
        active = true
      }
      setReparentGhost({ x: ev.clientX, y: ev.clientY, label: taskLabel })
      const phaseId = findPhaseIdAtPoint(ev.clientX, ev.clientY)
      setReparentHoverPhaseId(phaseId)
    }

    function onUp(ev) {
      window.removeEventListener('mousemove', onMove, true)
      window.removeEventListener('mouseup',   onUp,   true)
      setReparentGhost(null)
      setReparentHoverPhaseId(null)
      setReparentTaskPreview(null)
      // Even without drag movement (i.e. just a click on the grip)
      // we still treat this as a reparent attempt if the cursor
      // happens to be over a different phase. Typically grip click
      // without moving doesn't make sense, so we just bail.
      if (!active) return
      suppressNextClickRef.current = true
      setTimeout(() => { suppressNextClickRef.current = false }, 250)
      const phaseId = findPhaseIdAtPoint(ev.clientX, ev.clientY)
      if (phaseId) {
        const targetPhaseId = phaseId === '__unphased__' ? null : phaseId
        onMoveTaskToPhase?.(taskId, targetPhaseId)
      }
    }

    window.addEventListener('mousemove', onMove, true)
    window.addEventListener('mouseup',   onUp,   true)
  }

  function handleRowClick(row) {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false
      return
    }
    // Post-overhaul S5d: a viewed bid version hands no handler down (nothing
    // opens over it), so each is optional. VW1m (2026-10-16): a header that
    // only groups opens nothing — it opened Edit phase on a stand-in phase
    // (a scene's, a level's, a team member's, a combination's id).
    if (row.kind === 'phase' && row.assetRef) onEditAsset?.(row.assetRef)
    else if (row.kind === 'phase' && row.phase && !row.groupOnly) onEditPhase?.(row.phase)
    if (row.kind === 'task'  && row.task)  onEditTask?.(row.task)
  }

  return (
    <>
    <div
      ref={scrollRef}
      id={DETAIL_PANEL_ID}
      role="tabpanel"
      aria-label="Gantt"
      className="flex-1 overflow-auto relative rb-tl-gantt"
    >
      <div className="flex" style={{ minWidth: LABEL_W + effectiveChartW }}>
        {/* Sticky label column. Its edge is the rule (TL-03: it was
            #292524 on #1c1917, 1.15:1 — no edge at all). */}
        <div
          className="flex-shrink-0 sticky left-0 z-20 rb-tl-gutter"
          style={{ width: LABEL_W }}
        >
          <div
            className="flex items-end px-3 pb-2 sticky top-0 z-10 rb-tl-gutter-head"
            style={{ height: HEADER_PX }}
          >
            <span className="text-label uppercase rb-tl-gutter-title">
              Phase / Task
            </span>
          </div>
          {rows.length === 0 ? (
            <div
              className="flex items-center justify-center text-center px-4 text-dense rb-tl-gutter-empty"
              style={{ height: 80 }}
            >
              {canWrite ? 'No phases yet — click + Phase' : 'No phases yet'}
            </div>
          ) : rows.map((r) => {
            const depth = r.depth || 0
            const INDENT_UNIT = 14

            // ─── Drop-zone row (bottom of expanded phase) ───
            if (r.kind === 'drop-zone') {
              const dzPhaseId = r.phase?.id || null
              const isDzHover = dropZoneHover?.phaseId === dzPhaseId
              const isReparentHoverDz = reparentHoverPhaseId === dzPhaseId
              return (
                <div
                  key={r.key}
                  data-phase-drop-target={dzPhaseId || undefined}
                  onMouseEnter={() => setDropZoneHover({ phaseId: dzPhaseId, mouseX: null })}
                  onMouseLeave={() => setDropZoneHover(prev =>
                    prev?.phaseId === dzPhaseId ? null : prev
                  )}
                  onClick={() => {
                    if (!canWrite) return
                    if (suppressNextClickRef.current) return
                    // Label-gutter click: no cursor X, so open
                    // the editor with no preset dates.
                    onNewTaskInPhase?.(dzPhaseId, null, null)
                  }}
                  className="relative flex items-center transition-colors rb-tl-dz"
                  data-writable={canWrite ? 'true' : 'false'}
                  data-hover={isDzHover ? 'true' : 'false'}
                  data-drop-hover={isReparentHoverDz ? 'true' : 'false'}
                  style={{
                    height: rowPx,
                    paddingLeft: 8 + depth * INDENT_UNIT + 20,
                    paddingRight: 8,
                    // Session 29: denied stays dimmed and never lights up on
                    // hover, so it reads as unavailable rather than as
                    // something that failed to respond.
                    //
                    // 🚨 Phase 2 (2026-08-10) — Audrey: "i am not seeing the
                    // blank line below the existing tasks for a user to place a
                    // new task." The row was never missing and was never gated
                    // away: buildRows pushes it unconditionally and is not even
                    // passed canWrite. It was INVISIBLE. #78716c at opacity 0.4
                    // over the #1c1917 label column composites to #413c39 —
                    // 1.61:1, under the 3:1 floor for a UI component and far
                    // under 4.5:1 for text.
                    //
                    // Worse, BOTH branches of the old expression resolved to
                    // 0.4 at rest, so the allowed and denied states were pixel
                    // identical and the S29 "greyed with a reason" treatment
                    // had no signal to carry. Allowed now rests at full opacity
                    // (the colours below keep it faint, which is what she asked
                    // for — "the faint + new task in the left side table"), and
                    // denied keeps the dimming, so the two finally differ.
                    // (The dimming, the hover tint, the drop-target fill and
                    // the rule under the row are `.rb-tl-dz` in
                    // rabbitTimeline.css: B3 moved them there unchanged, B3c
                    // put them on tokens — allowed reads ink-2, denied the
                    // disabled ink, so the two still differ.)
                  }}
                  aria-disabled={canWrite ? undefined : 'true'}
                  title={canWrite ? newTaskRowTitle : writeReason || undefined}
                >
                  {/* The icon is a glyph (the 3:1 floor), the LABEL text
                      (4.5:1): their inks are the sheet's, `.rb-tl-dz-icon`
                      and `.rb-tl-dz-label`. */}
                  <Plus
                    className="w-3 h-3 mr-1.5 rb-tl-dz-icon"
                  />
                  <span
                    className="text-dense italic rb-tl-dz-label"
                  >
                    New task…
                  </span>
                </div>
              )
            }

            // Phase-row drop target id. Real phases use their uuid;
            // the synthetic "Unphased" row gets __unphased__; any
            // task or unknown row is not a drop target at all.
            const dropTargetId =
              r.kind === 'phase'
                ? (r.phase?.id || (r.key === 'ph-unphased' ? '__unphased__' : null))
                : null
            const isHoverTarget =
              dropTargetId != null && reparentHoverPhaseId === dropTargetId
            const isTaskRow = r.kind === 'task' && !!r.task
            // Build 6: a task row's click edits what its task's gate lets this
            // person change (a reviewer's own task), as the task window does.
            const taskWritable = isTaskRow && (taskMove ? taskMove.canMove(r.task) : canWrite)
            return (
              <div
                key={r.key}
                data-phase-drop-target={dropTargetId || undefined}
                draggable={false}
                className="relative flex items-center transition-colors rb-tl-row"
                data-shape={r.kind !== 'phase' ? 'task' : r.isSubgroup ? 'subgroup' : 'phase'}
                data-grab={isTaskRow && canDropTask(r.task) ? 'true' : 'false'}
                data-drop-hover={isHoverTarget ? 'true' : 'false'}
                data-hover={hoverRowKey === r.key ? 'true' : 'false'}
                style={{
                  height: rowPx,
                  paddingLeft: (6 + depth * INDENT_UNIT + 20),
                  paddingRight: 8,
                  userSelect: 'none',
                }}
                onMouseEnter={() => setHoverRowKey(r.key)}
                onMouseLeave={() => setHoverRowKey(k => (k === r.key ? null : k))}
                onMouseDown={isTaskRow ? (e) => startTaskDrag(e, r.task) : undefined}
                onClick={() => handleRowClick(r)}
                title={isTaskRow
                  // Grouped by scene, a task linked outside the active list
                  // says first what it points at (Audrey's rule of
                  // 2026-10-02: it reads as not assigned, its link kept).
                  // VW1m (2026-10-16): a drop moves it to another row of any
                  // grouping but team's (a phase, or a row's items).
                  ? ([r.tooltip, taskWritable
                      ? (canDropTask(r.task) ? 'Click to edit · drag to move to another row' : 'Click to edit')
                      // S5d: "Click to view" only where a click opens the task.
                      : (onEditTask ? 'Click to view' : null)].filter(Boolean).join('\n') || undefined)
                  // A scene or shot row (group by scene): its name and the
                  // shot list that holds it (post-overhaul S3c, D10).
                  : (r.tooltip || undefined)}
              >
                {/* Collapse chevron — always visible on phase rows
                    so the user can hide the "+ New task" drop-zone
                    of an empty phase too. */}
                {r.kind === 'phase' && r.phase && (
                  <button
                    type="button"
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation()
                      onToggleCollapse?.(r.phase)
                    }}
                    className="absolute flex items-center justify-center rounded-control rb-tl-row-chevron"
                    style={{
                      left: 4 + depth * INDENT_UNIT,
                      top: (rowPx - 16) / 2,
                      width: 16,
                      height: 16,
                      zIndex: 2,
                    }}
                    title={r.collapsed ? 'Expand' : 'Collapse'}
                  >
                    {r.collapsed
                      ? <ChevronRight className="w-3 h-3" />
                      : <ChevronDown  className="w-3 h-3" />}
                  </button>
                )}
                <span
                  className="text-dense truncate rb-tl-row-label"
                >
                  {r.label}
                </span>
              </div>
            )
          })}
        </div>

        {/* Chart area */}
        <div className="relative" style={{ width: effectiveChartW }}>
          {/* Time axis */}
          <div
            className="relative sticky top-0 z-10 rb-tl-axis"
            style={{ height: HEADER_PX }}
          >
            {ticks.map(tick => {
              // A hidden day is never a tick (buildAxisTicks skips it, given
              // the mask); this skip stays as well, so a call that lost the
              // mask cannot draw a hidden day's tick (S1 review round 1). A
              // label that does not fit is null and its line stays.
              if (dayMask && dayMask.mask[tick.offset]?.hidden) return null
              return (
                <div
                  key={tick.key}
                  className="absolute top-0 bottom-0 px-1 rb-tl-axis-tick"
                  data-major={tick.major ? 'true' : 'false'}
                  style={{
                    left: dayToX(tick.offset),
                    display: 'flex',
                    flexDirection: 'column',
                  }}
                >
                  {tick.topLabel && (
                    <span
                      className="text-dense whitespace-nowrap rb-tl-axis-top"
                      style={{ marginTop: 4, lineHeight: 1 }}
                    >
                      {tick.topLabel}
                    </span>
                  )}
                  <span style={{ flex: 1 }} />
                  <span
                    className="text-dense whitespace-nowrap rb-tl-axis-label"
                    style={{ marginBottom: 4 }}
                  >
                    {tick.label}
                  </span>
                </div>
              )
            })}
          </div>

          {/* Body — grid + bars */}
          <div
            data-chart-body
            className="relative"
            style={{ height: Math.max(80, rows.length * rowPx) }}
          >
            {/* Grid + weekend tint + month / quarter boundaries */}
            {dayPx >= 4 && Array.from({ length: totalDays + 1 }, (_, i) => {
              const d = addDays(span.start, i)
              const dow = d.getDay()
              const isWeek = dow === 1
              const isWeekend = dow === 0 || dow === 6
              // S1 (ruling B8b): with weekends hidden, a month whose 1st is a
              // Saturday or Sunday takes its bold line on its first shown day
              // (the header's month label goes there too, buildAxisTicks).
              const isMonthStart = isMonthStartShown(d, hideWeekends)
              const isQuarterStart = isMonthStart && [0, 3, 6, 9].includes(d.getMonth())
              // Month-1st boundaries are always drawn as bold lines in
              // week + day views so months are clearly divided.
              // Quarter-1st boundaries are bold in quarter + month views.
              const isMajorBoundary =
                (isMonthStart && (zoomId === 'week' || zoomId === 'day')) ||
                (isQuarterStart && (zoomId === 'quarter' || zoomId === 'month'))
              const majorLine = isMajorBoundary && (
                <div
                  key={`g-${i}`}
                  className="absolute top-0 bottom-0 pointer-events-none rb-tl-grid-major"
                  style={{
                    left: dayToX(i),
                    width: 1,
                  }}
                />
              )
              // In day view we paint a soft tint on the entire weekend
              // column so the user can spot Sat/Sun at a glance. A 1st on a
              // weekend keeps its month's line over the tint (S1: the tint
              // alone was drawn, so the header's bold tick had no line under
              // it).
              if (zoomId === 'day' && !hideWeekends && isWeekend) {
                return [
                  <div
                    key={`wk-${i}`}
                    className="absolute top-0 bottom-0 pointer-events-none rb-tl-weekend"
                    data-day={dow === 0 ? 'sun' : 'sat'}
                    style={{
                      left: dayToX(i),
                      width: dayPx,
                    }}
                  />,
                  majorLine,
                ]
              }
              if (dayMask && dayMask.mask[i]?.hidden) return null
              if (majorLine) return majorLine
              // In quarter view, also draw lighter month-1st lines so
              // months within each quarter are visibly separated.
              if (isMonthStart && zoomId === 'quarter') {
                return (
                  <div
                    key={`g-${i}`}
                    className="absolute top-0 bottom-0 pointer-events-none rb-tl-grid-month"
                    style={{
                      left: dayToX(i),
                      width: 1,
                    }}
                  />
                )
              }
              if (dayPx < 8 && !isWeek) return null
              return (
                <div
                  key={`g-${i}`}
                  className="absolute top-0 bottom-0 pointer-events-none rb-tl-grid"
                  data-week={isWeek ? 'true' : 'false'}
                  style={{
                    left: dayToX(i),
                    width: 1,
                  }}
                />
              )
            })}

            {/* Today line */}
            {todayDays >= 0 && todayDays <= totalDays && (!dayMask || !dayMask.mask[todayDays]?.hidden) && (
              <div
                className="absolute top-0 bottom-0 pointer-events-none rb-tl-today"
                style={{
                  left: dayToX(todayDays),
                  width: Math.max(2, dayPx > 8 ? 2 : 1),
                  zIndex: 5,
                }}
                title="Today"
              />
            )}

            {/* Milestone vertical lines + diamonds */}
            {milestones.map(ms => {
              const msDate = parseDate(ms.date)
              if (!msDate) return null
              const msDays = daysBetween(span.start, msDate)
              if (msDays < 0 || msDays > totalDays) return null
              if (dayMask && dayMask.mask[msDays]?.hidden) return null
              const msX = dayToX(msDays)
              // B3c: the key date's own colour reaches the sheet as data
              // (`--rb-tl-ms`, the minimap's spelling); the warning amber
              // without one is the sheet's fallback. The glow and the dark
              // 1.5px edge went (§3.3; TL-20).
              return (
                <div key={`ms-${ms.id}`} className="absolute top-0 pointer-events-none" style={{ left: msX, zIndex: 8 }}>
                  {/* Vertical dashed line */}
                  <div
                    className="absolute rb-tl-ms-line"
                    style={{
                      top: 0,
                      bottom: 0,
                      left: 0,
                      width: 1.5,
                      height: rows.length * rowPx,
                      '--rb-tl-ms': ms.color,
                    }}
                  />
                  {/* Diamond marker at top */}
                  <div
                    className="pointer-events-auto rb-tl-ms"
                    // S5d: the pointer only where a click opens the key date
                    // (a viewed bid version's open nothing): the sheet's.
                    data-opens={onEditMilestone ? 'true' : 'false'}
                    onClick={() => !ms.isProjectBound && onEditMilestone?.(ms)}
                    title={`${ms.title}${ms.description ? ' — ' + ms.description : ''}${ms.isProjectBound ? ' (project bound)' : ''}`}
                    style={{
                      position: 'absolute',
                      top: -1,
                      left: -6,
                      width: 13,
                      height: 13,
                      transform: 'rotate(45deg)',
                      zIndex: 9,
                      '--rb-tl-ms': ms.color,
                    }}
                  />
                </div>
              )
            })}

            {/* Empty hint */}
            {rows.length === 0 && (
              <div
                className="absolute inset-0 flex items-center justify-center text-center px-6 text-dense italic rb-tl-chart-empty"
              >
                {/* Session 29 — the empty state was instructions. Telling a
                    read-only user to "drag on the overview to draw a task" and
                    then not letting them is the same complaint that started
                    this investigation, just phrased as help text. */}
                {canWrite
                  ? 'Click + Phase or drag on the overview above to draw a task'
                  : (writeReason || 'Nothing scheduled on this project yet.')}
              </div>
            )}

            {/* Row backgrounds + bars */}
            {rows.map((r, i) => {
              // Drop-zone rows: hoverable empty space at the bottom
              // of an expanded phase. Shows a ghost task bar + "+"
              // hint on hover. Clicking creates a new task in the
              // phase. Dragging a task onto it also reparents.
              if (r.kind === 'drop-zone') {
                const dzPhaseId = r.phase?.id || null
                const isDzHover = dropZoneHover?.phaseId === dzPhaseId
                const isReparentHoverDz = reparentHoverPhaseId === dzPhaseId
                // The ghost is the task a click here makes. Post-overhaul S1
                // (review round 1, ruling B8a's picture): it starts on the day
                // cell under the pointer and spans the seven days "+ New task"
                // proposes, the weekend mask honoured, so it shows where the
                // click lands. It was centred on the pointer and 7 × dayPx
                // wide. Review round 2: exactly those seven days at every
                // zoom (a 60px minimum made it 7.5 days at Month and 15 at
                // Quarter; its label truncates instead), never past the
                // chart's end, and — with no pointer (a task dragged over the
                // gutter's row) — centred on today through the weekend mask.
                const mouseXInChart = isDzHover && dropZoneHover?.mouseX != null
                  ? dropZoneHover.mouseX
                  : null
                const ghostDay = mouseXInChart != null ? dayIndexAtX(mouseXInChart, dayPx, dayMask?.mask) : null
                const ghostFrom = ghostDay != null ? ghostDay : Math.max(0, todayDays)
                const ghostSpan = dayToX(ghostFrom + 7) - dayToX(ghostFrom)
                const ghostLeft = ghostDay != null
                  ? dayToX(ghostDay)
                  : (isReparentHoverDz ? Math.max(0, dayToX(ghostFrom) - ghostSpan / 2) : 0)
                const ghostWidth = Math.max(0, Math.min(ghostSpan, effectiveChartW - ghostLeft))
                return (
                  <div
                    key={r.key}
                    data-phase-drop-target={dzPhaseId || undefined}
                    onMouseMove={(e) => {
                      // Track cursor X within the chart area so the
                      // ghost bar can follow it.
                      const rect = e.currentTarget.getBoundingClientRect()
                      const x = e.clientX - rect.left
                      setDropZoneHover({ phaseId: dzPhaseId, mouseX: x })
                    }}
                    onMouseEnter={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect()
                      const x = e.clientX - rect.left
                      setDropZoneHover({ phaseId: dzPhaseId, mouseX: x })
                    }}
                    onMouseLeave={() => setDropZoneHover(prev =>
                      prev?.phaseId === dzPhaseId ? null : prev
                    )}
                    onClick={(e) => {
                      if (!canWrite) return
                      if (suppressNextClickRef.current) return
                      // Derive start date from the click X and
                      // propose a 7-day duration. The editor opens
                      // with these dates prefilled so the user can
                      // tweak.
                      const rect = e.currentTarget.getBoundingClientRect()
                      const clickX = e.clientX - rect.left
                      // S1 (ruling B8a): the day cell under the pointer. It
                      // rounded to the nearest column edge, so a click past
                      // a cell's middle made the task on the next day.
                      const clickDays = dayIndexAtX(clickX, dayPx, dayMask?.mask)
                      const startDate = addDays(span.start, clickDays)
                      const endDate   = addDays(startDate, 7)
                      onNewTaskInPhase?.(dzPhaseId, startDate, endDate)
                    }}
                    className="absolute left-0 right-0 rb-tl-chart-dz"
                    data-writable={canWrite ? 'true' : 'false'}
                    data-hover={isDzHover ? 'true' : 'false'}
                    data-drop-hover={isReparentHoverDz ? 'true' : 'false'}
                    style={{
                      top: i * rowPx,
                      height: rowPx,
                    }}
                    aria-disabled={canWrite ? undefined : 'true'}
                    title={canWrite ? undefined : writeReason || undefined}
                  >
                    {/* Session 29 — the affordance here is a GHOST BAR that
                        appears under the cursor, not a labelled control. There
                        is nothing to grey out: a dimmed "+ New task" ghost
                        following the mouse and then doing nothing on click is
                        the S23 defect, not a fix for it. So when denied the
                        ghost is simply not drawn and the row's title carries
                        the reason. */}
                    {(isDzHover || isReparentHoverDz) && canWrite && (
                      <div
                        className="absolute rounded-control flex items-center justify-center pointer-events-none rb-tl-dz-ghost"
                        style={{
                          left: ghostLeft,
                          width: ghostWidth,
                          top: 4,
                          height: rowPx - 8,
                        }}
                      >
                        <span
                          className="text-dense italic truncate px-2 rb-tl-dz-ghost-label"
                        >
                          + New task
                        </span>
                      </div>
                    )}
                  </div>
                )
              }

              // Chart-area drop target id — mirrors the left-pane
              // logic so a bar dragged over a chart row registers as
              // hovering that phase. Phase rows use their own id;
              // task rows use their parent phase id (so dragging onto
              // a sibling task lands in the same phase). The synthetic
              // "Unphased" row maps to __unphased__.
              const chartDropTargetId =
                r.kind === 'phase'
                  ? (r.phase?.id || (r.key === 'ph-unphased' ? '__unphased__' : null))
                  : r.kind === 'task'
                    ? (r.phaseHint || (r.task?.phase_id) || '__unphased__')
                    : null
              const isChartHoverTarget =
                chartDropTargetId != null && reparentHoverPhaseId === chartDropTargetId
              return (
                <div
                  key={r.key}
                  data-phase-drop-target={chartDropTargetId || undefined}
                  className="absolute left-0 right-0 rb-tl-chart-row"
                  data-shape={r.kind !== 'phase' ? 'task' : r.isSubgroup ? 'subgroup' : 'phase'}
                  data-drop-hover={isChartHoverTarget ? 'true' : 'false'}
                  data-hover={hoverRowKey === r.key ? 'true' : 'false'}
                  style={{
                    top: i * rowPx,
                    height: rowPx,
                  }}
                  onMouseEnter={() => setHoverRowKey(r.key)}
                  onMouseLeave={() => setHoverRowKey(k => (k === r.key ? null : k))}
                  onMouseDown={r.kind === 'asset' ? undefined : makeBackgroundMouseDown(r)}
                >
                  {r.kind === 'phase' && r.start && r.end && (
                    <DetailBar
                      row={r}
                      span={span}
                      dayPx={dayPx}
                      rowPx={rowPx}
                      dayToX={dayToX}
                      label={r.label}
                      phaseStyle
                      subgroupStyle={!!r.isSubgroup}
                      assetRef={r.assetRef || null}
                      onUpdatePhase={onUpdatePhase}
                      onUpdateAsset={onUpdateAsset}
                      onMovePhaseAndChildren={onMovePhaseAndChildren}
                      onEditPhase={onEditPhase}
                      onEditAsset={onEditAsset}
                      onBeginDependencyDrag={r.isSubgroup ? null : beginDependencyDrag}
                      onPhaseDragChange={setPhaseDragPreview}
                      canWrite={canWrite}
                      writeReason={writeReason}
                    />
                  )}
                  {r.kind === 'task' && r.start && r.end && (
                    <DetailBar
                      row={r}
                      span={span}
                      dayPx={dayPx}
                      rowPx={rowPx}
                      dayToX={dayToX}
                      label={r.label}
                      critical={criticalSet.has(r.task?.id)}
                      onUpdateTask={onUpdateTask}
                      onUpdatePhase={onUpdatePhase}
                      onEditTask={onEditTask}
                      onBeginDependencyDrag={beginDependencyDrag}
                      parentPhase={r.task?.phase_id ? phasesById[r.task.phase_id] : null}
                      currentPhaseId={chartDropTargetId}
                      onReparentHoverChange={setReparentHoverPhaseId}
                      findPhaseIdAtPoint={findPhaseIdAtPoint}
                      onMoveTaskToPhase={onMoveTaskToPhase}
                      onTaskBarDragChange={setReparentTaskPreview}
                      canWrite={canWrite}
                      writeReason={writeReason}
                      canMove={taskMove ? taskMove.canMove(r.task) : canWrite}
                      moveReason={taskMove ? taskMove.reasonFor(r.task) : writeReason}
                      canDrop={canDropTask(r.task)}
                    />
                  )}
                </div>
              )
            })}

            {/* Phase-drag ghost overlay — when the user is moving a
                phase bar, every task and sub-phase inside it gets a
                translucent ghost copy at the live shifted position so
                the user knows exactly where the whole subtree will
                land before releasing. The dragged phase row itself is
                skipped because its own DetailBar already moves under
                the cursor. */}
            {phaseDragPreview && phaseDragAffectedIds && (
              <div
                className="absolute left-0 right-0 top-0 pointer-events-none"
                style={{ height: Math.max(80, rows.length * rowPx), zIndex: 8 }}
              >
                {rows.map((r, i) => {
                  if (r.kind === 'phase' && r.phase?.id === phaseDragPreview.phaseId) return null
                  let belongs = false
                  if (r.kind === 'phase' && r.phase && phaseDragAffectedIds.has(r.phase.id)) belongs = true
                  if (r.kind === 'task'  && r.phaseHint && phaseDragAffectedIds.has(r.phaseHint)) belongs = true
                  if (!belongs) return null
                  if (!r.start || !r.end) return null
                  const offsetDays = daysBetween(span.start, r.start) + phaseDragPreview.deltaDays
                  const lengthDays = Math.max(0.5, daysBetween(r.start, r.end))
                  const left  = dayToX(offsetDays)
                  const right = dayToX(offsetDays + lengthDays)
                  const width = Math.max(6, right - left)
                  const isPhase = r.kind === 'phase'
                  return (
                    <div
                      key={`pdg-${r.key}`}
                      className="absolute rounded-control rb-tl-ghost"
                      style={{
                        top:  i * rowPx + (isPhase ? 3 : 5),
                        height: isPhase ? rowPx - 6 : rowPx - 10,
                        left,
                        width,
                      }}
                    />
                  )
                })}
              </div>
            )}

            {/* Task reparent ghost — when the user is dragging a task
                (via grip OR bar) and hovering over a different phase
                row, draw a task-shaped ghost in the target phase's
                drop-zone (or phase row if no drop-zone exists) at the
                task's current dates, so the user can see where it
                would slot in. */}
            {reparentTaskPreview && reparentHoverPhaseId &&
              reparentHoverPhaseId !== reparentTaskPreview.currentPhaseId &&
              (() => {
                const targetIdx = findGhostRowForPhase(reparentHoverPhaseId)
                if (targetIdx < 0) return null
                if (!reparentTaskPreview.start || !reparentTaskPreview.end) return null
                const offsetDays = daysBetween(span.start, reparentTaskPreview.start)
                const lengthDays = Math.max(0.5, daysBetween(reparentTaskPreview.start, reparentTaskPreview.end))
                const left  = dayToX(offsetDays)
                const right = dayToX(offsetDays + lengthDays)
                const width = Math.max(6, right - left)
                return (
                  <div
                    className="absolute rounded-control pointer-events-none rb-tl-reparent-ghost"
                    style={{
                      top: targetIdx * rowPx + 5,
                      height: rowPx - 10,
                      left,
                      width,
                      zIndex: 9,
                    }}
                  />
                )
              })()}

            {/* Containment tree lines — subtle connectors drawn
                from each phase bar down into each of its direct
                child task / sub-phase bars, so the user can see
                at a glance which tasks belong to which phase. */}
            <ContainmentOverlay
              rows={rows}
              span={span}
              dayPx={dayPx}
              rowPx={rowPx}
              dayToX={dayToX}
              chartW={effectiveChartW}
              chartH={Math.max(80, rows.length * rowPx)}
            />

            {/* Dependency overlay — SVG layer on top of the bars,
                showing curved arrows + an animated light pulse.
                Drag previews are passed in so dep endpoints can
                follow the ghost of a moving task / phase. */}
            <DependencyOverlay
              visibleDeps={visibleDeps}
              rows={rows}
              span={span}
              dayPx={dayPx}
              rowPx={rowPx}
              dayToX={dayToX}
              chartW={effectiveChartW}
              chartH={Math.max(80, rows.length * rowPx)}
              depDrag={depDrag}
              depRewire={depRewire}
              onUnlinkDependency={canWrite ? onUnlinkDependency : null}
              onAskUnlink={canWrite ? setAskUnlinkId : null}
              onBeginDepRewire={canWrite ? beginDependencyRewire : null}
              canWrite={canWrite}
              taskDragPreview={reparentTaskPreview}
              phaseDragPreview={phaseDragPreview}
              phaseDragAffectedIds={phaseDragAffectedIds}
            />
            {pendingRewire && (
              <DependencyRewireModal
                description={describeRewire({ ...pendingRewire, taskById, phaseById: phasesById })}
                onConfirm={() => commitRewire(pendingRewire)}
                onCancel={() => setPendingRewire(null)}
              />
            )}
          </div>
        </div>
      </div>

      {/* Floating reparent drag ghost — follows the pointer while
          the user is dragging a task onto another phase row. */}
      {reparentGhost && (
        <div
          className="fixed pointer-events-none rounded-control text-dense rb-tl-reparent-chip"
          style={{
            left: reparentGhost.x + 12,
            top:  reparentGhost.y + 12,
            padding: '4px 10px',
            zIndex: 9999,
            maxWidth: 280,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {reparentGhost.label}
        </div>
      )}
    </div>

    {/* W9 (B3c): "Remove this dependency?" on the kit Dialog, a sibling of
        the pane so no click inside it reaches the pane's handlers. Still
        INSIDE the write gate (S29): the arrow asks only when canWrite, and
        the answer is checked against it again before anything is removed. */}
    {askUnlinkId && (
      <Dialog
        width="confirm"
        title="Remove this dependency?"
        onClose={() => setAskUnlinkId(null)}
        footer={(
          <>
            <Button autoFocus onClick={() => setAskUnlinkId(null)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                const id = askUnlinkId
                setAskUnlinkId(null)
                if (canWrite) onUnlinkDependency?.(id)
              }}
            >
              Remove dependency
            </Button>
          </>
        )}
      />
    )}
    </>
  )
}

// ============================================================
// ContainmentOverlay — tree lines drawn INSIDE the chart area
// ============================================================
//
// For each phase row we draw:
//
//     ╔══════ PHASE BAR ══════╗
//     ║                        ║
//     ╚═══╦════════════════════╝
//         ║
//         ╠══▶ [ child task 1 ]
//         ║
//         ╠══▶ [ child task 2 ]
//         ║
//         ╚══▶ [ child sub-phase ]
//
// A solid rail drops from inside the phase bar down through all
// of its *contained* bars, with an L-elbow and a real triangle
// arrowhead into each child's left edge.
//
// "Contained" means: any row whose depth is strictly > the
// phase's depth AND not inside a sub-phase of this phase. Asset
// rows are pass-through — their tasks still count as children
// of the phase. Sub-phases are themselves children (their own
// subtree is drawn by their own rail when the outer loop gets
// to them).
function ContainmentOverlay({ rows, span, dayPx, rowPx, dayToX, chartW, chartH }) {
  if (!dayToX) dayToX = (d) => d * dayPx
  // B3c: a 40% screen of the ink into the paper (3.5:1), the structure
  // receding under the dependency links (ink-2, 8.49:1) it shares the chart
  // with — it was stone-300, brighter than any link, and at ink-3 the two
  // grey line families read as one.
  const LINE_COLOR = 'color-mix(in srgb, var(--color-ink) 40%, var(--color-paper))'
  const LINE_WIDTH = 1.6
  const SHADOW_COLOR = 'var(--color-paper)'
  const RAIL_INSET = 22            // how far inside the phase bar the rail starts
  const ARROW_GAP  = 4             // gap between elbow tip and child bar

  // Find all contained bars for the phase at phaseIdx.
  function findContainedBars(phaseIdx) {
    const phaseRow = rows[phaseIdx]
    const phaseDepth = phaseRow.depth || 0
    const out = []
    let j = phaseIdx + 1
    while (j < rows.length) {
      const r = rows[j]
      const d = r.depth || 0
      if (d <= phaseDepth) break
      if (r.kind === 'phase') {
        // Sub-phase: direct child. Record it, then SKIP its
        // subtree — the sub-phase's own rail will handle its
        // descendants.
        if (r.start && r.end) out.push(j)
        const subDepth = d
        j++
        while (j < rows.length && (rows[j].depth || 0) > subDepth) j++
        continue
      }
      if (r.kind === 'task' && r.start && r.end) {
        // Task: direct child whether at depth+1 or at depth+2
        // through an asset (asset rows have no bar so we visually
        // drill through them).
        out.push(j)
      }
      j++
    }
    return out
  }

  const rails = []
  for (let i = 0; i < rows.length; i++) {
    const phaseRow = rows[i]
    if (phaseRow.kind !== 'phase') continue
    if (!phaseRow.start || !phaseRow.end) continue
    if (phaseRow.collapsed) continue  // collapsed phase hides its subtree

    const containedIdxs = findContainedBars(i)
    if (containedIdxs.length === 0) continue

    // Rail origin X: start a bit inside the phase bar so the
    // line reads as "coming out of the phase" (matches the
    // user's mockup). Clamp so it never exits the phase span.
    const phaseLeftX  = dayToX(daysBetween(span.start, phaseRow.start))
    const phaseRightX = dayToX(daysBetween(span.start, phaseRow.end))
    const railX = Math.min(phaseLeftX + RAIL_INSET, phaseRightX - 4)

    // Rail Y: starts at the bottom of the phase bar, ends at
    // the row-center of the last contained bar.
    const phaseBarBottom = i * rowPx + (rowPx - 3)
    const lastIdx = containedIdxs[containedIdxs.length - 1]
    const railBot = lastIdx * rowPx + rowPx / 2

    const elbows = []
    for (const childIdx of containedIdxs) {
      const child = rows[childIdx]
      const childLeft = dayToX(daysBetween(span.start, child.start))
      const childY = childIdx * rowPx + rowPx / 2
      // Tip of the elbow sits just before the child's left edge.
      const tipX = Math.max(railX + 10, childLeft - ARROW_GAP)
      elbows.push({ childKey: child.key, x1: railX, y1: childY, x2: tipX, y2: childY })
    }

    rails.push({
      key: `contain-${phaseRow.key}`,
      railX,
      railTop: phaseBarBottom,
      railBot,
      elbows,
    })
  }

  if (rails.length === 0) {
    return (
      <svg
        className="absolute top-0 left-0 pointer-events-none"
        width={chartW}
        height={chartH}
        style={{ zIndex: 3, overflow: 'visible' }}
      />
    )
  }

  return (
    <svg
      className="absolute top-0 left-0 pointer-events-none"
      width={chartW}
      height={chartH}
      style={{ zIndex: 3, overflow: 'visible' }}
    >
      <defs>
        {/* Triangle arrowhead for containment elbows — neutral
            stone so it doesn't compete with orange/cyan
            dependency arrows. */}
        <marker
          id="rabbit-contain-arrow"
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" fill={LINE_COLOR} />
        </marker>
      </defs>

      {rails.map(rail => (
        <g key={rail.key}>
          {/* Dark shadow underlay so the rail reads on any bg */}
          <path
            d={
              `M ${rail.railX} ${rail.railTop} L ${rail.railX} ${rail.railBot} ` +
              rail.elbows.map(e => `M ${e.x1} ${e.y1} L ${e.x2} ${e.y2}`).join(' ')
            }
            fill="none"
            stroke={SHADOW_COLOR}
            strokeWidth={LINE_WIDTH + 2}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={0.85}
          />

          {/* The vertical rail itself */}
          <line
            x1={rail.railX}
            y1={rail.railTop}
            x2={rail.railX}
            y2={rail.railBot}
            stroke={LINE_COLOR}
            strokeWidth={LINE_WIDTH}
            strokeLinecap="round"
          />

          {/* A small anchor dot where the rail exits the phase bar */}
          <circle
            cx={rail.railX}
            cy={rail.railTop}
            r={2.4}
            fill={LINE_COLOR}
          />

          {/* Elbows — one horizontal line into each child with
              a real triangle arrowhead at the tip */}
          {rail.elbows.map((e, idx) => (
            <line
              key={`${rail.key}-e-${idx}`}
              x1={e.x1}
              y1={e.y1}
              x2={e.x2}
              y2={e.y2}
              stroke={LINE_COLOR}
              strokeWidth={LINE_WIDTH}
              strokeLinecap="round"
              markerEnd="url(#rabbit-contain-arrow)"
            />
          ))}
        </g>
      ))}
    </svg>
  )
}

// ============================================================
// DependencyOverlay — SVG arrows + animated "light pulse"
// ============================================================
//
// Renders one <path> per visible dependency as an L-shaped
// elbow from the source bar's right edge to the target bar's
// left edge, plus a small glowing dot that travels the path via
// <animateMotion> to give the user a sense of flow direction.
// The rubber-band preview (while dragging a new dep) is a
// dashed line following the cursor.
//
// Colors (UI overhaul B3c, TL-14 — the palette decision is in the hand-off):
//   a link is ink-2 (the ink at 72%), keyed on its kind in THIS component,
//   never by a CSS `stroke` rule (which would override the attribute):
//   task → task   solid
//   phase → phase dashed (5 3)
//   They were orange (#fb923c) and cyan (#22d3ee); cyan was the one cool hue
//   in the chrome. The rubber band while a link is drawn is the signal: the
//   one active state.
function DependencyOverlay({
  visibleDeps, rows, span, dayPx, rowPx, dayToX, chartW, chartH,
  depDrag, depRewire,
  onUnlinkDependency, onBeginDepRewire, onAskUnlink,
  canWrite = true,
  taskDragPreview, phaseDragPreview, phaseDragAffectedIds,
}) {
  if (!dayToX) dayToX = (d) => d * dayPx
  const TASK_COLOR  = 'var(--color-ink-2)'
  const PHASE_COLOR = 'var(--color-ink-2)'
  const DASH_BY_KIND = { phase: '5 3', task: undefined }
  const DRAW_COLOR  = 'var(--color-signal)'

  // Live drag delta (days) to apply to a row's endpoints so the
  // dependency line follows the ghost of a moving task / phase.
  // Returns 0 for rows not touched by an active drag.
  function rowDeltaDays(row) {
    if (!row) return 0
    if (taskDragPreview && row.kind === 'task' && row.task?.id === taskDragPreview.taskId) {
      return taskDragPreview.deltaDays || 0
    }
    if (phaseDragPreview && phaseDragAffectedIds) {
      if (row.kind === 'phase' && row.phase && phaseDragAffectedIds.has(row.phase.id)) {
        return phaseDragPreview.deltaDays || 0
      }
      if (row.kind === 'task' && row.phaseHint && phaseDragAffectedIds.has(row.phaseHint)) {
        return phaseDragPreview.deltaDays || 0
      }
    }
    return 0
  }

  const edges = []
  for (const { dep, kind, predIdx, succIdx } of visibleDeps) {
    const predRow = rows[predIdx]
    const succRow = rows[succIdx]
    if (!predRow?.start || !predRow?.end) continue
    if (!succRow?.start || !succRow?.end) continue
    const predDelta = rowDeltaDays(predRow)
    const succDelta = rowDeltaDays(succRow)
    const x1 = dayToX(daysBetween(span.start, predRow.end)   + predDelta)
    const y1 = predIdx * rowPx + rowPx / 2
    // If this dep is the one currently being rewired, make its
    // head follow the cursor instead of its original successor.
    const rewiring = depRewire && depRewire.depId === dep.id
    const x2 = rewiring
      ? depRewire.curX
      : dayToX(daysBetween(span.start, succRow.start) + succDelta)
    const y2 = rewiring
      ? depRewire.curY
      : succIdx * rowPx + rowPx / 2
    edges.push({
      id: dep.id, dep, kind,
      x1, y1, x2, y2,
      predId: kind === 'task' ? dep.predecessor_id : dep.predecessor_id,
      succId: kind === 'task' ? dep.successor_id   : dep.successor_id,
      rewiring: !!rewiring,
    })
  }

  // Curved arrow path — a cubic Bezier that leaves the predecessor
  // going right, sweeps through the vertical gap, and lands on the
  // successor going right again. The control-point offset scales
  // with both horizontal AND vertical distance so short/near
  // connections stay tight and long/distant ones flow gracefully.
  //
  // When the successor is LEFT of the predecessor (a backflow
  // dependency — rare but legal) we bow the curve OUT horizontally
  // so it doesn't crash through the bars: both control points get
  // pushed to the right of x1 by a generous margin, creating a
  // lazy loop.
  function buildPath(x1, y1, x2, y2) {
    const dx = x2 - x1
    const dy = y2 - y1
    if (dx >= 0) {
      // Forward flow: S-curve. Control-point horizontal offset is
      // half the horizontal gap, with a floor of 24px so even near-
      // coincident endpoints get a visible arc.
      const cxOffset = Math.max(24, Math.abs(dx) * 0.5)
      const cx1 = x1 + cxOffset
      const cx2 = x2 - cxOffset
      return `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`
    }
    // Backflow: bow the curve to the right of both endpoints.
    const loopOut = Math.max(40, Math.abs(dy) * 0.6 + 20)
    const cx1 = x1 + loopOut
    const cx2 = x2 + loopOut
    return `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`
  }

  return (
    <svg
      className="absolute top-0 left-0 pointer-events-none"
      width={chartW}
      height={chartH}
      style={{ zIndex: 4, overflow: 'visible' }}
    >
      <defs>
        {/* Arrowheads — one per kind */}
        <marker
          id="rabbit-dep-arrow-task"
          viewBox="0 0 10 10"
          refX="9" refY="5"
          markerWidth="6" markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" fill={TASK_COLOR} />
        </marker>
        <marker
          id="rabbit-dep-arrow-phase"
          viewBox="0 0 10 10"
          refX="9" refY="5"
          markerWidth="6" markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" fill={PHASE_COLOR} />
        </marker>

        {/* Radial gradients for the glowing pulse dot — center
            is near-white, fading through the kind's accent
            color, fading to fully transparent at the edge. */}
        <radialGradient id="rabbit-pulse-glow-task" cx="50%" cy="50%" r="50%">
          <stop offset="0%"   stopColor="var(--color-ink)" stopOpacity="1" />
          <stop offset="25%"  stopColor="var(--color-ink)" stopOpacity="0.95" />
          <stop offset="55%"  stopColor={TASK_COLOR} stopOpacity="0.75" />
          <stop offset="100%" stopColor={TASK_COLOR} stopOpacity="0" />
        </radialGradient>
        <radialGradient id="rabbit-pulse-glow-phase" cx="50%" cy="50%" r="50%">
          <stop offset="0%"   stopColor="var(--color-ink)" stopOpacity="1" />
          <stop offset="25%"  stopColor="var(--color-ink)" stopOpacity="0.95" />
          <stop offset="55%"  stopColor={PHASE_COLOR} stopOpacity="0.75" />
          <stop offset="100%" stopColor={PHASE_COLOR} stopOpacity="0" />
        </radialGradient>

        {/* Soft Gaussian blur for an extra bloom behind the dot. */}
        <filter id="rabbit-pulse-blur" x="-200%" y="-200%" width="500%" height="500%">
          <feGaussianBlur stdDeviation="1.6" />
        </filter>
      </defs>

      {edges.map(e => {
        const d = buildPath(e.x1, e.y1, e.x2, e.y2)
        const stroke = e.kind === 'phase' ? PHASE_COLOR : TASK_COLOR
        const marker = e.kind === 'phase'
          ? 'url(#rabbit-dep-arrow-phase)'
          : 'url(#rabbit-dep-arrow-task)'
        const glowId = e.kind === 'phase'
          ? 'url(#rabbit-pulse-glow-phase)'
          : 'url(#rabbit-pulse-glow-task)'
        return (
          <g key={e.id}>
            {/* Shadow underlay so the arrow reads against busy bars */}
            <path
              d={d}
              fill="none"
              stroke="var(--color-paper)"
              strokeWidth={3.2}
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={0.9}
            />
            {/* Main arrow — click-to-delete */}
            <path
              d={d}
              fill="none"
              stroke={stroke}
              strokeDasharray={DASH_BY_KIND[e.kind]}
              strokeWidth={1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
              markerEnd={marker}
              className="rb-tl-dep"
              data-writable={canWrite ? 'true' : 'false'}
              style={{ pointerEvents: 'stroke' }}
              onClick={(ev) => {
                ev.stopPropagation()
                // Session 29 — the confirm() must be INSIDE the gate. Asking
                // "Remove this dependency?", taking a yes, and then doing
                // nothing is the S23 "the button does nothing" bug with an
                // extra step.
                if (!canWrite) return
                // W9 (B3c): asked on the kit Dialog DetailPane renders (an
                // SVG cannot hold one); still inside the gate above.
                onAskUnlink?.(e.id)
              }}
            >
              <title>{canWrite ? 'Click to remove dependency' : 'Dependency (read only)'}</title>
            </path>

            {/* Grab handle at the arrow head — draggable to rewire
                or disconnect. The visible target is the arrow head
                marker itself (a colored triangle); this circle is
                an invisible hit zone sitting on top so the user can
                grab the colored arrow tip without us drawing an
                extra ring around it. */}
            {canWrite && (
            <circle
              cx={e.x2}
              cy={e.y2}
              r={7}
              fill="transparent"
              stroke="none"
              style={{ pointerEvents: 'all', cursor: 'grab' }}
              onMouseDown={(ev) => {
                ev.preventDefault()
                ev.stopPropagation()
                onBeginDepRewire?.({
                  dep: e.dep,
                  kind: e.kind,
                  predId: e.predId,
                  origSuccId: e.succId,
                })
              }}
            >
              <title>Drag to rewire — drop on empty space to disconnect</title>
            </circle>
            )}

            {/* Animated pulse — skipped while this dep is being
                rewired so the flowing dot doesn't chase the cursor
                unpleasantly. */}
            {!e.rewiring && (
              <>
                {/* Outer blurred bloom — big and soft, trails behind */}
                <circle r={7} fill={glowId} filter="url(#rabbit-pulse-blur)">
                  <animateMotion dur="2.2s" repeatCount="indefinite" path={d} />
                  <animate
                    attributeName="opacity"
                    values="0;0.9;0.9;0"
                    keyTimes="0;0.12;0.88;1"
                    dur="2.2s"
                    repeatCount="indefinite"
                  />
                </circle>
                {/* Inner gradient-filled dot — crisp center of light */}
                <circle r={4} fill={glowId}>
                  <animateMotion dur="2.2s" repeatCount="indefinite" path={d} />
                  <animate
                    attributeName="opacity"
                    values="0;1;1;0"
                    keyTimes="0;0.1;0.9;1"
                    dur="2.2s"
                    repeatCount="indefinite"
                  />
                </circle>
                {/* Tiny solid core in the ink so the head reads sharp */}
                <circle r={1.3} fill="var(--color-ink)">
                  <animateMotion dur="2.2s" repeatCount="indefinite" path={d} />
                  <animate
                    attributeName="opacity"
                    values="0;1;1;0"
                    keyTimes="0;0.1;0.9;1"
                    dur="2.2s"
                    repeatCount="indefinite"
                  />
                </circle>
              </>
            )}
          </g>
        )
      })}

      {/* Rubber-band preview while dragging to create a new dep */}
      {depDrag && (
        <line
          x1={depDrag.startX}
          y1={depDrag.startY}
          x2={depDrag.curX}
          y2={depDrag.curY}
          stroke={DRAW_COLOR}
          strokeWidth={1.8}
          strokeDasharray="4 4"
          strokeLinecap="round"
        />
      )}
    </svg>
  )
}

// ============================================================
// DetailBar — bar with live drag preview, edge resize handles
// ============================================================

function DetailBar({
  row, span, dayPx, rowPx, dayToX, label,
  critical, phaseStyle, subgroupStyle,
  assetRef,
  onUpdateTask, onUpdatePhase, onUpdateAsset, onMovePhaseAndChildren,
  onEditTask, onEditPhase, onEditAsset,
  onBeginDependencyDrag,
  parentPhase,
  // Reparent hooks — only passed for task bars. When present, the
  // drag handler tracks which phase row the cursor is currently
  // over and, on release, moves the task to that phase (in addition
  // to committing any horizontal date shift).
  currentPhaseId,
  onReparentHoverChange,
  findPhaseIdAtPoint,
  onMoveTaskToPhase,
  // Drag-preview callbacks — fire { ... } during a live drag and
  // null on release. DetailPane reads these to render translucent
  // ghost overlays for child tasks (phase drag) or for the target
  // phase row (task reparent drag).
  onPhaseDragChange,
  onTaskBarDragChange,
  canWrite = true, writeReason = null,
  // Build 6 (0150/0151): moving and resizing the bar — its own dates — and
  // the sentence when that is refused. A task bar is handed its task's gate
  // (a reviewer's own task moves); a phase's is canWrite. A drop on another
  // row is `canDrop`, DetailPane's canDropTask (grouped by phase the task's
  // gate, by an item kind canWrite). Everything else the bar does stays
  // canWrite: the dependency grip and widening the phase a dragged task left.
  canMove = canWrite, moveReason = writeReason, canDrop = canWrite,
}) {
  if (!dayToX) dayToX = (d) => d * dayPx
  // Live drag state — kept local so parent doesn't re-render
  // every mousemove during a drag.
  const [drag, setDrag] = useState(null) // null | {start, end, mode}
  const [hover, setHover] = useState(false)
  const [pendingExtend, setPendingExtend] = useState(null) // {patch, phaseId, newPhaseStart, newPhaseEnd}

  // The dependency-drag dot sits OUTSIDE the bar's bounding box
  // (right of the resize grab), so moving the mouse from the bar
  // toward the dot triggers onMouseLeave on the bar before the
  // cursor reaches the dot. To keep the dot reachable we delay
  // the hover-off by ~180ms, and the dot itself maintains hover
  // state while the cursor is over it.
  const hoverLeaveTimerRef = useRef(null)
  function scheduleHoverOff() {
    if (hoverLeaveTimerRef.current) clearTimeout(hoverLeaveTimerRef.current)
    hoverLeaveTimerRef.current = setTimeout(() => {
      setHover(false)
      hoverLeaveTimerRef.current = null
    }, 180)
  }
  function cancelHoverOff() {
    if (hoverLeaveTimerRef.current) {
      clearTimeout(hoverLeaveTimerRef.current)
      hoverLeaveTimerRef.current = null
    }
  }
  useEffect(() => () => {
    if (hoverLeaveTimerRef.current) clearTimeout(hoverLeaveTimerRef.current)
  }, [])

  // Dep-handle mousedown: delegates to the pane's begin handler,
  // passing the source id + origin point in chart-container coords.
  function onDepHandleDown(e) {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    if (!onBeginDependencyDrag) return
    const srcId = phaseStyle ? row.phase?.id : row.task?.id
    if (!srcId) return
    const kind = phaseStyle ? 'phase' : 'task'
    // Origin point for the rubber-band line: right edge of the
    // current bar, vertically centered on the row. We compute it
    // from the bar's own rect to stay zoom-accurate.
    const barEl = e.currentTarget.parentNode
    const chartArea = barEl.closest('[data-chart-body]')
    if (!chartArea) return
    const barRect = barEl.getBoundingClientRect()
    const areaRect = chartArea.getBoundingClientRect()
    const startX = barRect.right - areaRect.left
    const startY = barRect.top + barRect.height / 2 - areaRect.top
    onBeginDependencyDrag({ fromKind: kind, fromId: srcId, startX, startY })
  }

  const start = drag?.start || row.start
  const end   = drag?.end   || row.end

  const offsetDays = daysBetween(span.start, start)
  const lengthDays = Math.max(0.5, daysBetween(start, end))
  const left  = dayToX(offsetDays)
  const right = dayToX(offsetDays + lengthDays)
  const width = Math.max(6, right - left)

  // The bar's tone, named: its shape (data-shape), its status
  // (data-status), whether a task is on the critical path
  // (data-critical) and, for a subgroup with no status of its own, its
  // lifecycle from the row's live, drag-aware dates (data-life). A
  // subgroup is status-driven when it has a status and date-driven when
  // it has none, so it carries one of the two, never both. The palette
  // those name is `.rb-tl-tone` in rabbitTimeline.css (UI overhaul B3),
  // transcribed unchanged from the barTone() it replaces.
  const toneStatus = (subgroupStyle
    ? (row?.assetRef?.status || row?.phase?.status)
    : (phaseStyle ? row?.phase?.status : row?.task?.status)) || undefined
  const toneLife = subgroupStyle && !toneStatus ? lifecycleState(start, end) : undefined
  // VW1m (2026-10-16): a header that only groups (a scene's, shot's,
  // level's, experience's or team member's dates) is drawn and does not
  // move or open: it moved and opened as a phase, by its own id. An asset's
  // row keeps its asset's dates and its asset editor.
  const fixed = !!(phaseStyle && row.groupOnly && !assetRef)

  function onMouseDown(e) {
    if (e.button !== 0) return
    e.stopPropagation()
    const rect = e.currentTarget.getBoundingClientRect()
    const offsetX = e.clientX - rect.left
    const isLeftEdge  = offsetX < EDGE_GRAB_PX
    const isRightEdge = offsetX > rect.width - EDGE_GRAB_PX
    const mode = isLeftEdge ? 'resize-start' : isRightEdge ? 'resize-end' : 'move'

    const origStart = row.start
    const origEnd   = row.end
    const startMouseX = e.clientX
    let moved = false
    let liveStart = origStart
    let liveEnd   = origEnd
    // Track which phase row the cursor is currently over so we can
    // reparent the task on release if it ended up over a different
    // phase. Only relevant for task bars in move mode.
    // Build 6: a drop on another row changes the task's phase (grouped by
    // phase: its own field, the task's gate) or its items (the entity gate):
    // canDrop says which, from DetailPane.
    const canReparent =
      canDrop && !phaseStyle && row.task && mode === 'move' &&
      typeof findPhaseIdAtPoint === 'function' &&
      typeof onMoveTaskToPhase === 'function'
    let lastHoverPhaseId = null

    // Seed the in-row reparent ghost preview at drag start so the
    // moment the user crosses into another phase row, the ghost
    // is ready to render. Also seeded for non-reparent task drags
    // so the DependencyOverlay can follow the task's live offset
    // with dep lines even when reparenting isn't in play.
    const isTaskMoveDrag =
      !phaseStyle && row.task && mode === 'move' && typeof onTaskBarDragChange === 'function'
    if (isTaskMoveDrag) {
      onTaskBarDragChange({
        taskId: row.task.id,
        start:  origStart,
        end:    origEnd,
        currentPhaseId,
        deltaDays: 0,
      })
    }

    function onMove(ev) {
      // Session 29 — a read-only caller may still CLICK a bar to open it for
      // viewing, but may not drag it. Returning before `moved` is ever set
      // leaves onUp on its click path, so click-to-view keeps working while
      // move and resize simply never engage. Gating onMouseDown instead would
      // have taken the read affordance away with the write one.
      // Build 6: the bar's own gate (canMove), a reviewer's own task's included.
      if (!canMove || fixed) return
      const dx = ev.clientX - startMouseX
      if (Math.abs(dx) > MIN_DRAG_PX) moved = true
      const ddays = Math.round(dx / dayPx)
      let newStart = origStart
      let newEnd   = origEnd
      if (mode === 'move') {
        newStart = addDays(origStart, ddays)
        newEnd   = addDays(origEnd, ddays)
      } else if (mode === 'resize-start') {
        newStart = addDays(origStart, ddays)
        if (newStart >= newEnd) newStart = addDays(newEnd, -1)
      } else if (mode === 'resize-end') {
        newEnd = addDays(origEnd, ddays)
        if (newEnd <= newStart) newEnd = addDays(newStart, 1)
      }
      liveStart = newStart
      liveEnd   = newEnd
      setDrag({ start: newStart, end: newEnd, mode })

      // Phase drag preview: only fires for phase bars in MOVE mode.
      // Carries the live deltaDays so DetailPane can render ghost
      // copies of every contained task / sub-phase at the shifted
      // offset.
      if (phaseStyle && row.phase && mode === 'move' && typeof onPhaseDragChange === 'function') {
        onPhaseDragChange({ phaseId: row.phase.id, deltaDays: ddays })
      }

      // Task drag preview: fires for task bars in MOVE mode. Carries
      // the live deltaDays so the DependencyOverlay can shift any
      // dep endpoints touching this task with the ghost. Reparent
      // info stays on the payload for the reparent ghost renderer.
      if (isTaskMoveDrag) {
        onTaskBarDragChange({
          taskId: row.task.id,
          start:  origStart,
          end:    origEnd,
          currentPhaseId,
          deltaDays: ddays,
        })
      }

      // Reparent-hover tracking. We walk the DOM under the cursor to
      // find the nearest data-phase-drop-target ancestor. If it's a
      // different phase from the task's current parent, we light it
      // up via the parent pane's hover state.
      if (canReparent) {
        const hit = findPhaseIdAtPoint(ev.clientX, ev.clientY)
        lastHoverPhaseId = hit
        // Only highlight when the hovered phase differs from the
        // task's current parent — same-phase hover is a no-op visually.
        if (hit && hit !== currentPhaseId) {
          onReparentHoverChange?.(hit)
        } else {
          onReparentHoverChange?.(null)
        }
      }
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      setDrag(null)
      if (canReparent) onReparentHoverChange?.(null)
      // Clear preview overlays regardless of which path commits
      // below — the drag is over.
      if (phaseStyle && row.phase && mode === 'move' && typeof onPhaseDragChange === 'function') {
        onPhaseDragChange(null)
      }
      if (isTaskMoveDrag) {
        onTaskBarDragChange(null)
      }
      if (!moved) {
        if (phaseStyle && assetRef) onEditAsset?.(assetRef)
        else if (phaseStyle && row.phase && !fixed) onEditPhase?.(row.phase)
        else if (!phaseStyle && row.task) onEditTask?.(row.task)
        return
      }
      const patch = { start_date: toIsoDate(liveStart), end_date: toIsoDate(liveEnd) }

      // Asset bars: commit date updates via the asset adapter.
      if (phaseStyle && assetRef) {
        const assetPatch = { start_date: toIsoDate(liveStart), due_date: toIsoDate(liveEnd) }
        onUpdateAsset?.(assetRef.id, assetPatch)
        return
      }

      // Phase bars: just commit. No clamping — phases ARE the
      // container, so they can move freely.
      //
      // MOVE mode also drags every task inside the phase (and inside
      // its sub-phases) by the same delta, so each task keeps its
      // offset within the phase. RESIZE modes only change the phase
      // boundary — children stay put — so they keep using the plain
      // onUpdatePhase path.
      if (phaseStyle && row.phase) {
        if (mode === 'move' && typeof onMovePhaseAndChildren === 'function') {
          const deltaDays = daysBetween(origStart, liveStart)
          onMovePhaseAndChildren(row.phase.id, deltaDays, patch)
        } else {
          onUpdatePhase?.(row.phase.id, patch)
        }
        return
      }

      // Task bars: if the cursor ended over a different phase row,
      // reparent the task FIRST. We pass a null phase id for the
      // "Unphased" sentinel so the adapter clears the field.
      if (!phaseStyle && row.task) {
        if (canReparent && lastHoverPhaseId && lastHoverPhaseId !== currentPhaseId) {
          const targetPhaseId = lastHoverPhaseId === '__unphased__' ? null : lastHoverPhaseId
          onMoveTaskToPhase?.(row.task.id, targetPhaseId)
          // Skip the date-update / phase-extend flow when the user
          // reparented — they intended to move to a different phase,
          // not nudge dates within the original one.
          return
        }
      }

      // Task bars: enforce containment. If the task got pushed
      // outside its parent phase's window we surface a confirmation
      // modal asking the user whether to widen the phase.
      if (!phaseStyle && row.task) {
        const ph = parentPhase
        const phStart = parseDate(ph?.start_date)
        const phEnd   = parseDate(ph?.end_date)
        if (ph && phStart && phEnd) {
          const outsideStart = liveStart < phStart
          const outsideEnd   = liveEnd   > phEnd
          if (outsideStart || outsideEnd) {
            // Stash both options on the modal so the user can pick.
            setPendingExtend({
              taskPatch:     patch,
              phaseId:       ph.id,
              newPhaseStart: outsideStart ? toIsoDate(liveStart) : ph.start_date,
              newPhaseEnd:   outsideEnd   ? toIsoDate(liveEnd)   : ph.end_date,
              taskTitle:     row.task.title || 'Untitled task',
              phaseName:     ph.name || 'Untitled phase',
              clampedPatch: {
                start_date: toIsoDate(outsideStart ? phStart : liveStart),
                end_date:   toIsoDate(outsideEnd   ? phEnd   : liveEnd),
              },
            })
            return
          }
        }
        onUpdateTask?.(row.task.id, patch)
      }
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const dataRowBar = phaseStyle
    ? (row.phase ? `phase:${row.phase.id}` : undefined)
    : (row.task  ? `task:${row.task.id}`   : undefined)

  return (
    <div
      onMouseDown={onMouseDown}
      onMouseEnter={() => { cancelHoverOff(); setHover(true) }}
      onMouseLeave={scheduleHoverOff}
      data-row-bar={dataRowBar}
      className="absolute flex items-center px-2 rounded-control rb-tl-tone rb-tl-bar"
      data-shape={subgroupStyle ? 'subgroup' : phaseStyle ? 'phase' : 'task'}
      data-status={toneStatus}
      data-life={toneLife}
      data-critical={critical ? 'true' : 'false'}
      data-writable={canMove && !fixed ? 'true' : 'false'}
      style={{
        left, width,
        top: subgroupStyle ? 4 : (phaseStyle ? 3 : 5),
        height: subgroupStyle ? rowPx - 8 : (phaseStyle ? rowPx - 6 : rowPx - 10),
      }}
      title={fixed
        ? `${label} · ${lengthDays.toFixed(1)}d`
        : canWrite
        ? `${label} · ${lengthDays.toFixed(1)}d · drag to move · drag edges to resize · click to edit · drag the right-edge dot to link a dependency`
        // Build 6: a reviewer's own task — its dates move, nothing else does.
        : canMove
        ? `${label} · ${lengthDays.toFixed(1)}d · drag to move · drag edges to resize · click to edit`
        // "click to view" only where a click opens something (S5d: a viewed
        // bid version's bars open nothing).
        : [label, `${lengthDays.toFixed(1)}d`, (phaseStyle ? (assetRef ? onEditAsset : onEditPhase) : onEditTask) ? 'click to view' : null, moveReason || 'read only'].filter(Boolean).join(' · ')}
    >
      {/* Edge resize cursor hints — the ew-resize cursor is a promise that the
          edge can be dragged, so it must not be shown to a read-only caller. */}
      <div className="absolute left-0 top-0 bottom-0 rb-tl-bar-edge" style={{ width: EDGE_GRAB_PX }} />
      <div className="absolute right-0 top-0 bottom-0 rb-tl-bar-edge" style={{ width: EDGE_GRAB_PX }} />
      {width > 32 && (
        /* 🚨 THE TWO TRUE-ARMS ARE IDENTICAL AND THE TERNARY STAYS. T0 left it
           as the marker that a distinction was intended: phase bars used to be
           set at 700 weight, in capitals, with wide tracking — a combination
           §3.1 retires, because capitals belong to the Label step alone and a
           phase NAME is not a label. (Spelled out in words rather than as the
           three class names, so this comment does not move three rows of the
           §7 audit; that table greps raw source and counts prose.) Choosing a
           replacement is design work on the surface B3 owns, so T2 measured
           the problem instead of inventing one.

           MEASURED, and it changes the question. A phase bar and a subgroup
           bar are NOT typographically identical twins with nothing else
           between them — four other channels still separate them, and all
           four are in this component:

             border-style   subgroup DASHED, phase solid          (:3787)
             border-width   1.5px vs 2px                          (:3785)
             box-shadow     phase carries a 1px dark ring, subgroup none (:3786)
             geometry       phase `top: 3 / height: rowPx - 6`,
                            subgroup `top: 4 / height: rowPx - 8` (:3782)

           ⚠️ A FIFTH CHANNEL WAS CLAIMED HERE AND IT DOES NOT HOLD IN THE
           DEFAULT CASE, AND THE LINE NUMBER TOOK THREE GOES. `barTone` is at
           :5808 — an earlier draft of this comment cited :5762, a blank line
           inside another function's header, and its correction cited :5790,
           which is a comment line inside `lifecycleState`. It does branch on
           `subgroupStyle` first, but two of its arms are byte-identical: a
           subgroup with an UNRECOGNISED status string (:5820) and a phase with
           the default `not_started` (:5835) both return
           `{ bg:'#1c1917', border:'#78716c', fg:'#d6d3d1' }`.
           ⚠️ That is the only collision, and an earlier draft generalised it
           into "the palette separates them only once a status is set", which
           is backwards: a subgroup with NO status falls through to the
           date-based ladder at :5823, and all three of its outcomes differ
           from the phase default on at least the foreground. So the palette
           does separate them in the common case; it collides in one narrow
           combination. The four channels above were verified and stand.

           The dashed border alone reads at a glance. So what the old capitals
           and wide tracking added was a FIFTH signal, not the only one, and
           the app is not short of one here.

           📌 AND WALKTHROUGH 30 SAYS SOMETHING STRONGER THAN ANYONE
           MEASURED: that the change left phase and TASK bars looking "the
           same". Live on Salt Hours they differ on five channels — weight 600
           against 400 (this very ternary), border 2px against 1px, the dark
           ring, height 28 against 24, and a different palette. Walkthrough 34
           corrects it for her.

           What this expression does still say — and it is the part worth
           keeping — is that a PARENT bar (phase or subgroup) is 600 and a TASK
           bar is 400. That distinction is live, it is the one §3.1 can
           express with two weights, and collapsing the ternary to
           `(phaseStyle || subgroupStyle) ? 'font-semibold' : ''` would say it
           more plainly at the cost of the marker. Audrey rules; walkthrough 34
           asks her. Until then, nothing here is silently tidied away.

           📌 UI overhaul B3 (stage 1, the state extraction): the ternary is
           now two NAMED rules in rabbitTimeline.css, one per arm (the label
           of a `[data-shape="subgroup"]` bar and of a `[data-shape="phase"]`
           bar, both 600), so the marker survives un-collapsed. The four
           channels above and barTone's palette moved there too, values
           unchanged; the line numbers above are the pre-B3 file's.

           📌 B3c (stage 2): the 2px phase edge, its dark ring and the
           subgroup's 1.5px went (§3.3, one hairline; a subgroup keeps its
           DASH). A phase is now told from a task by its row's band on both
           halves, its taller box, this 600 and its palette; the ternary and
           its two named rules stay, the marker unchanged. */
        <span
          className="text-dense truncate pointer-events-none overflow-hidden rb-tl-bar-label"
        >
          {label}
        </span>
      )}
      {/* Dependency-drag handle — sits OUTSIDE the bar, just past
          its right edge, so it no longer overlaps the 6px resize
          grab zone at the bar's right edge. B3c: the signal for either
          kind (it was orange for task→task and cyan for phase→phase);
          the kind shows in the link it draws, solid or dashed. Its look
          is `.rb-tl-dep-handle` in rabbitTimeline.css. */}
      {/* Session 29 — withheld from a read-only caller. This is a hover-revealed
          GRIP, not a persistent control: a greyed dot that only materialises
          when you hover and then refuses to drag teaches nothing, and the bar's
          own title already carries the reason. Greying is for controls that are
          visible at rest; this one is not. */}
      {/* 🚨 Phase 2 (2026-08-10) — ...and withheld when there is no handler to
          receive it. DetailPane passes `onBeginDependencyDrag={r.isSubgroup ?
          null : beginDependencyDrag}`, and every non-phase grouping mode
          (team, asset, scene, level, experience) pushes its grouping rows with
          isSubgroup: true. The grip was gated only on `hover && canWrite`, so
          in those modes it appeared on hover, said "Drag to link a dependency",
          and did nothing at all — onDepHandleDown bails at `if
          (!onBeginDependencyDrag) return`.
          That is Audrey's exact reported symptom — "i was able to grab the line
          from the dependency task but i could not attach it to another" — so
          even though her report was the cloud write failure, a second live path
          to the same experience is not something to leave standing. */}
      {hover && canWrite && onBeginDependencyDrag && (
        <div
          onMouseDown={onDepHandleDown}
          onMouseEnter={() => { cancelHoverOff(); setHover(true) }}
          onMouseLeave={scheduleHoverOff}
          className="absolute rounded-full rb-tl-dep-handle"
          style={{
            right: -22,
            top: '50%',
            transform: 'translateY(-50%)',
            width: 14,
            height: 14,
            cursor: 'crosshair',
            zIndex: 6,
          }}
          title="Drag to link a dependency"
        />
      )}

      {/* Phase-extend confirmation modal — fired when the user
          drags a task outside its parent phase's window. */}
      {pendingExtend && (
        <PhaseExtendModal
          pendingExtend={pendingExtend}
          canExtend={canWrite}
          extendReason={writeReason}
          onCancel={() => setPendingExtend(null)}
          onClampTask={() => {
            onUpdateTask?.(row.task.id, pendingExtend.clampedPatch)
            setPendingExtend(null)
          }}
          onExtendPhase={() => {
            // Build 6: a phase is the entity gate's (a reviewer moving their
            // own task may clamp it, not widen the phase).
            if (!canWrite) return
            onUpdatePhase?.(pendingExtend.phaseId, {
              start_date: pendingExtend.newPhaseStart,
              end_date:   pendingExtend.newPhaseEnd,
            })
            onUpdateTask?.(row.task.id, pendingExtend.taskPatch)
            setPendingExtend(null)
          }}
        />
      )}
    </div>
  )
}

// ============================================================
// PhaseExtendModal — confirms what to do when a task gets dragged
// outside its parent phase's window. Two outcomes:
//   • Clamp task back to the phase boundary (default), or
//   • Extend the parent phase to cover the new task dates.
// ============================================================
// Build 6: `canExtend` / `extendReason` — widening the phase writes the
// phase, the entity gate's; refused (a reviewer's own task), Extend phase is
// greyed with the sentence and Clamp task is what is left.
function PhaseExtendModal({ pendingExtend, onCancel, onClampTask, onExtendPhase, canExtend = true, extendReason = null }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ backgroundColor: 'rgba(28, 25, 23, 0.78)' }}
      onClick={onCancel}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="rounded-control flex flex-col w-full max-w-md"
        style={{ backgroundColor: '#292524', border: '1px solid #fb923c' }}
      >
        <div
          className="flex items-center gap-2 px-3 py-2"
          style={{ borderBottom: '1px solid #fb923c', backgroundColor: '#7c2d12' }}
        >
          <AlertTriangle className="w-3.5 h-3.5" style={{ color: '#fed7aa' }} />
          <span className="text-label uppercase font-semibold" style={{ color: '#fed7aa' }}>
            Task outside phase window
          </span>
        </div>
        <div className="px-4 py-4 flex flex-col gap-3 text-dense" style={{ color: '#d6d3d1' }}>
          <p>
            <span style={{ color: '#fb923c' }}>{pendingExtend.taskTitle}</span> sits outside
            the dates of its phase <span style={{ color: '#fb923c' }}>{pendingExtend.phaseName}</span>.
            Tasks must stay inside the phase window.
          </p>
          <p style={{ color: '#a8a29e' }}>
            New phase dates if extended: {pendingExtend.newPhaseStart} → {pendingExtend.newPhaseEnd}
          </p>
        </div>
        <div className="flex items-center justify-end gap-2 px-4 py-3" style={{ borderTop: '1px solid #44403c', backgroundColor: '#1c1917' }}>
          <button
            type="button"
            onClick={onClampTask}
            className="px-3 py-1.5 text-dense rounded-control transition-colors"
            style={{ color: '#a8a29e', backgroundColor: 'transparent', border: '1px solid #44403c' }}
          >
            Clamp task
          </button>
          <GatedAction allowed={canExtend} reason={extendReason}>
            <button
              type="button"
              onClick={onExtendPhase}
              className="px-3 py-1.5 text-dense rounded-control transition-colors"
              // V2 (C6): cream #fff7ed on the signal #ea580c is 3.35:1. The
              // kit primary's own pair — white on signal-fill, 5.18:1 — until
              // this dialog's chrome is decided (B3d question 6).
              style={{ color: 'var(--color-on-fill)', backgroundColor: 'var(--color-signal-fill)', border: '1px solid var(--color-signal-fill)' }}
            >
              Extend phase
            </button>
          </GatedAction>
        </div>
      </div>
    </div>
  )
}

// ============================================================
// TaskEditor modal — phase form now has dates; task form now
// has a phase selector
// ============================================================

// Session 29 — `canWrite` false makes this a READ-ONLY viewer rather than
// blocking it outright. A reviewer could always open a phase or key date to
// read its dates, and taking that away would be a capability regression
// dressed up as a permission fix. So the form still opens and still shows
// everything; it is inert, it says why at the top, and Save/Delete are greyed
// with the reason. The three CREATE funnels are refused earlier — a blank form
// nobody can save has nothing to read.
//
// Build 6 (0150/0151): two gates. `canWrite` / `writeReason` are the FORM's —
// its fields, Save and the read-only strip. For one existing task the
// Timeline hands canWorkOnTask for that task (a reviewer's own task is
// theirs to change); for a new task and every other mode (phase, key date,
// asset), the entity gate as before. `entityWrite` / `entityReason` are the
// entity gate's alone: Delete, and an existing task's Assigned To (handing
// it to someone else), which a reviewer may not do even on their own task.
// Exported for timelineTaskEditorGate.test.jsx.
export function TaskEditor({ editor, assets, phases, ctx, onClose, canWrite = true, writeReason = null, entityWrite = canWrite, entityReason = writeReason }) {
  const [draft, setDraft] = useState(editor.draft)
  const guard = useDependencyStatusGuard(ctx)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)

  // Pull toggleable databases from ctx
  const project = ctx?.project
  const scenes = ctx?.scenes || []
  const shots = ctx?.shots || []
  const levels = ctx?.levels || []
  const experiences = ctx?.experiences || []

  // Team members for the "Assigned To" dropdown
  const tm = useRosterMembers()
  const teamAssignments = ctx?.teamAssignments || []
  const memberById = useMemo(() => {
    const map = {}
    for (const m of tm.members) map[m.id] = m
    return map
  }, [tm.members])
  // Session 23: mirrors ProjectTasksView's roster branch so "Assigned To"
  // works in BOTH adapters — Audrey: "i should be able to do it in both".
  //
  // Swapping useTeamMembers for useRosterMembers above was necessary but NOT
  // sufficient: this list was built purely from `teamAssignments`, which is
  // the LEGACY local-mode shape. supabaseAdapter.loadProject never returns it,
  // so in cloud it is always [] and the dropdown stayed empty no matter how
  // well the roster loaded.
  //
  // Cloud: offer the project's staffed members, falling back to the whole
  // workspace roster when the project has no roster yet (same contract as the
  // Tasks tab and TaskDetailPopup — an unstaffed project is open to all).
  // Local: the legacy team assignments, unchanged.
  const projectMembers = useMemo(() => {
    if (tm.mode === 'supabase') {
      if (!ctx?.projectIsStaffed) return tm.members
      const staffedIds = new Set((ctx?.projectMembers || []).map(pm => pm.user_id))
      return tm.members.filter(m => staffedIds.has(m.id))
    }
    return teamAssignments
      .map(a => memberById[a.member_id])
      .filter(Boolean)
  }, [tm.mode, tm.members, ctx?.projectIsStaffed, ctx?.projectMembers, teamAssignments, memberById])

  const isTask = editor.mode === 'task'
  const isMilestone = editor.mode === 'milestone'
  const isAsset = editor.mode === 'asset'
  const isEditingExisting = isMilestone ? !!editor.milestoneId : isAsset ? !!editor.assetId : (isTask ? !!editor.taskId : !!editor.phaseId)

  function patch(field, value) {
    setDraft(d => ({ ...d, [field]: value }))
  }

  // Build 6 (0151): an existing task's Placement pickers (asset, scene, shot,
  // level, experience) are the entity gate's, as its Assigned To is: the
  // database turns a task's asset_id, scene_id and shot_id into its items
  // (fn_tasks_sync_items, 0096), which only can_write_project writes, so a
  // reviewer's own task is refused them. Greyed with the reason there.
  const placementLocked = isEditingExisting && !entityWrite
  const placementTitle = placementLocked ? (entityReason || undefined) : undefined

  // VW1m (2026-10-16): a task made from a combination row carries all of
  // that row's items. A kind it carries several of is shown by name, read
  // only, in place of that kind's picker (her Q-N5, interim: the one-of-each
  // pickers stay; more are added in the task's window).
  const carriedOf = (kind) => (draft.items?.[kind]?.length > 1 ? draft.items[kind] : null)
  const carriedNames = (kind, list) => carriedOf(kind)
    .map(id => list.find(r => r.id === id)?.name || 'Untitled')
    .join(', ')
  const carriedField = (kind, label, list) => (
    <Field label={label}>
      <div
        className="w-full px-3 py-2 text-dense rounded-control"
        style={{ color: 'var(--color-ink-2)', border: '1px solid var(--color-rule)' }}
        title="From the row this task is made from. Change them in the task's window once it is saved."
      >
        {carriedNames(kind, list)}
      </div>
    </Field>
  )

  // Phase 7 (Track A A2): warn before a phase or task is saved INTO a
  // completion status over unfinished predecessors, then save if asked. This phase
  // editor is the ONLY phase-status surface in the product. Existing tasks
  // open TaskDetailPopup instead of this form (openEditTask), so the task arm
  // here meets a create — no predecessors yet — and stays for the day that
  // changes. The form's own validation still runs inside performSave, and a
  // "Go back" leaves the form open with the draft intact.
  async function handleSave() {
    const target =
      editor.mode === 'phase' && editor.phaseId ? { kind: 'phase', id: editor.phaseId } :
      editor.mode === 'task'  && editor.taskId  ? { kind: 'task',  id: editor.taskId }  :
      null
    if (!target) return performSave()
    return guard.update({ kind: target.kind, ids: target.id, patch: { status: draft.status }, write: performSave })
  }

  async function performSave() {
    // Defence in depth. The button above is inert when !canWrite, so this is
    // unreachable by mouse — but it is also the single funnel every mode's
    // write goes through, and a future affordance that forgets the gate should
    // land here rather than at Postgres. Surfacing the REASON (not the policy
    // string) is the whole point of the session.
    if (!canWrite) { setError(writeReason); return }
    setSaving(true)
    setError(null)
    try {
      if (editor.mode === 'milestone') {
        if (!draft.title?.trim()) throw new Error('Milestone title is required.')
        if (!draft.date) throw new Error('Milestone date is required.')
        const payload = {
          title:       draft.title.trim(),
          date:        draft.date,
          color:       draft.color || '#f59e0b',
          description: draft.description?.trim() || '',
          phase_id:    draft.phase_id || null,
        }
        if (editor.milestoneId) {
          await ctx.updateMilestone(editor.milestoneId, payload)
        } else {
          await ctx.addMilestone(payload)
        }
      } else if (editor.mode === 'asset') {
        if (!draft.name?.trim()) throw new Error('Asset name is required.')
        const payload = {
          name:        draft.name.trim(),
          description: draft.description?.trim() || '',
          phase_id:    draft.phase_id || null,
          start_date:  draft.start_date || null,
          due_date:    draft.due_date || null,
          status:      draft.status || 'not_started',
          type:        draft.type?.trim() || null,
        }
        if (editor.assetId) {
          await ctx.updateAsset(editor.assetId, payload)
        }
      } else if (editor.mode === 'phase') {
        if (!draft.name?.trim()) throw new Error('Phase name is required.')
        if (!draft.start_date)   throw new Error('Phase start date is required.')
        if (!draft.end_date)     throw new Error('Phase end date is required.')
        if (draft.end_date < draft.start_date) {
          throw new Error('Phase end date must be on or after the start date.')
        }
        const payload = {
          name:            draft.name.trim(),
          description:     draft.description?.trim() || '',
          parent_phase_id: draft.parent_phase_id || null,
          start_date:      draft.start_date,
          end_date:        draft.end_date,
          status:          draft.status || 'not_started',
        }
        if (editor.phaseId) {
          await ctx.updatePhase(editor.phaseId, payload)
        } else {
          await ctx.addPhase(payload)
        }
      } else {
        if (!draft.title?.trim()) throw new Error('Task title is required.')
        // VW1m (2026-10-16): the new task's items, kind by kind: the row's
        // several carried as they came (a combination's), else the picker's
        // one. They go to addTask as `items`; the single fields are the
        // backends' copy for older apps and are not sent.
        const items = {}
        for (const kind of ITEM_KINDS) {
          const ids = carriedOf(kind) || (draft[KIND_FIELD[kind]] ? [draft[KIND_FIELD[kind]]] : [])
          if (ids.length) items[kind] = ids
        }
        // Resolve phase from the assets if they are set and phase isn't:
        // the phase they all share (VW1m: the rows' one rule), else none.
        const phaseId = draft.phase_id || sharedAssetPhase(items.asset || [],
          Object.fromEntries(assets.map(a => [a.id, a])), Object.fromEntries(phases.map(p => [p.id, p]))) || null
        const payload = {
          title:              draft.title.trim(),
          phase_id:           phaseId,
          start_date:         draft.start_date || null,
          end_date:           draft.end_date || null,
          bid_days:           draft.bid_days === '' || draft.bid_days == null ? null : Number(draft.bid_days),
          assigned_position:  draft.role?.trim() || null,
          assigned_role_slug: draft.role?.trim()
            ? draft.role.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_')
            : null,
          assignee_id:        draft.assignee_id || null,
          priority:           draft.priority || 'medium',
          status:             draft.status || 'waiting_to_start',
        }
        if (editor.taskId) {
          // Build 6: handing the task on is the entity gate's; without it
          // the save carries the task's own fields only.
          await ctx.updateTask(editor.taskId, entityWrite ? payload
            : Object.fromEntries(Object.entries(payload).filter(([k]) => k !== 'assignee_id')))
        } else {
          await ctx.addTask(Object.keys(items).length ? { ...payload, items } : payload)
        }
      }
      onClose()
    } catch (err) {
      setError(err?.message || String(err))
    } finally {
      setSaving(false)
    }
  }

  // W9 (B3c): the four deletes ask on the kit Dialog, not window.confirm.
  // Each question is the old confirm's, word for word, as the title; the
  // second sentence two of them carried is the body. Nothing is deleted
  // until the answer, exactly as before; an editor with no id to delete
  // closes as it always did.
  // VW1m review round 1 (R1-7), her Q-M2 ("The tasks stay"): the asset's
  // body says its tasks stay, in the Assets tab's words (it said what the
  // cascade VW1m took out did to them). Review round 2 (R2-7): only when the
  // asset has a task, counted as the Assets tab counts (tasksStayWords: its
  // tasks through ctx.taskItems); an asset with none has nothing to say.
  const [askDelete, setAskDelete] = useState(null)
  const assetTasksStay = editor.mode === 'asset' && editor.assetId != null
    && tasksAbout(ctx?.tasks, ctx?.taskItems, 'asset', editor.assetId, ctx?.taskItemsAvailable === true).length > 0
  const DELETE_ASK = {
    milestone: { id: editor.milestoneId, title: 'Delete this milestone?', body: null, label: 'Delete milestone' },
    asset:     { id: editor.assetId,     title: 'Delete this asset?', body: assetTasksStay ? 'Its tasks stay.' : null, label: 'Delete asset' },
    phase:     { id: editor.phaseId,     title: 'Delete this phase?', body: 'Tasks linked to it will become orphans.', label: 'Delete phase' },
    task:      { id: editor.taskId,      title: 'Delete this task?', body: null, label: 'Delete task' },
  }

  function handleDelete() {
    // Build 6: deleting is the entity gate's in every mode.
    if (!entityWrite) { setError(entityReason); return }
    setError(null)
    const ask = DELETE_ASK[editor.mode]
    if (!ask?.id) { onClose(); return }
    // Post-overhaul S5b (constraint 9): with a bid version open, a task, phase
    // or key date another version holds is set aside — Remove from this
    // version — and stays there; the question says which, and names the work
    // on it. Anything else is the delete question it always was.
    const kind = { task: 'tasks', phase: 'phases', milestone: 'milestones' }[editor.mode]
    const noun = { task: 'task', phase: 'phase', milestone: 'key date' }[editor.mode]
    const removalQ = kind ? removalQuestion(ctx?.removalPlanFor?.({ [kind]: [ask.id] }), noun) : null
    setAskDelete(removalQ
      ? { id: ask.id, title: removalQ.title, sentences: removalQ.sentences, label: removalQ.confirm, danger: removalQ.danger }
      : { ...ask, danger: true })
  }

  async function performDelete() {
    setAskDelete(null)
    if (!entityWrite) { setError(entityReason); return }
    setSaving(true)
    setError(null)
    try {
      if (editor.mode === 'milestone' && editor.milestoneId) {
        await ctx.deleteMilestone(editor.milestoneId)
      } else if (editor.mode === 'asset' && editor.assetId) {
        await ctx.deleteAsset(editor.assetId)
      } else if (editor.mode === 'phase' && editor.phaseId) {
        await ctx.deletePhase(editor.phaseId)
      } else if (editor.mode === 'task' && editor.taskId) {
        await ctx.deleteTask(editor.taskId)
      }
      onClose()
    } catch (err) {
      setError(err?.message || String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ backgroundColor: 'rgba(28, 25, 23, 0.75)' }}
      onClick={() => !saving && onClose()}
    >
      {guard.modal}
      {/* V2 (2026-09-27): the kit Dialog's cap, 88vh, and the body scrolls
          between a head and a foot that stay. Uncapped, "New task" measured
          815px at 1280x700 with its title 57px above the window and nothing
          to scroll (B3d §4.2: 950px at 900). The chrome itself waits on
          question 6. */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="rounded-control flex flex-col w-full max-w-md"
        style={{ backgroundColor: '#292524', border: '1px solid #44403c', maxHeight: '88vh' }}
      >
        <div
          className="flex items-center gap-2 px-3 py-2 shrink-0"
          style={{ borderBottom: '1px solid #44403c', backgroundColor: '#44403c' }}
        >
          {isMilestone
            ? <Diamond className="w-3.5 h-3.5" style={{ color: '#f59e0b' }} />
            : isAsset
              ? <Boxes className="w-3.5 h-3.5" style={{ color: '#fb923c' }} />
              : <CalendarDays className="w-3.5 h-3.5" style={{ color: '#fb923c' }} />
          }
          {/* P1 §7 audit: a title is not data, so not the mono (Q4). Its step
              and case wait on the editor's look (P1-31, walkthrough 42 Q6). */}
          <span className="text-label uppercase font-semibold rb-tl-ed-title">
            {isMilestone
              ? (isEditingExisting ? 'Edit key date' : 'New key date')
              : isAsset
                ? 'Edit asset'
                : editor.mode === 'phase'
                  ? (isEditingExisting ? 'Edit phase' : 'New phase')
                  : (isEditingExisting ? 'Edit task'  : 'New task')}
          </span>
          <button
            type="button"
            onClick={() => !saving && onClose()}
            className="ml-auto p-0.5 rounded-control hover:bg-stone-700"
            style={{ color: '#a8a29e' }}
            aria-label="Close"
            title="Close"
          >
            <X className="w-3 h-3" aria-hidden="true" />
          </button>
        </div>

        {!canWrite && writeReason && (
          <div
            className="flex items-start gap-2 px-4 py-2.5 text-dense leading-relaxed shrink-0"
            style={{ backgroundColor: '#1c1917', borderBottom: '1px solid #44403c', color: '#a8a29e' }}
          >
            <Lock className="w-3 h-3 mt-0.5 shrink-0" style={{ color: '#78716c' }} />
            <span>
              <span className="text-label uppercase" style={{ color: '#78716c' }}>Read only — </span>
              {writeReason}
            </span>
          </div>
        )}

        {/* V2 review round one: the SCROLLER wraps the inert fields — an
            inert element cannot be hit-tested, so a read-only viewer could
            not scroll a body that was both. */}
        <div className="min-h-0 overflow-y-auto scroll-py-1">
        <div className="px-4 py-4 flex flex-col gap-3" inert={!canWrite ? true : undefined}>
          {isMilestone ? (
            <>
              <Field label="Title">
                <input
                  type="text"
                  autoFocus
                  value={draft.title}
                  onChange={(e) => patch('title', e.target.value)}
                  placeholder="e.g. Alpha Delivery"
                  className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-amber-500"
                  style={{ backgroundColor: '#1c1917', color: '#f59e0b', border: '1px solid #44403c' }}
                />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Date (required)">
                  <input
                    type="date"
                    value={draft.date}
                    onChange={(e) => patch('date', e.target.value)}
                    className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-amber-500"
                    style={{ backgroundColor: '#1c1917', color: '#f59e0b', border: '1px solid #44403c' }}
                  />
                </Field>
                <Field label="Color">
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={draft.color || '#f59e0b'}
                      onChange={(e) => patch('color', e.target.value)}
                      className="w-8 h-8 rounded-control border-0 cursor-pointer"
                      style={{ backgroundColor: '#1c1917' }}
                    />
                    <span className="text-dense" style={{ color: '#78716c' }}>{draft.color || '#f59e0b'}</span>
                  </div>
                </Field>
              </div>
              <Field label="Phase (optional)">
                <select
                  value={draft.phase_id || ''}
                  onChange={(e) => patch('phase_id', e.target.value)}
                  className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-amber-500"
                  style={{ backgroundColor: '#1c1917', color: '#f59e0b', border: '1px solid #44403c' }}
                >
                  <option value="">(no phase — project-level)</option>
                  {phases.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </Field>
              <Field label="Description (optional)">
                <input
                  type="text"
                  value={draft.description}
                  onChange={(e) => patch('description', e.target.value)}
                  placeholder="What does this milestone mark?"
                  className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-amber-500"
                  style={{ backgroundColor: '#1c1917', color: '#a8a29e', border: '1px solid #44403c' }}
                />
              </Field>
            </>
          ) : isAsset ? (
            <>
              <Field label="Asset name">
                <input
                  type="text"
                  autoFocus
                  value={draft.name}
                  onChange={(e) => patch('name', e.target.value)}
                  placeholder="e.g. Hero Character Model"
                  className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                  style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Start date">
                  <input
                    type="date"
                    value={draft.start_date || ''}
                    onChange={(e) => patch('start_date', e.target.value)}
                    className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                    style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                  />
                </Field>
                <Field label="Due date">
                  <input
                    type="date"
                    value={draft.due_date || ''}
                    onChange={(e) => patch('due_date', e.target.value)}
                    className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                    style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                  />
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Status">
                  <select
                    value={draft.status || 'not_started'}
                    onChange={(e) => patch('status', e.target.value)}
                    className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                    style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                  >
                    <option value="not_started" style={{ color: '#a8a29e' }}>Not started</option>
                    <option value="in_progress" style={{ color: '#fb923c' }}>In progress</option>
                    <option value="pending_review" style={{ color: '#fbbf24' }}>Pending review</option>
                    <option value="needs_revisions" style={{ color: '#e879f9' }}>Needs revisions</option>
                    <option value="approved" style={{ color: '#4ade80' }}>Approved</option>
                    <option value="final" style={{ color: '#22c55e' }}>Final</option>
                    <option value="blocked" style={{ color: '#ef4444' }}>Blocked</option>
                    <option value="on_hold" style={{ color: '#fcd34d' }}>On hold</option>
                    <option value="omitted" style={{ color: '#57534e' }}>Omitted</option>
                  </select>
                </Field>
                <Field label="Type">
                  <input
                    type="text"
                    value={draft.type || ''}
                    onChange={(e) => patch('type', e.target.value)}
                    placeholder="e.g. 3D Model, Texture"
                    className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                    style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                  />
                </Field>
              </div>
              <Field label="Phase (optional)">
                <select
                  value={draft.phase_id || ''}
                  onChange={(e) => patch('phase_id', e.target.value)}
                  className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                  style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                >
                  <option value="">(no phase)</option>
                  {phases.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </Field>
              <Field label="Description">
                <input
                  type="text"
                  value={draft.description || ''}
                  onChange={(e) => patch('description', e.target.value)}
                  placeholder="Asset description"
                  className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                  style={{ backgroundColor: '#1c1917', color: '#a8a29e', border: '1px solid #44403c' }}
                />
              </Field>
            </>
          ) : editor.mode === 'phase' ? (
            <>
              <Field label="Phase name">
                <input
                  type="text"
                  autoFocus
                  value={draft.name}
                  onChange={(e) => patch('name', e.target.value)}
                  placeholder="e.g. Pre-production"
                  className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                  style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                />
              </Field>
              <Field label="Parent phase (optional — leave blank for a top-level phase)">
                <select
                  value={draft.parent_phase_id || ''}
                  onChange={(e) => patch('parent_phase_id', e.target.value)}
                  className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                  style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                >
                  <option value="">(top-level)</option>
                  {phaseChoicesForParent(phases, editor.phaseId).map(({ id, label }) => (
                    <option key={id} value={id}>{label}</option>
                  ))}
                </select>
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Start date (required)">
                  <input
                    type="date"
                    required
                    value={draft.start_date || ''}
                    onChange={(e) => patch('start_date', e.target.value)}
                    className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                    style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                  />
                </Field>
                <Field label="End date (required)">
                  <input
                    type="date"
                    required
                    value={draft.end_date || ''}
                    onChange={(e) => patch('end_date', e.target.value)}
                    className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                    style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                  />
                </Field>
              </div>
              <div
                className="text-dense"
                style={{ color: '#78716c' }}
              >
                Phases always have a start and end date — the bar you see
                on the timeline is drawn from these.
              </div>
              <Field label="Status">
                <select
                  value={draft.status || 'not_started'}
                  onChange={(e) => patch('status', e.target.value)}
                  className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                  style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                >
                  <option value="not_started" style={{ color: '#a8a29e' }}>Not started</option>
                  <option value="active" style={{ color: '#fb923c' }}>Active</option>
                  <option value="completed" style={{ color: '#4ade80' }}>Completed</option>
                  <option value="delayed" style={{ color: '#ef4444' }}>Delayed</option>
                </select>
              </Field>
              <Field label="Description">
                <textarea
                  rows={3}
                  value={draft.description}
                  onChange={(e) => patch('description', e.target.value)}
                  className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500 resize-y"
                  style={{ backgroundColor: '#1c1917', color: '#d6d3d1', border: '1px solid #44403c' }}
                />
              </Field>
            </>
          ) : (
            <>
              <Field label="Title">
                <input
                  type="text"
                  autoFocus
                  value={draft.title}
                  onChange={(e) => patch('title', e.target.value)}
                  placeholder="e.g. Storyboard pass 1"
                  className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                  style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                />
              </Field>
              <Field label="Phase">
                <select
                  value={draft.phase_id || ''}
                  onChange={(e) => patch('phase_id', e.target.value)}
                  className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                  style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                >
                  <option value="">(no phase)</option>
                  {phaseChoicesHierarchical(phases).map(({ id, label }) => (
                    <option key={id} value={id}>{label}</option>
                  ))}
                </select>
              </Field>
              {carriedOf('asset') ? carriedField('asset', 'Assets', assets) : (
              <Field label="Asset (optional — narrows the task to one deliverable)">
                <select
                  value={draft.asset_id || ''}
                  onChange={(e) => patch('asset_id', e.target.value)}
                  disabled={placementLocked}
                  title={placementTitle}
                  className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                  style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                >
                  <option value="">(no asset — task lives directly under the phase)</option>
                  {assets.map(a => {
                    const phase = phases.find(p => p.id === a.phase_id)
                    return (
                      <option key={a.id} value={a.id}>
                        {phase ? `${phase.name} › ${a.name}` : a.name}
                      </option>
                    )
                  })}
                </select>
              </Field>
              )}
              {/* ── Conditional relation fields ── */}
              {project?.scenes_enabled && (
                <div className="grid grid-cols-2 gap-2">
                  {carriedOf('scene') ? carriedField('scene', 'Scenes', scenes) : (
                  <Field label="Scene">
                    <select
                      value={draft.scene_id || ''}
                      onChange={(e) => { patch('scene_id', e.target.value); patch('shot_id', '') }}
                      disabled={placementLocked}
                      title={placementTitle}
                      className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                      style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                    >
                      <option value="">(no scene)</option>
                      {scenes.map(s => <option key={s.id} value={s.id}>{s.name || 'Untitled'}</option>)}
                    </select>
                  </Field>
                  )}
                  {carriedOf('shot') ? carriedField('shot', 'Shots', shots) : (
                  <Field label="Shot">
                    <select
                      value={draft.shot_id || ''}
                      onChange={(e) => patch('shot_id', e.target.value)}
                      disabled={placementLocked}
                      title={placementTitle}
                      className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                      style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                    >
                      <option value="">(no shot)</option>
                      {(draft.scene_id ? shots.filter(s => s.scene_id === draft.scene_id) : shots)
                        .map(s => <option key={s.id} value={s.id}>{s.name || 'Untitled'}</option>)}
                    </select>
                  </Field>
                  )}
                </div>
              )}
              {project?.levels_enabled && carriedOf('level') && carriedField('level', 'Levels', levels)}
              {project?.levels_enabled && !carriedOf('level') && (
                <Field label="Level">
                  <select
                    value={draft.level_id || ''}
                    onChange={(e) => patch('level_id', e.target.value)}
                    disabled={placementLocked}
                    title={placementTitle}
                    className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                    style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                  >
                    <option value="">(no level)</option>
                    {levels.map(l => <option key={l.id} value={l.id}>{l.name || 'Untitled'}</option>)}
                  </select>
                </Field>
              )}
              {project?.experiences_enabled && carriedOf('experience') && carriedField('experience', 'Experiences', experiences)}
              {project?.experiences_enabled && !carriedOf('experience') && (
                <Field label="Experience">
                  <select
                    value={draft.experience_id || ''}
                    onChange={(e) => patch('experience_id', e.target.value)}
                    disabled={placementLocked}
                    title={placementTitle}
                    className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                    style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                  >
                    <option value="">(no experience)</option>
                    {experiences.map(ex => <option key={ex.id} value={ex.id}>{ex.name || 'Untitled'}</option>)}
                  </select>
                </Field>
              )}
              <div className="grid grid-cols-2 gap-2">
                <Field label="Start date">
                  <input
                    type="date"
                    value={draft.start_date || ''}
                    onChange={(e) => patch('start_date', e.target.value)}
                    className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                    style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                  />
                </Field>
                <Field label="End date">
                  <input
                    type="date"
                    value={draft.end_date || ''}
                    onChange={(e) => patch('end_date', e.target.value)}
                    className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                    style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                  />
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Bid days">
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    value={draft.bid_days}
                    onChange={(e) => patch('bid_days', e.target.value)}
                    className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                    style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                  />
                </Field>
                <Field label="Assigned To">
                  {/* Build 6: handing an existing task to someone else is
                      the entity gate's, even where its other fields are the
                      reader's to change (a reviewer's own task). */}
                  <select
                    value={draft.assignee_id || ''}
                    onChange={(e) => patch('assignee_id', e.target.value)}
                    disabled={isEditingExisting && !entityWrite}
                    title={isEditingExisting && !entityWrite ? (entityReason || undefined) : undefined}
                    className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                    style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                  >
                    <option value="">-- unassigned --</option>
                    {projectMembers.map(m => (
                      <option key={m.id} value={m.id}>{m.name}</option>
                    ))}
                  </select>
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Priority">
                  <select
                    value={draft.priority}
                    onChange={(e) => patch('priority', e.target.value)}
                    className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                    style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                  >
                    <option value="low" style={{ color: '#a8a29e' }}>Low</option>
                    <option value="medium" style={{ color: '#fbbf24' }}>Medium</option>
                    <option value="high" style={{ color: '#fb923c' }}>High</option>
                    <option value="crit" style={{ color: '#ef4444' }}>Critical</option>
                  </select>
                </Field>
                <Field label="Status">
                  <select
                    value={draft.status}
                    onChange={(e) => patch('status', e.target.value)}
                    className="w-full px-3 py-2 text-dense rounded-control focus:ring-2 focus:ring-orange-500"
                    style={{ backgroundColor: '#1c1917', color: '#f4a261', border: '1px solid #44403c' }}
                  >
                    <option value="waiting_to_start" style={{ color: '#a8a29e' }}>Waiting to start</option>
                    <option value="in_progress" style={{ color: '#fb923c' }}>In progress</option>
                    <option value="pending_review" style={{ color: '#fbbf24' }}>Pending review</option>
                    <option value="needs_revisions" style={{ color: '#e879f9' }}>Needs revisions</option>
                    <option value="approved" style={{ color: '#4ade80' }}>Approved</option>
                    <option value="final" style={{ color: '#22c55e' }}>Final</option>
                    <option value="blocked" style={{ color: '#ef4444' }}>Blocked</option>
                    <option value="on_hold" style={{ color: '#fcd34d' }}>On hold</option>
                    <option value="omitted" style={{ color: '#57534e' }}>Omitted</option>
                  </select>
                </Field>
              </div>

              {/* Asset files section — only shown for tasks with an asset */}
              {draft.asset_id && (() => {
                const parentAsset = assets.find(a => a.id === draft.asset_id)
                if (!parentAsset) return null
                return (
                  <div className="mt-3 pt-3" style={{ borderTop: '1px solid #44403c' }}>
                    <div className="text-label uppercase mb-1" style={{ color: '#78716c' }}>
                      Asset: {parentAsset.name || 'Untitled'}
                    </div>
                    <FileManager
                      files={ctx?.managedFiles || []}
                      assetId={parentAsset.id}
                      assetName={parentAsset.name}
                      projectId={ctx?.activeProjectId}
                      project={ctx?.project}
                      mode="readonly"
                      taskTitle={draft.title || null}
                      taskId={editor.taskId || null}
                      onFileAdded={() => ctx?.refreshManagedFiles?.()}
                    />
                  </div>
                )
              })()}
            </>
          )}
        </div>
        </div>

        {/* V2 review round one: the error is a strip of its own between the
            fields and the footer, so it shows whatever the scroll — as the
            body's last child it landed below the fold and Save seemed to do
            nothing. Round two: a rule above it, so it does not sit against a
            half-scrolled field, and `role="alert"`, as the kit Dialog's error
            has, so a screen reader hears it too. */}
        {error && (
          <div role="alert" className="px-4 py-3 shrink-0" style={{ borderTop: '1px solid #44403c' }}>
            <div
              className="text-dense p-2 rounded-control"
              style={{ backgroundColor: '#1c1917', color: '#fca5a5', border: '1px solid #7f1d1d' }}
            >
              {error}
            </div>
          </div>
        )}

        <div
          className="flex items-center gap-2 px-4 py-3 shrink-0"
          style={{ borderTop: '1px solid #44403c', backgroundColor: '#1c1917' }}
        >
          {isEditingExisting && (
            <GatedAction allowed={entityWrite} reason={entityReason}>
              <button
                type="button"
                onClick={handleDelete}
                disabled={saving}
                className="flex items-center gap-1 px-3 py-1.5 text-dense rounded-control transition-colors disabled:opacity-30"
                style={{ color: '#fca5a5', backgroundColor: '#1c1917', border: '1px solid #7f1d1d' }}
              >
                <Trash2 className="w-3 h-3" />
                Delete
              </button>
            </GatedAction>
          )}
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              onClick={() => !saving && onClose()}
              disabled={saving}
              className="px-3 py-1.5 text-dense rounded-control transition-colors disabled:opacity-30"
              style={{ color: '#a8a29e', backgroundColor: 'transparent', border: '1px solid #44403c' }}
            >
              {canWrite ? 'Cancel' : 'Close'}
            </button>
            <GatedAction allowed={canWrite} reason={writeReason}>
              <button
                type="button"
                onClick={handleSave}
                disabled={saving}
                className="flex items-center gap-1 px-3 py-1.5 text-dense rounded-control transition-colors disabled:opacity-30"
                // V2 (C6): cream on the signal was 3.35:1; the kit primary's
                // pair, white on signal-fill (5.18:1), until question 6.
                style={{ color: 'var(--color-on-fill)', backgroundColor: 'var(--color-signal-fill)', border: '1px solid var(--color-signal-fill)' }}
              >
                <Save className="w-3 h-3" />
                {saving ? 'Saving…' : 'Save'}
              </button>
            </GatedAction>
          </div>
        </div>
      </div>
    </div>

    {/* W9 (B3c): the delete question, a sibling of the editor so a click in
        it never reaches the editor's backdrop (which closes the editor). */}
    {askDelete && (
      <Dialog
        width="confirm"
        title={askDelete.title}
        onClose={() => setAskDelete(null)}
        footer={(
          <>
            <Button autoFocus onClick={() => setAskDelete(null)}>Cancel</Button>
            <Button variant={askDelete.danger === false ? 'primary' : 'danger'} onClick={performDelete}>{askDelete.label}</Button>
          </>
        )}
      >
        {askDelete.body && <p className="text-body rb-tl-ask-body">{askDelete.body}</p>}
        {(askDelete.sentences || []).map((line, i) => <p key={i} className="text-body rb-tl-ask-body">{line}</p>)}
      </Dialog>
    )}
    </>
  )
}

function emptyMilestoneDraft({ date, phase_id } = {}) {
  return {
    title:       '',
    date:        date ?? toDateInputValue(new Date()),
    color:       '#f59e0b',
    description: '',
    phase_id:    phase_id || '',
  }
}

function Field({ label, children }) {
  return (
    <div>
      <label className="block text-label uppercase mb-1" style={{ color: '#a8a29e' }}>
        {label}
      </label>
      {children}
    </div>
  )
}

// ============================================================
// Empty draft helpers
// ============================================================

// VW1m (2026-10-16): `phase_id` and `items` are what the row the task is made
// from gives (TimelineView's prefillFromRow; the toolbar's + Task gives
// neither). A kind the row has one of fills that kind's picker; a kind it has
// several of is carried in `items` and shown read only (TaskEditor). The
// keys were camelCase and every caller sent snake_case, so the draft started
// with the project's first asset and first phase, whatever the row.
function emptyTaskDraft({ phase_id = '', items = null, start_date, end_date } = {}) {
  const today  = new Date()
  const inWeek = new Date(today.getTime() + 7 * 24 * 60 * 60 * 1000)
  const one = (kind) => (items?.[kind]?.length === 1 ? items[kind][0] : '')
  return {
    title:      '',
    asset_id:   one('asset'),
    scene_id:   one('scene'),
    shot_id:    one('shot'),
    level_id:   one('level'),
    experience_id: one('experience'),
    items:      items || null,
    phase_id:   phase_id || '',
    start_date: start_date ?? toDateInputValue(today),
    end_date:   end_date   ?? toDateInputValue(inWeek),
    bid_days:    '',
    role:        '',
    assignee_id: '',
    priority:    'medium',
    status:      'waiting_to_start',
  }
}

function emptyPhaseDraft({ start_date, end_date, parent_phase_id } = {}) {
  const today  = new Date()
  const inMonth = new Date(today.getTime() + 30 * 24 * 60 * 60 * 1000)
  return {
    name:            '',
    description:     '',
    parent_phase_id: parent_phase_id || '',
    start_date:      start_date ?? toDateInputValue(today),
    end_date:        end_date   ?? toDateInputValue(inMonth),
    status:          'not_started',
  }
}

// ─── Phase tree helpers ───
//
// Walk the parent_phase_id chain to flatten the phase list into a
// hierarchical option list. Used by the editor's selectors.
function phaseChoicesHierarchical(phases) {
  const childrenByParent = groupPhasesByParent(phases)
  const out = []
  function walk(parentKey, depth) {
    for (const p of childrenByParent[parentKey] || []) {
      const indent = '— '.repeat(depth)
      out.push({ id: p.id, label: `${indent}${p.name || 'Untitled'}` })
      walk(p.id, depth + 1)
    }
  }
  walk('__root__', 0)
  return out
}

// Same as phaseChoicesHierarchical but excludes the phase being
// edited and any of its descendants — you can't make a phase be
// its own ancestor.
function phaseChoicesForParent(phases, editingPhaseId) {
  const childrenByParent = groupPhasesByParent(phases)
  const blocked = new Set()
  if (editingPhaseId) {
    const stack = [editingPhaseId]
    while (stack.length) {
      const id = stack.pop()
      blocked.add(id)
      for (const c of childrenByParent[id] || []) stack.push(c.id)
    }
  }
  const out = []
  function walk(parentKey, depth) {
    for (const p of childrenByParent[parentKey] || []) {
      if (!blocked.has(p.id)) {
        const indent = '— '.repeat(depth)
        out.push({ id: p.id, label: `${indent}${p.name || 'Untitled'}` })
      }
      walk(p.id, depth + 1)
    }
  }
  walk('__root__', 0)
  return out
}

function groupPhasesByParent(phases) {
  // Defensive: a parent_phase_id that points to a phase that no
  // longer exists falls back to root, so the phase still renders
  // somewhere instead of vanishing.
  const ids = new Set(phases.map(p => p.id))
  const out = {}
  for (const p of phases) {
    const key = (p.parent_phase_id && ids.has(p.parent_phase_id)) ? p.parent_phase_id : '__root__'
    if (!out[key]) out[key] = []
    out[key].push(p)
  }
  for (const k of Object.keys(out)) {
    out[k].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
  }
  return out
}

// A date input's value: the local y-m-d, '' for none. Post-overhaul S1 (B3):
// through dates.js, which reads a stored 'YYYY-MM-DD' as the LOCAL day it
// names. `new Date(value)` read it as UTC midnight, so on Audrey's Eastern
// machine the phase, asset and key-date editors opened a day early and their
// Save wrote that day back. (`toIsoDate` is dates.js's since S1 too; the
// local copy it replaced parsed a string the same wrong way.)
function toDateInputValue(value) {
  return toIsoDate(value) ?? ''
}

// ============================================================
// DetailZoomToolbar — sits between the minimap and the detail
// gantt. Controls the bottom pane's zoom only; the minimap is
// always locked to the OVERVIEW_ZOOM (week+).
// ============================================================
function DetailZoomToolbar({
  zoomId, onChange, onCenterToday,
  sortOrder = 'asc', onSortOrderChange,
  canUndo = false, canRedo = false, onUndo, onRedo,
  onNewPhase, onNewTask, onNewMilestone, onOpenMilestoneTrash,
  canWrite = true, writeReason = null,
  groupBy, onGroupByChange, project,
  shotListLabel = '',
  // Post-overhaul S5d put the bid version bar here as this toolbar's SECOND
  // row, because this row has 18px left at 1280x700 with six Group-by tabs
  // and the "Shot list:" label and the bar needs about 290px. FX3 (Audrey,
  // 2026-10-11) moved it to the Timeline's first row, under the project
  // title; this row keeps every control S3c measured, and nothing under it.
}) {
  // UI overhaul B3b: the kit Toolbar (44px, the 24px gutter, one 28px
  // control height), and ONE segmented idiom for the three selectors
  // (TL-01) — the kit Tabs, an underline and no fill — where the zoom chips
  // were a filled orange chip, and the grouping and the sort were orange
  // text. Every control stays, with the same title and the same click (C1).
  const groupItems = [
    { id: 'phase',      icon: Layers,   title: 'Group by phase' },
    { id: 'team',       icon: Users,    title: 'Group by team member' },
    { id: 'asset',      icon: Boxes,    title: 'Group by asset' },
    ...(project?.scenes_enabled ? [{ id: 'scene', icon: Film, title: 'Group by scene' }] : []),
    ...(project?.levels_enabled ? [{ id: 'level', icon: Gamepad2, title: 'Group by level' }] : []),
    ...(project?.experiences_enabled ? [{ id: 'experience', icon: Sparkles, title: 'Group by experience' }] : []),
  ].map(({ id, icon: Icon, title }) => ({ id, title, label: <Icon className="w-3.5 h-3.5" aria-hidden="true" /> }))
  return (
    <>
    {/* `wrap` (B3c): the kit's second line for a window narrower than the
       bar. Its two groups are 1007px, so at the 1024px the window allows
       the create buttons overprinted the sort pair by 31px (measured); at
       1280 and up it is one line at the same 44px, unchanged. */}
    <Toolbar
      wrap
      right={
        <>
          {groupBy === 'phase' && (
          <GatedAction allowed={canWrite} reason={writeReason}>
            <Button size="sm" variant="ghost" icon={Plus} onClick={onNewPhase}>
              Phase
            </Button>
          </GatedAction>
          )}
          <GatedAction allowed={canWrite} reason={writeReason}>
            <Button size="sm" variant="ghost" icon={Diamond} onClick={onNewMilestone}>
              Key date
            </Button>
          </GatedAction>
          {/* Ruling 38 (Track A A2): the slow path back from a deleted key
              date. The undo toast covers the moment after a delete; this
              covers yesterday, another session, and someone else's delete.
              Not gated — reading the trash is a read, and the Restore button
              inside it carries its own gate. */}
          <Button size="sm" variant="ghost" icon={Trash2} onClick={onOpenMilestoneTrash} title="Recently deleted key dates">
            Deleted
          </Button>
          <GatedAction allowed={canWrite} reason={writeReason}>
            <Button size="sm" variant="primary" icon={Plus} onClick={onNewTask}>
              Task
            </Button>
          </GatedAction>
        </>
      }
    >
      {/* Undo / redo */}
      <IconButton size="sm" icon={Undo2} onClick={onUndo} disabled={!canUndo} title="Undo (Ctrl+Z)" />
      <IconButton size="sm" icon={Redo2} onClick={onRedo} disabled={!canRedo} title="Redo (Ctrl+Shift+Z)" />

      <span className="rb-tl-tb-sep" aria-hidden="true" />

      <Tabs
        label="Detail zoom"
        panelId={DETAIL_PANEL_ID}
        items={ZOOM_LEVELS.map(z => ({ id: z.id, label: z.label, title: `Switch the detail gantt to ${z.label} zoom` }))}
        value={zoomId}
        onChange={onChange}
      />

      <span className="rb-tl-tb-sep" aria-hidden="true" />

      <Button size="sm" variant="ghost" icon={Crosshair} onClick={onCenterToday} title="Center the detail timeline on today">
        Today
      </Button>

      <span className="rb-tl-tb-sep" aria-hidden="true" />

      {/* Group-by selector */}
      {onGroupByChange && (
        <Tabs label="Group by" panelId={DETAIL_PANEL_ID} items={groupItems} value={groupBy} onChange={onGroupByChange} />
      )}
      {/* Post-overhaul S3c (D18): grouped by scene, the rows are the ACTIVE
          shot list's (D10), and this says which — words, not a control (S5
          owns any picker here). Beside the selector it qualifies. */}
      {groupBy === 'scene' && shotListLabel && (
        // A long title gives way (an ellipsis at the sheet's cap) rather than
        // push the toolbar onto a second row at 1280 (review round 1, R1-08):
        // the whole label is the tooltip's first line. The cap counts the
        // Group-by tabs beside it (review round 2, R2-04: Levels and
        // Experiences each add one).
        <span
          className="rb-tl-shotlist"
          style={{ '--rb-tl-group-tabs': groupItems.length }}
          title={`Shot list: ${shotListLabel}\nThe scenes and shots grouped here are the active shot list's. The Scenes tab changes which list is active.`}
        >
          {`Shot list: ${shotListLabel}`}
        </span>
      )}

      <span className="rb-tl-tb-sep" aria-hidden="true" />

      {/* Sort */}
      <Tabs
        label="Sort by start date"
        panelId={DETAIL_PANEL_ID}
        items={[
          { id: 'asc',  label: '↑ Date', title: 'Sort phases and tasks by start date, earliest first' },
          { id: 'desc', label: '↓ Date', title: 'Sort phases and tasks by start date, latest first' },
        ]}
        value={sortOrder}
        onChange={(o) => onSortOrderChange?.(o)}
      />
    </Toolbar>
    </>
  )
}

/** The region the toolbar's three tab sets switch (Tabs' panelId): the gantt. */
const DETAIL_PANEL_ID = 'rb-tl-detail'

// ============================================================
// HolidaysEditor — inline editor inside SettingsPanel for
// managing blocked / holiday dates. Supports:
//   • Adding individual dates via a date input
//   • Importing a CSV (one YYYY-MM-DD per line)
//   • Exporting the current list as CSV
//   • Removing individual dates
// B3d: the kit's Card, Button and IconButton, its colours in the sheet.
// `locked` is the Settings tab's lock: every control is disabled while it
// holds, where the old tab went to opacity 60% with pointer-events off —
// which a keyboard walked straight through.
// 🚨 The two fields wear the kit's `ui-input` on a NATIVE input, as D.O.G.'s
// and O.T.T.E.R.'s settings fields do, not the kit `Input`: that one blurs
// on Enter, and the app's window-level Enter (App.jsx) then finds nothing
// focused and toggles the companion; and it reverts on Escape (review
// round 1). They keep Escape to themselves (`keepEscape`), as they did.
// ============================================================
/** A settings field keeps Escape as it always did: it answers the key (the
    kit Drawer's contract: a layer that answers Escape marks it) so the
    drawer does not close under it. For the prompt editor that is the
    difference between keeping and losing an unsaved draft, which lives only
    in this panel. */
const keepEscape = (e) => { if (e.key === 'Escape') e.preventDefault() }
function HolidaysEditor({ holidays, onChange, locked = false }) {
  // holidays is a Map<date, title>
  const [newDate, setNewDate] = useState('')
  const [newTitle, setNewTitle] = useState('')
  const fileRef = useRef(null)
  const sorted = useMemo(() => {
    if (!holidays || !(holidays instanceof Map)) return []
    return [...holidays.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [holidays])

  function addDate(iso, title) {
    if (!iso || !holidays) return
    const next = new Map(holidays)
    next.set(iso, title || '')
    onChange(next)
  }
  function removeDate(iso) {
    if (!holidays) return
    const next = new Map(holidays)
    next.delete(iso)
    onChange(next)
  }
  function handleImport(e) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (ev) => {
      const entries = parseHolidayCSV(ev.target.result)
      if (entries.length === 0) return
      const next = new Map(holidays)
      for (const { date, title } of entries) next.set(date, title)
      onChange(next)
    }
    reader.readAsText(file)
    e.target.value = ''
  }
  function handleExport() {
    const csv = exportHolidayCSV(holidays)
    const blob = new Blob([csv], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'rabbit-holidays.csv'
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <Card title="Holidays / blocked days">
      <p className="text-dense mb-3 rb-tl-set-desc">
        Dates listed here are excluded from the working-day count.
        Import a CSV (YYYY-MM-DD,Title per line) or add individual dates.
      </p>

      {/* Add individual date + title. The date field keeps its own width:
          `.ui-input` is width 100%, which gave it the row and left the name
          18px (review round 1). */}
      <div className="flex items-center gap-2 mb-3">
        <input
          type="date"
          value={newDate}
          onChange={(e) => setNewDate(e.target.value)}
          onKeyDown={keepEscape}
          disabled={locked}
          aria-label="Holiday date"
          className="ui-input w-auto flex-none"
          data-size="sm"
          data-surface="dark"
        />
        <input
          type="text"
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
          onKeyDown={keepEscape}
          placeholder="Holiday name"
          disabled={locked}
          aria-label="Holiday name"
          className="ui-input flex-1 min-w-0"
          data-size="sm"
          data-surface="dark"
        />
        <Button
          size="sm"
          variant="primary"
          icon={Plus}
          disabled={locked}
          onClick={() => { if (newDate) { addDate(newDate, newTitle); setNewDate(''); setNewTitle('') } }}
          className="flex-shrink-0"
        >
          Add
        </Button>
      </div>

      {/* Import / Export */}
      <div className="flex items-center gap-2 mb-3">
        <input ref={fileRef} type="file" accept=".csv,.txt" onChange={handleImport} className="hidden" />
        <Button size="sm" icon={Upload} disabled={locked} onClick={() => fileRef.current?.click()}>
          Import CSV
        </Button>
        <Button size="sm" icon={Download} disabled={locked} onClick={handleExport}>
          Export CSV
        </Button>
        <span className="text-dense font-mono ml-auto rb-tl-hol-count">
          {sorted.length} date{sorted.length === 1 ? '' : 's'}
        </span>
      </div>

      {/* Date list */}
      {/* `scroll-py-1` here and on the tab panel: Tab stops 4px in from a
          scroller's edge, so a ring it scrolls to is not cut (O.T.T.E.R.'s
          fix; review round 2). */}
      <div className="overflow-y-auto scroll-py-1 rounded-control rb-tl-hol-list" style={{ maxHeight: 200 }}>
        {sorted.length === 0 ? (
          <div className="px-3 py-4 text-dense text-center rb-tl-hol-empty">
            No holidays configured
          </div>
        ) : (
          sorted.map(([iso, title]) => (
            <div key={iso} className="flex items-center gap-2 px-3 py-1 rb-tl-hol-row">
              <span className="text-dense flex-shrink-0 rb-tl-hol-date" style={{ width: 90 }}>
                {iso}
              </span>
              <span className="text-dense truncate flex-1 min-w-0 rb-tl-hol-name">
                {title || ''}
              </span>
              <IconButton size="sm" icon={X} title="Remove this date" disabled={locked} onClick={() => removeDate(iso)} />
            </div>
          ))
        )}
      </div>
    </Card>
  )
}

// ============================================================
// SettingsPanel — slide-out from the right with two tabs:
// Settings + System Prompts (matches DOG/OTTER pattern).
// B3d: the kit's Drawer (xl, a backdrop), Tabs, Toolbar, Switch, Card,
// Button and IconButton, and its fields native in the kit's `ui-input` (see
// HolidaysEditor), laid out as D.O.G.'s and O.T.T.E.R.'s settings drawers
// are. The title bar is the Drawer's `--titlebar-offset`
// (TL-24); the panel no longer pads itself 32px under Electron. The lock
// is the disabled token (every control disabled, the text a step dimmer),
// where the Settings tab went to opacity 60% (the walk measured 80 lines
// of it). TaskTemplateManager, B2's kit Dialog, renders BESIDE the drawer:
// the kit Dialog does not portal (B3c trap 4).
// ============================================================
const SETTINGS_PANEL_ID = 'rb-tl-settings-panel'
/** The project-type columns, with the word each checkbox is named by (the
    head abbreviates the third). */
const TYPE_FIELDS = [
  { field: 'scenes_enabled', name: 'Scenes' },
  { field: 'levels_enabled', name: 'Levels' },
  { field: 'experiences_enabled', name: 'Experiences' },
]
export function SettingsPanel({ settings, patchSettings, settingsTab, setSettingsTab, holidays, onHolidaysChange, onClose, onOpenHelp }) {
  const [promptsLocked, setPromptsLocked] = useState(true)
  const [toolsLocked, setToolsLocked]     = useState(true)
  const [showTemplateManager, setShowTemplateManager] = useState(false)
  const isLocked = settingsTab === 'prompts' ? promptsLocked : toolsLocked

  // Editable prompt drafts — keyed by section. Persisted to localStorage
  // alongside settings so edits survive a reload.
  const PROMPT_KEY = 'rabbit-prompts-v1'
  const [editingPrompts, setEditingPrompts] = useState(() => {
    try {
      const raw = localStorage.getItem(PROMPT_KEY)
      if (raw) return JSON.parse(raw)
    } catch {}
    return {
      scheduler:        RABBIT_SCHEDULER_PROMPT,
      taskRecommender:  RABBIT_TASK_RECOMMENDER_PROMPT,
      phaseGenerator:   RABBIT_PHASE_GENERATOR_PROMPT,
    }
  })
  const [openSection, setOpenSection] = useState('scheduler')
  function savePrompts() {
    try { localStorage.setItem(PROMPT_KEY, JSON.stringify(editingPrompts)) } catch {}
  }

  const promptSections = [
    { key: 'scheduler',       title: 'Scheduler',        desc: 'Schedules tasks under dependency + phase constraints',       defaultVal: RABBIT_SCHEDULER_PROMPT },
    { key: 'taskRecommender', title: 'Task Recommender', desc: 'Suggests missing tasks per asset',                            defaultVal: RABBIT_TASK_RECOMMENDER_PROMPT },
    { key: 'phaseGenerator',  title: 'Phase Generator',  desc: 'Proposes high-level phases from a project description',      defaultVal: RABBIT_PHASE_GENERATOR_PROMPT },
  ]

  function toggleLock() {
    if (settingsTab === 'prompts') setPromptsLocked(!promptsLocked)
    else setToolsLocked(!toolsLocked)
  }

  return (
    <>
      <Drawer
        open
        onClose={onClose}
        backdrop
        side="right"
        width="xl"
        label="RABBIT settings"
        className="rb-tl-settings"
        title={(
          <>
            <SettingsIcon className="rb-tl-set-icon" aria-hidden="true" />
            RABBIT settings
          </>
        )}
        actions={<IconButton size="sm" icon={X} title="Close settings" onClick={onClose} />}
        footer={(
          <div className="flex items-center justify-between gap-3">
            <p className="text-dense flex-1 min-w-0 rb-tl-set-note">
              Changes are applied immediately. Use &quot;Reset to default&quot; to restore
              original settings.
            </p>
            {/* D.O.G.'s and O.T.T.E.R.'s footer Help: the kit IconButton,
                named by its title (a text button wrapped the note at 1440). */}
            {onOpenHelp && (
              <IconButton
                size="sm"
                icon={HelpCircle}
                onClick={onOpenHelp}
                title="Help & documentation"
              />
            )}
          </div>
        )}
      >
        {/* The two tabs, halves of the drawer as they were. */}
        <Tabs
          items={[{ id: 'settings', label: 'Settings' }, { id: 'prompts', label: 'System prompts' }]}
          value={settingsTab}
          onChange={setSettingsTab}
          label="Settings sections"
          panelId={SETTINGS_PANEL_ID}
          className="rb-tl-set-tabs"
        />

        {/* The lock bar: the open tab's lock. "Editable" is the switch's name
            and its state is the switch's; the words beside it are unchanged. */}
        <Toolbar
          className="rb-tl-lock-bar"
          data-locked={isLocked ? 'true' : 'false'}
          right={(
            <>
              <span className="text-label font-semibold uppercase rb-tl-lock-hint">
                {isLocked ? 'Read Only' : 'Editable'}
              </span>
              <Switch checked={!isLocked} onChange={toggleLock} aria-label="Editable" />
            </>
          )}
        >
          {isLocked
            ? <Lock className="rb-tl-lock-icon" aria-hidden="true" />
            : <Unlock className="rb-tl-lock-icon" aria-hidden="true" />}
          <span className="text-label font-semibold uppercase rb-tl-lock-label">
            {isLocked ? 'Locked' : 'Unlocked'}
          </span>
        </Toolbar>

        {/* Content: the one part of the drawer that scrolls. */}
        <div
          id={SETTINGS_PANEL_ID}
          role="tabpanel"
          aria-label={settingsTab === 'prompts' ? 'System prompts' : 'Settings'}
          className="flex-1 min-h-0 overflow-y-auto scroll-py-1"
        >
          {/* Settings: kit Cards 16px apart on their own 12px, as O.T.T.E.R.'s
              tool settings are; the prompts run edge to edge, as both
              siblings' do (review round 1). */}
          {settingsTab === 'settings' && (
            <div className="flex flex-col gap-4 p-3 rb-tl-set-body" data-locked={toolsLocked ? 'true' : 'false'}>
              <Card title="Timeline display">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-dense font-semibold rb-tl-set-label">Show weekends</div>
                    <p className="text-dense mt-1 rb-tl-set-desc">
                      When OFF, Saturday + Sunday columns are hidden from the day-view gantt entirely.
                      When ON, weekends get a soft tint so they read as non-work days.
                    </p>
                  </div>
                  <Switch
                    checked={Boolean(settings.showWeekends)}
                    onChange={(on) => patchSettings({ showWeekends: on })}
                    disabled={toolsLocked}
                    aria-label="Show weekends"
                    className="flex-shrink-0"
                  />
                </div>
              </Card>
              <Card title="About">
                <p className="text-dense rb-tl-set-desc">
                  RABBIT is WILSON's resource allocation tool. Settings are scoped to the
                  current browser profile and persist via localStorage.
                </p>
              </Card>

              {/* ── Task Templates: opens B2's TaskTemplateManager, as it did ── */}
              <Card title="Task templates">
                <p className="text-dense mb-3 rb-tl-set-desc">
                  Create and manage reusable task templates that can be applied when creating new assets.
                </p>
                {/* `self-start`: the kit Card is a column, which stretched the
                    button across the card (review round 2). */}
                <Button size="sm" icon={ListChecks} disabled={toolsLocked} onClick={() => setShowTemplateManager(true)} className="self-start">
                  Manage task templates
                </Button>
              </Card>

              {/* ── Project Type Defaults ── */}
              <Card title="Project type defaults">
                <p className="text-dense mb-3 rb-tl-set-desc">
                  When creating a new project, these databases will be toggled on by default based on the project type.
                  You can override these per-project in the Project Control Panel.
                </p>
                <div className="rounded-control overflow-hidden rb-tl-type-table">
                  {/* Header row */}
                  <div className="flex items-center px-3 py-2 rb-tl-type-head">
                    <span className="flex-1 text-label uppercase font-semibold">Type</span>
                    <span className="w-16 text-label uppercase font-semibold text-center">Scenes</span>
                    <span className="w-16 text-label uppercase font-semibold text-center">Levels</span>
                    <span className="w-16 text-label uppercase font-semibold text-center">Exp.</span>
                  </div>
                  {/* Rows — one per project type */}
                  {PROJECT_TYPE_LIST.map(type => {
                    const tpl = settings.projectTypeTemplates?.[type] || DEFAULT_PROJECT_TYPE_TEMPLATES[type] || {}
                    const typeName = type.replace(/_/g, ' ')
                    return (
                      <div key={type} className="flex items-center px-3 py-1.5 rb-tl-type-row">
                        <span className="flex-1 text-dense capitalize rb-tl-type-name">
                          {typeName}
                        </span>
                        {TYPE_FIELDS.map(({ field, name }) => (
                          <span key={field} className="w-16 flex justify-center">
                            <button
                              type="button"
                              role="checkbox"
                              aria-checked={tpl[field] ? 'true' : 'false'}
                              aria-label={`${name}: ${typeName}`}
                              disabled={toolsLocked}
                              onClick={() => {
                                const templates = { ...(settings.projectTypeTemplates || DEFAULT_PROJECT_TYPE_TEMPLATES) }
                                templates[type] = { ...(templates[type] || {}), [field]: !tpl[field] }
                                patchSettings({ projectTypeTemplates: templates })
                              }}
                              className="w-4 h-4 rounded-control flex items-center justify-center rb-tl-type-check"
                              data-checked={tpl[field] ? 'true' : 'false'}
                            >
                              {tpl[field] && <Check className="w-2.5 h-2.5" aria-hidden="true" />}
                            </button>
                          </span>
                        ))}
                      </div>
                    )
                  })}
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={toolsLocked}
                  onClick={() => patchSettings({ projectTypeTemplates: { ...DEFAULT_PROJECT_TYPE_TEMPLATES } })}
                  className="self-start mt-2 -ml-2.5"
                >
                  Reset to defaults
                </Button>
              </Card>

              {/* ── Holidays / blocked days ── */}
              <HolidaysEditor
                holidays={holidays}
                onChange={onHolidaysChange}
                locked={toolsLocked}
              />
            </div>
          )}

          {settingsTab === 'prompts' && (
            <div>
              {promptSections.map(s => (
                <div key={s.key} className="overflow-hidden rb-tl-prompt">
                  <button
                    type="button"
                    onClick={() => setOpenSection(openSection === s.key ? null : s.key)}
                    aria-expanded={openSection === s.key}
                    className="flex items-center justify-between gap-2 w-full px-3 py-2 rb-tl-prompt-head"
                  >
                    <div className="text-left min-w-0">
                      <span className="block text-label font-semibold uppercase rb-tl-prompt-title" data-locked={promptsLocked ? 'true' : 'false'}>
                        {s.title}
                      </span>
                      <p className="text-dense rb-tl-prompt-desc">{s.desc}</p>
                    </div>
                    <ChevronRight
                      className="w-4 h-4 flex-shrink-0 rb-tl-prompt-chevron"
                      aria-hidden="true"
                      data-open={openSection === s.key ? 'true' : 'false'}
                    />
                  </button>
                  {openSection === s.key && (
                    <div className="px-3 pb-3 pt-2">
                      {/* A native textarea in the kit's `ui-input`, as both
                          siblings' prompt editors are: the kit TextArea
                          reverts on Escape, which wiped an unsaved draft
                          (review round 1). */}
                      <textarea
                        value={editingPrompts[s.key] || ''}
                        onChange={(e) =>
                          setEditingPrompts(prev => ({ ...prev, [s.key]: e.target.value }))
                        }
                        onKeyDown={keepEscape}
                        disabled={promptsLocked}
                        aria-label={`${s.title} prompt`}
                        className="ui-input w-full h-48 resize-none"
                        data-surface="dark"
                      />
                      <div className="flex gap-3 mt-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={promptsLocked}
                          className="-ml-2.5 focus-visible:-outline-offset-2"
                          onClick={() =>
                            setEditingPrompts(prev => ({ ...prev, [s.key]: s.defaultVal }))
                          }
                        >
                          Reset to default
                        </Button>
                        <Button size="sm" variant="ghost" disabled={promptsLocked} onClick={savePrompts}>
                          Save
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </Drawer>

      {/* ── Task Template Manager popup: B2's kit Dialog, a SIBLING of the
          drawer — the kit Dialog does not portal, and inside the drawer it
          would share the drawer's stacking context (60) under its own 70 ── */}
      {showTemplateManager && (
        <TaskTemplateManager onClose={() => setShowTemplateManager(false)} />
      )}
    </>
  )
}

// ============================================================
// HelpModal — the kit's Dialog (reading, 720), the one D.O.G.'s Help
// uses (UI overhaul B3c): a sidebar of pages and the page, two columns
// that scroll on their own at a fixed height, so changing page does not
// resize it. It was an 850px hand-rolled modal with its own backdrop,
// header and close button; the Dialog brings Escape (Q17, ruled), the
// modal stack and focus management, and keeps the backdrop click that
// closed it. Exported so Rabbit.jsx can render it outside TimelineView.
// ============================================================
export function HelpModal({ helpPage, setHelpPage, onClose }) {
  return (
    <Dialog
      title="Help & documentation"
      onClose={onClose}
      dismissOnBackdrop
      width="reading"
      className="rb-tl-help"
    >
      <nav className="rb-tl-help-side" aria-label="Help contents">
        <div className="rb-tl-help-list">
          {RABBIT_HELP_SIDEBAR_ITEMS.map(item => (
            <button
              key={item.id}
              type="button"
              onClick={() => setHelpPage(item.id)}
              className="rb-tl-help-item"
              data-active={helpPage === item.id ? 'true' : 'false'}
              aria-current={helpPage === item.id ? 'page' : undefined}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="rb-tl-help-version">RABBIT v0.1.0</div>
      </nav>
      <div className="rb-tl-help-content">
        <RabbitHelpContent helpPage={helpPage} theme="dark" />
      </div>
    </Dialog>
  )
}

// ZoomControls — the legacy zoom strip DetailZoomToolbar replaced — had no
// caller and carried a sixth active-state idiom; B3b deleted it (TL-36).

// ============================================================
// TimelineLegend — what the bars' tones and the chart's marks mean
// (UI overhaul B3c; plan §5 B3, "the legend, once"). ONE component,
// drawn once, on its own line between the minimap and the detail toolbar,
// so it serves both charts. Every swatch wears `.rb-tl-tone` with the very
// attributes a bar carries, so the legend reads the bars' own rules and
// cannot disagree with a bar. A list of words, not a control: nothing in it
// takes a click (C1).
//
// Placement, measured (hand-off §3): the detail toolbar has 385px free at
// 1440x900, 225 at 1280 and is already 31px over at 1024; the summary band
// fits one line at 1280 only with 16px between figures (B3b). The legend is
// about 900px, so neither holds it and it takes its own line; it wraps
// rather than clip on a window narrower than it.
// ============================================================
const LEGEND_TONES = [
  { key: 'not-started', label: 'Not started', shape: 'task',  status: undefined,        critical: 'false', title: 'Not started or waiting to start; a phase with no status' },
  { key: 'in-progress', label: 'In progress', shape: 'task',  status: 'in_progress',    critical: 'false', title: 'In progress; an active phase' },
  { key: 'critical',    label: 'Critical',    shape: 'task',  status: 'in_progress',    critical: 'true',  title: 'In progress on the critical path' },
  { key: 'review',      label: 'Review',      shape: 'task',  status: 'pending_review', critical: 'false', title: 'Pending review; needs revisions is the stronger fill' },
  { key: 'on-hold',     label: 'On hold',     shape: 'task',  status: 'on_hold',        critical: 'false', title: 'On hold; a delayed phase' },
  { key: 'blocked',     label: 'Blocked',     shape: 'task',  status: 'blocked',        critical: 'false', title: 'Blocked' },
  { key: 'done',        label: 'Done',        shape: 'task',  status: 'approved',       critical: 'false', title: 'Approved; final is the stronger fill' },
  { key: 'completed',   label: 'Completed',   shape: 'phase', status: 'completed',      critical: 'false', title: 'A completed phase or group' },
]
const LEGEND_LINKS = [
  { key: 'task-link',  label: 'Task link',  dash: undefined, title: 'A dependency between two tasks' },
  { key: 'phase-link', label: 'Phase link', dash: '5 3',     title: 'A dependency between two phases' },
]

function TimelineLegend() {
  return (
    <ul className="text-caption rb-tl-legend" aria-label="Legend">
      {LEGEND_TONES.map(t => (
        <li key={t.key} className="rb-tl-legend-item" title={t.title}>
          <span
            aria-hidden="true"
            className="rounded-control rb-tl-tone rb-tl-legend-swatch"
            data-shape={t.shape}
            data-status={t.status}
            data-critical={t.critical}
          />
          {t.label}
        </li>
      ))}
      <li className="rb-tl-legend-item" title="A key date, in its own colour when it has one">
        <span aria-hidden="true" className="rb-tl-legend-ms" />
        Key date
      </li>
      <li className="rb-tl-legend-item" title="Today">
        <span aria-hidden="true" className="rb-tl-legend-today" />
        Today
      </li>
      {LEGEND_LINKS.map(l => (
        <li key={l.key} className="rb-tl-legend-item" title={l.title}>
          <svg aria-hidden="true" className="rb-tl-legend-link" width="20" height="8" viewBox="0 0 20 8">
            <line x1="0" y1="4" x2="15" y2="4" stroke="var(--color-ink-2)" strokeWidth="1.5" strokeDasharray={l.dash} />
            <path d="M 14 1 L 19 4 L 14 7 z" fill="var(--color-ink-2)" />
          </svg>
          {l.label}
        </li>
      ))}
    </ul>
  )
}

// ============================================================
// SummaryBand
// ============================================================

function SummaryBand({
  summary,
  minimapZoomDays, minimapMinDays, minimapMaxDays, minimapSnapDays,
  onMinimapZoomChange, onMinimapFitProject, onMinimapCenterToday,
}) {
  // Snap-tolerant slider input: if the user lands within the
  // snap tolerance of a configured snap point, pull the value
  // hard to that point so 1y/2y/5y feel magnetic. Tolerance is a
  // generous % of the full range so the snap zone is visible at
  // typical slider widths (~14 px on a 260 px slider).
  const SNAP_TOLERANCE_FRAC = 0.045
  const snapTolerance = Math.max(20, Math.round((minimapMaxDays - minimapMinDays) * SNAP_TOLERANCE_FRAC))
  function handleSliderInput(e) {
    const raw = Number(e.target.value)
    if (!Number.isFinite(raw)) return
    let snapped = raw
    let bestDist = Infinity
    for (const s of minimapSnapDays || []) {
      const d = Math.abs(raw - s)
      if (d <= snapTolerance && d < bestDist) {
        bestDist = d
        snapped = s
      }
    }
    onMinimapZoomChange?.(snapped)
  }

  // The span the minimap draws, as a reader would say it, to one decimal
  // (spanLabel): it used to round 2.35 years to "2 yr", and Fit on a
  // 137-day project — under the slider's own six-month end, where the
  // thumb pins — to "5 mo". Fit's behaviour is unchanged (C1); the readout
  // now says what is drawn.
  const zoomLabel = minimapZoomDays != null ? spanLabel(minimapZoomDays) : ''

  return (
    <div className="flex items-center gap-2 px-6 py-2 flex-shrink-0 rb-tl-band">
      {/* Title */}
      <CalendarDays className="w-4 h-4 flex-shrink-0 rb-tl-band-icon" aria-hidden="true" />
      <span className="text-label uppercase flex-shrink-0 rb-tl-band-title">
        Timeline
      </span>

      {/* The eight figures on the kit's Stat (TL-07; its third caller after
          the Summary and Tasks views): the name above at the Label step, the
          figure below in the mono at tabular figures, so the numbers read as
          figures and not as one more line of chrome. No icons — one glyph
          used to stand for three metrics. Blocked above zero puts its figure
          in the danger tone, as the tile did. */}
      <div className="flex items-center gap-x-4 gap-y-2 flex-wrap min-w-0 ml-4">
        <Stat label="Phases"        value={summary.phases} />
        <Stat label="Assets"        value={summary.assets} />
        <Stat label="Tasks"         value={summary.tasks} />
        <Stat label="Critical"      value={summary.critical} />
        <Stat label="Blocked"       value={summary.blocked} valueTone={summary.blocked > 0 ? 'danger' : undefined} />
        <Stat label="Span"          value={`${summary.spanDays} d`} />
        <Stat label="Working"       value={`${summary.workingDays} d`} />
        <Stat label="Critical days" value={`${summary.criticalDays.toFixed(1)} d`} />
      </div>

      {/* Minimap controls — right-aligned. Fit + Today buttons sit
          on the LEFT of the slider so the mouse travels the same
          distance from the summary tiles to reach them. Slider is
          ~half the previous width (120px) with snap tick marks
          rendered above the track at 1y/2y/5y. Fit and Today are the
          kit's secondary Button, their titles unchanged. */}
      {onMinimapZoomChange && (
        <div className="ml-auto flex items-center gap-2 flex-shrink-0">
          <Button size="sm" icon={Maximize2} onClick={onMinimapFitProject} title="Fit minimap to project start/end">
            Fit
          </Button>
          <Button size="sm" icon={Crosshair} onClick={onMinimapCenterToday} title="Center minimap on today">
            Today
          </Button>
          <span className="text-label uppercase ml-1 rb-tl-span-label">
            Zoom
          </span>
          <span className="text-caption rb-tl-span-end">{spanLabel(minimapMinDays)}</span>
          <div className="relative" style={{ width: SPAN_TRACK_W, height: 22 }}>
            {/* Snap stop lines at 1 / 2 / 5 years — BEHIND the input, each
                placed by snapLeft() from the thumb's styled width
                (SPAN_THUMB_W, which the sheet gives the thumb), so a mark
                and the value it marks are the same pixel; the thumb covers
                a mark when it lands on it. The old overlay guessed "the
                typical thumb half-width" (8px) on a native thumb. */}
            {(minimapSnapDays || []).map(s => (
              <div
                key={`line-${s}`}
                className="absolute pointer-events-none rb-tl-span-snap"
                style={{ left: snapLeft(s, minimapMinDays, minimapMaxDays, SPAN_TRACK_W, SPAN_THUMB_W) }}
              />
            ))}
            <input
              type="range"
              min={minimapMinDays}
              max={minimapMaxDays}
              step={1}
              value={minimapZoomDays ?? minimapMinDays}
              onInput={handleSliderInput}
              onChange={handleSliderInput}
              className="absolute inset-x-0 inset-y-0 rb-tl-span-range"
              title={`Minimap span: ${zoomLabel}`}
            />
          </div>
          <span className="text-caption rb-tl-span-end">{spanLabel(minimapMaxDays)}</span>
          <span className="text-dense font-mono tabular-nums rb-tl-span-value">
            {zoomLabel}
          </span>
        </div>
      )}
    </div>
  )
}

/** The minimap zoom slider's track and thumb, in px. The thumb's width is
    also set in rabbitTimeline.css (`.rb-tl-span-range`'s thumb), and
    rabbitTimelineCss.test.js holds the two to the same number: snapLeft()
    is exact only while they agree. */
const SPAN_TRACK_W = 195
const SPAN_THUMB_W = 14

// ─── Lifecycle state classification ───────────────────────────
//
// Three states the user reads at a glance:
//   • completed — done, faded out
//   • active    — happening right now, gently emphasized
//   • upcoming  — not started yet, outlined / muted
//
// UX principles in play here (Hick's Law + Von Restorff effect):
// keep the palette CALM so the eye isn't fighting noise. Only the
// active state carries warm color; everything else recedes. This
// way the user's attention naturally goes to what's happening
// "now" without screaming for it.
function lifecycleState(start, end, status) {
  // Status field overrides date-based detection. final/approved
  // means the user has explicitly closed it.
  if (status === 'final' || status === 'approved') return 'completed'
  const today = TODAY
  if (end && end < today) return 'completed'
  if (start && start > today) return 'upcoming'
  return 'active'
}

// barTone() — the palette of a phase, task or subgroup bar — lives in
// rabbitTimeline.css since UI overhaul B3 (stage 1, the state
// extraction): `.rb-tl-tone`, keyed on the data-shape, data-status,
// data-life and data-critical that OverviewBar and DetailBar now carry,
// with every branch a named rule and every value transcribed unchanged.
// lifecycleState() above still decides data-life.

// ============================================================
// Schedule + row builders
// ============================================================

// ── A task's items, as the builders read them (VW1m, 2026-10-16) ──────────
// Audrey (2026-10-16): "lets not have main asset be a thing. thats not needed
// and i dont like. instead lets do the same as the grouping option. make the
// grouping a group in the timeline as well." Grouped by asset (scene, shot,
// level, experience) a task sits in the row of its COMBINATION of them: one
// item, that item's row (every item keeps its row, as before, even empty);
// two or more, a row named for them all ("Lighthouse Interior, Storm
// Lantern"), after the single rows, A to Z; none, No asset, last. One row per
// task, so the tk- keys, the arrows and the phase-drag ghosts are untouched.
// The contract: item 2 of docs/sessions/handoffs/po-vw1m-2026-10-16.md.
//
// `lookup` is the model's buildItemLookup (a task's LIVE items, in the
// display order). Without one (a caller that has none, the tests), a task's
// one item of a kind is its own single field, read as before.
function itemIdsOf(lookup, task, kind) {
  if (lookup) return lookup.idsOf(task, kind)
  const id = task?.[KIND_FIELD[kind]]
  return id == null || id === '' ? [] : [id]
}

// VW1m review round 1 (R1-3): a task row's words when a link of `kind` names
// a row the project no longer has (post-overhaul S5d: a viewed bid version
// points at the rows of its day), else undefined. Read from the single field
// with no lookup, as S5d read it; through the lookup, which reads live items
// only, from `savedIdsOf` — a viewed version's saved ids, which the Timeline
// hands over while viewing and only then (live, an item in the trash is
// hidden without a word, her Q-N4).
function goneLinkTip(kind, word, rowById, itemLookup, savedIdsOf) {
  return (t) => {
    const ids = itemLookup ? (savedIdsOf ? savedIdsOf(t, kind) : []) : itemIdsOf(null, t, kind)
    return ids.some(id => !rowById[id]) ? `${word}: no longer in the project` : undefined
  }
}

// R1-3: a viewed version's saved item ids, every one (live or since gone),
// by task and kind, from its task_items-shaped rows (versionTaskItems).
function savedIdsReader(items) {
  const byTask = new Map()
  for (const i of items || []) {
    if (!i || i.task_id == null) continue
    const k = String(i.task_id)
    if (!byTask.has(k)) byTask.set(k, {})
    const kinds = byTask.get(k)
    ;(kinds[i.entity_type] || (kinds[i.entity_type] = [])).push(i.entity_id)
  }
  return (task, kind) => byTask.get(String(task?.id))?.[kind] || []
}

// A combination's key, the model's: its ids sorted, joined with '|'.
const combinationKey = (ids) => ids.map(String).sort().join('|')
// Combination rows read A to Z by their names, numbers as numbers.
const LABEL_ORDER = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const byLabel = (a, b) => LABEL_ORDER.compare(a.label, b.label) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)

// VW1m (2026-10-16): a task's phase — its own, when it names a phase; else
// the phase every one of its live assets is in, when they share one; else
// none (Unphased). The one rule for the rows, the schedule, the minimap's
// counts, a phase bar's drag and the new-task form (it was the task's main
// asset's phase).
function sharedAssetPhase(assetIds, assetById, phaseById) {
  let shared = null
  for (const id of assetIds) {
    const pid = assetById[id]?.phase_id
    if (!pid || !phaseById[pid] || (shared && shared !== pid)) return null
    shared = pid
  }
  return shared
}
function phaseOfTask(task, { phaseById, assetById, lookup = null }) {
  if (task.phase_id && phaseById[task.phase_id]) return task.phase_id
  return sharedAssetPhase(itemIdsOf(lookup, task, 'asset'), assetById, phaseById)
}

// VW1m (2026-10-16): a viewed bid version groups by its own snapshot's items
// (Q-N7, interim: a version keeps every item): the item rows the version
// view hands over when it has them; else each saved task's `items` (kind →
// ids); else, a version saved before, its single fields. Exported for
// timelineCombinationRows.test.jsx.
export function versionTaskItems(view) {
  if (Array.isArray(view?.taskItems)) return view.taskItems
  const out = []
  for (const t of view?.tasks || []) {
    if (!t || t.id == null) continue
    const saved = t.items && typeof t.items === 'object' ? t.items : null
    for (const kind of ITEM_KINDS) {
      const ids = saved ? (Array.isArray(saved[kind]) ? saved[kind] : []) : itemIdsOf(null, t, kind)
      for (const id of ids) out.push({ task_id: t.id, entity_type: kind, entity_id: id })
    }
  }
  return out
}

// VW1m (2026-10-16): tasks bucketed by their combination of one kind, among
// the rows `rowById` holds — `one` (an item's id → its tasks), `many` (each
// combination of two or more: { key, ids, label, tasks }, A to Z by label)
// and `none`.
// VW1d (2026-10-25; design §4.11, step 0 review finding 8): `saved`, the
// project's groupings of the kind on the Tasks table (her Q-D2, Q-D4: "make
// the grouping a group in the timeline as well"), each an id list with every
// item live: one of two or more items the rows hold is a combination row,
// empty or not (a grouping of one adds nothing: each item has its row).
function bucketByCombination(tasks, kind, rowById, lookup, nameOf, saved = []) {
  const one = {}
  const many = new Map()
  const none = []
  for (const t of tasks) {
    const ids = itemIdsOf(lookup, t, kind).filter(id => rowById[id])
    if (ids.length === 1) {
      if (!one[ids[0]]) one[ids[0]] = []
      one[ids[0]].push(t)
    } else if (ids.length > 1) {
      const key = combinationKey(ids)
      if (!many.has(key)) many.set(key, { key, ids, label: ids.map(id => nameOf(rowById[id])).join(', '), tasks: [] })
      many.get(key).tasks.push(t)
    } else {
      none.push(t)
    }
  }
  for (const raw of Array.isArray(saved) ? saved : []) {
    const ids = (raw || []).filter(id => rowById[id])
    if (ids.length < 2 || ids.length !== raw.length) continue
    const ordered = lookup ? ids.slice().sort(lookup.orderOf(kind)) : ids
    const key = combinationKey(ordered)
    if (!many.has(key)) many.set(key, { key, ids: ordered, label: ordered.map(id => nameOf(rowById[id])).join(', '), tasks: [] })
  }
  return { one, many: [...many.values()].sort(byLabel), none }
}

// VW1m (2026-10-16): a combination's rows, after the single items' rows: its
// header (named for its items, the whole name on hover; no bar, opens
// nothing, never moves as a phase: `groupOnly`), its tasks, anything nested
// (`inner`: group by scene's shots) and its "+ New task". `items` are what a
// drop on it or a new task from it takes. Its id is its row key, so it never
// meets an item's own id.
function pushCombinationRows(rows, combo, { prefix, depth = 0, items, collapsedSet, sortTasks, schedule, tooltipOf = () => undefined, inner = null }) {
  const id = `grp-${prefix}-${combo.key}`
  const collapsed = collapsedSet?.has(id)
  rows.push({
    key: id, kind: 'phase', isSubgroup: true, groupOnly: true,
    label: combo.label, tooltip: combo.label,
    phase: { id, name: combo.label },
    phaseHint: id, depth, collapsed, hasChildren: true, items,
  })
  if (collapsed) return
  for (const t of sortTasks(combo.tasks)) {
    const sched = schedule.tasks[t.id]
    rows.push({
      key: `tk-${t.id}`, kind: 'task',
      label: t.title || 'Untitled task', task: t,
      tooltip: tooltipOf(t),
      phaseHint: id, depth: depth + 1,
      start: sched?.start, end: sched?.end,
    })
  }
  if (inner) inner()
  rows.push({
    key: `dz-${id}`,
    kind: 'drop-zone',
    label: '+ New task',
    phase: { id, name: combo.label },
    phaseHint: id,
    depth: depth + 1,
  })
}

// buildSchedule returns { tasks: { id → { start, end } }, phases: { id → { start, end } } }.
// Tasks: explicit start/end if set, otherwise lay out from the
// dependency DAG with bid_days. Phases: explicit start/end if
// set, otherwise derived from earliest child start to latest
// child end.
function buildSchedule({ phases, assets, tasks, dependencies, itemLookup = null }) {
  const taskMap = {}
  const taskById = Object.fromEntries(tasks.map(t => [t.id, t]))
  const successors = {}
  const predecessors = {}
  for (const t of tasks) { successors[t.id] = []; predecessors[t.id] = [] }
  for (const dep of dependencies || []) {
    if (!taskById[dep.predecessor_id] || !taskById[dep.successor_id]) continue
    successors[dep.predecessor_id].push({ id: dep.successor_id, lag: dep.lag_days || 0 })
    predecessors[dep.successor_id].push({ id: dep.predecessor_id, lag: dep.lag_days || 0 })
  }

  const inDeg = Object.fromEntries(tasks.map(t => [t.id, predecessors[t.id].length]))
  const queue = tasks.filter(t => inDeg[t.id] === 0).map(t => t.id)
  const topo = []
  while (queue.length) {
    const id = queue.shift()
    topo.push(id)
    for (const { id: succ } of successors[id]) {
      inDeg[succ] -= 1
      if (inDeg[succ] === 0) queue.push(succ)
    }
  }
  if (topo.length !== tasks.length) {
    for (const t of tasks) if (!topo.includes(t.id)) topo.push(t.id)
  }

  for (const id of topo) {
    const t = taskById[id]
    const explicitStart = parseDate(t.start_date)
    const explicitEnd   = parseDate(t.end_date)
    let start
    let end
    if (explicitStart && explicitEnd) {
      start = explicitStart
      end   = explicitEnd
    } else {
      let earliest = TODAY
      for (const { id: predId, lag } of predecessors[id]) {
        const predEntry = taskMap[predId]
        if (predEntry?.end) {
          const candidate = addDays(predEntry.end, lag || 0)
          if (candidate > earliest) earliest = candidate
        }
      }
      start = explicitStart || earliest
      const dur = Math.max(1, Number(t.bid_days || 1))
      end = addDays(start, dur)
    }
    taskMap[id] = { start, end }
  }

  // Phase schedule. Phases form a tree via parent_phase_id; a
  // parent's derived span covers every descendant phase's tasks
  // too, so the bar at the top of a Pre-production group always
  // hugs whatever its sub-phases / assets actually contain.
  const phaseMap = {}
  const assetById = Object.fromEntries(assets.map(a => [a.id, a]))
  const phaseById = Object.fromEntries(phases.map(p => [p.id, p]))
  const childrenByParent = groupPhasesByParent(phases)

  function descendantPhaseIds(rootId) {
    const out = new Set([rootId])
    const stack = [rootId]
    while (stack.length) {
      const id = stack.pop()
      for (const child of childrenByParent[id] || []) {
        if (!out.has(child.id)) {
          out.add(child.id)
          stack.push(child.id)
        }
      }
    }
    return out
  }

  // Every phase ALWAYS gets a bar. Priority:
  //   1. Explicit start_date + end_date on the phase row.
  //   2. Derived span from descendant tasks (this phase + subphases).
  //   3. Partial explicit date → pad out 14d on the missing side.
  //   4. Fallback: today → today + 14d so the user can still see /
  //      drag the phase bar. A phase without any of these is the
  //      thread-like, begin-less / end-less row the user reported.
  for (const p of phases) {
    const explicitStart = parseDate(p.start_date)
    const explicitEnd   = parseDate(p.end_date)
    if (explicitStart && explicitEnd) {
      phaseMap[p.id] = { start: explicitStart, end: explicitEnd }
      continue
    }
    // Derive from any task whose phase (its own, else the one its assets
    // share: phaseOfTask, VW1m) is this phase OR any of its descendants.
    const includedPhases = descendantPhaseIds(p.id)
    let min = null
    let max = null
    for (const t of tasks) {
      const tPhaseId = phaseOfTask(t, { phaseById, assetById, lookup: itemLookup })
      if (!tPhaseId || !includedPhases.has(tPhaseId)) continue
      const sched = taskMap[t.id]
      if (!sched) continue
      if (!min || sched.start < min) min = sched.start
      if (!max || sched.end   > max) max = sched.end
    }
    if (min && max) {
      phaseMap[p.id] = { start: explicitStart || min, end: explicitEnd || max }
    } else if (explicitStart || explicitEnd) {
      const s = explicitStart || addDays(explicitEnd, -14)
      const e = explicitEnd   || addDays(explicitStart, 14)
      phaseMap[p.id] = { start: s, end: e }
    } else {
      // Fallback — no dates, no descendant tasks. Still render a
      // bar so the user can drag / edit it into place.
      phaseMap[p.id] = { start: TODAY, end: addDays(TODAY, 14), fallback: true }
    }
  }

  // Second pass: a parent phase whose own dates came from a fallback
  // should expand to cover its now-known sub-phase bars too.
  let changed = true
  let guard = 0
  while (changed && guard++ < 8) {
    changed = false
    for (const p of phases) {
      const kids = childrenByParent[p.id] || []
      if (kids.length === 0) continue
      const me = phaseMap[p.id]
      if (!me) continue
      let min = me.start
      let max = me.end
      for (const k of kids) {
        const ks = phaseMap[k.id]
        if (!ks) continue
        if (ks.start < min) min = ks.start
        if (ks.end   > max) max = ks.end
      }
      if (min !== me.start || max !== me.end) {
        phaseMap[p.id] = { ...me, start: min, end: max }
        changed = true
      }
    }
  }

  return { tasks: taskMap, phases: phaseMap }
}

// ============================================================
// buildRowsByGrouping — dispatches to the right row builder
// ============================================================

// Exported for timelineShotLists.test.jsx (post-overhaul S3c), which holds
// group-by-scene's resolution of another list's rows to account, and
// timelineCombinationRows.test.jsx (VW1m). `itemLookup` (VW1m, optional): the
// model's buildItemLookup over the task items; without it each builder reads
// a task's single fields, as before. `savedIdsOf` (review round 1, R1-3,
// optional): while a version is viewed, its saved ids of a kind for a task
// (savedIdsReader), so a link to a row the project no longer has is said.
// `groupings` (VW1d, optional): the project's groupings on the Tasks table,
// `{ asset, scene, shot, level, experience }` each a list of id lists with
// every item live — rows even while empty (design §4.11, finding 8).
export function buildRowsByGrouping({
  groupBy, phases, assets, tasks, schedule, sortOrder = 'asc', collapsedSet = null,
  teamAssignments = [], teamMembers = [],
  scenes = [], shots = [], levels = [], experiences = [],
  sceneById = null, shotById = null, homeOf = null,
  itemLookup = null, savedIdsOf = null, groupings = null,
}) {
  switch (groupBy) {
    case 'team':
      return buildRowsByTeam({ phases, assets, tasks, schedule, sortOrder, collapsedSet, teamAssignments, teamMembers })
    case 'asset':
      return buildRowsByAsset({ phases, assets, tasks, schedule, sortOrder, collapsedSet, itemLookup, savedIdsOf, saved: groupings?.asset })
    case 'scene':
      return buildRowsByScene({ phases, assets, tasks, scenes, shots, schedule, sortOrder, collapsedSet, sceneById, shotById, homeOf, itemLookup, savedIdsOf, saved: groupings })
    case 'level':
      return buildRowsByLevel({ tasks, levels, schedule, sortOrder, collapsedSet, itemLookup, savedIdsOf, saved: groupings?.level })
    case 'experience':
      return buildRowsByExperience({ tasks, experiences, schedule, sortOrder, collapsedSet, itemLookup, savedIdsOf, saved: groupings?.experience })
    case 'phase':
    default:
      return buildRows({ phases, assets, tasks, schedule, sortOrder, collapsedSet, itemLookup })
  }
}

// buildRows builds the detail-pane row list as a depth-first
// walk of the phase tree. The timeline is a two-level structure —
// phases (and sub-phases) with tasks directly inside. Assets are a
// categorization concept that lives off-timeline; they don't get
// their own rows here.
//
//   Phase A                          (depth 0)
//     Task X                         (depth 1)
//     Task Y                         (depth 1)
//     Sub-phase A1                   (depth 1)
//       Task Z                       (depth 2)
//   Phase B                          (depth 0)
//   Unphased                         (depth 0, only if any tasks)
//
// A task's effective phase is (phaseOfTask, VW1m 2026-10-16):
//     task.phase_id                   (if set), else
//     the phase all its live assets share (if they share one), else
//     null (lives under the Unphased bucket).
// It was the phase of the task's main asset (its first).
//
// Empty phases still render so the user can see the structure they
// built and drag bars into them.
function buildRows({ phases, assets, tasks, schedule, sortOrder = 'asc', collapsedSet = null, itemLookup = null }) {
  const childrenByParent = groupPhasesByParent(phases)
  const assetById = Object.fromEntries(assets.map(a => [a.id, a]))
  const phaseById = Object.fromEntries(phases.map(p => [p.id, p]))
  const sign = sortOrder === 'desc' ? -1 : 1

  // Compute a task's effective phase_id.
  function effectivePhaseOf(task) {
    return phaseOfTask(task, { phaseById, assetById, lookup: itemLookup })
  }

  // Bucket tasks flat-by-phase. No asset nesting.
  const tasksByPhase = {}   // { [phaseId]: Task[] }
  const unphasedTasks = []
  for (const t of tasks) {
    const epid = effectivePhaseOf(t)
    if (!epid) { unphasedTasks.push(t); continue }
    if (!tasksByPhase[epid]) tasksByPhase[epid] = []
    tasksByPhase[epid].push(t)
  }

  // Task ordering inside a phase: sort by start date (scheduled or
  // explicit), then by title as a stable tiebreaker. Honors the
  // sortOrder argument so the user can flip ascending / descending
  // from the toolbar toggle.
  function sortTasks(list) {
    return list.slice().sort((a, b) => {
      const as = schedule.tasks[a.id]?.start
      const bs = schedule.tasks[b.id]?.start
      if (as && bs && as.getTime() !== bs.getTime()) return sign * (as - bs)
      if (as && !bs) return -1
      if (!as && bs) return 1
      return sign * String(a.title || '').localeCompare(String(b.title || ''))
    })
  }

  // Phase ordering at each tree level — same date-then-name rule.
  function sortPhases(list) {
    return list.slice().sort((a, b) => {
      const as = schedule.phases[a.id]?.start
      const bs = schedule.phases[b.id]?.start
      if (as && bs && as.getTime() !== bs.getTime()) return sign * (as - bs)
      if (as && !bs) return -1
      if (!as && bs) return 1
      return sign * String(a.name || '').localeCompare(String(b.name || ''))
    })
  }

  const rows = []

  // hasChildren: anything inside the phase — direct tasks or
  // sub-phases. Drives the collapse chevron's visibility.
  function phaseHasChildren(phase) {
    if ((tasksByPhase[phase.id] || []).length > 0) return true
    if ((childrenByParent[phase.id] || []).length > 0) return true
    return false
  }

  function pushPhase(phase, depth) {
    const phaseSched = schedule.phases[phase.id]
    const collapsed = (collapsedSet && collapsedSet.has(phase.id)) || !!phase.collapsed
    const hasChildren = phaseHasChildren(phase)
    rows.push({
      key:   `ph-${phase.id}`,
      kind:  'phase',
      label: phase.name || 'Untitled phase',
      phase,
      phaseHint: phase.id,
      depth,
      collapsed,
      hasChildren,
      start: phaseSched?.start,
      end:   phaseSched?.end,
    })
    // A collapsed phase hides its entire subtree.
    if (collapsed) return

    // 1) Tasks directly inside this phase.
    for (const t of sortTasks(tasksByPhase[phase.id] || [])) {
      const sched = schedule.tasks[t.id]
      rows.push({
        key:   `tk-${t.id}`,
        kind:  'task',
        label: t.title || 'Untitled task',
        task:  t,
        phaseHint: phase.id,
        depth: depth + 1,
        start: sched?.start,
        end:   sched?.end,
      })
    }

    // 2) Sub-phases (recursive).
    for (const child of sortPhases(childrenByParent[phase.id] || [])) {
      pushPhase(child, depth + 1)
    }

    // 3) Drop zone — trailing "empty space" row that accepts drops
    //    of reparented tasks AND lets the user click to add a new
    //    task directly to this phase.
    rows.push({
      key:   `dz-${phase.id}`,
      kind:  'drop-zone',
      label: '+ New task',
      phase,
      phaseHint:  phase.id,
      depth:      depth + 1,
      phaseStart: phaseSched?.start,
      phaseEnd:   phaseSched?.end,
    })
  }

  for (const ph of sortPhases(childrenByParent['__root__'] || [])) pushPhase(ph, 0)

  // Unphased section — a synthetic phase row that holds every task
  // whose effective phase is null.
  if (unphasedTasks.length > 0) {
    rows.push({
      key: 'ph-unphased',
      kind: 'phase',
      label: 'Unphased',
      depth: 0,
      hasChildren: true,
    })
    for (const t of sortTasks(unphasedTasks)) {
      const sched = schedule.tasks[t.id]
      rows.push({
        key:   `tk-${t.id}`,
        kind:  'task',
        label: t.title || 'Untitled task',
        task:  t,
        depth: 1,
        start: sched?.start,
        end:   sched?.end,
      })
    }
  }

  return rows
}

// ── buildRowsByTeam ─────────────────────────────────────────
// Team Member → Tasks (flat — no phase wrappers)
function buildRowsByTeam({ phases, assets, tasks, schedule, sortOrder = 'asc', collapsedSet, teamAssignments, teamMembers }) {
  const sign = sortOrder === 'desc' ? -1 : 1
  const rows = []
  const memberById = Object.fromEntries(teamMembers.map(m => [m.id, m]))
  const assignmentByMember = Object.fromEntries(teamAssignments.map(a => [a.member_id, a]))

  function sortTasks(list) {
    return list.slice().sort((a, b) => {
      const as = schedule.tasks[a.id]?.start
      const bs = schedule.tasks[b.id]?.start
      if (as && bs && as.getTime() !== bs.getTime()) return sign * (as - bs)
      if (as && !bs) return -1
      if (!as && bs) return 1
      return sign * String(a.title || '').localeCompare(String(b.title || ''))
    })
  }

  // Bucket tasks by assignee — into a group that is DRAWN: a member on the
  // project's team. Post-overhaul S5d: a task assigned to someone the roster
  // knows but the team does not hold was bucketed under a member no group
  // row is drawn for, and vanished from this grouping (older than S5; a
  // viewed bid version, whose people may have left the team since, made it
  // likelier). It reads under Unassigned instead — never dropped, the S3c
  // rule — and its row says who it points at. "No longer in the project" is
  // said only once the roster has someone in it (review round 1, R1-09):
  // while it loads it holds no one, and every assigned task said its person
  // had gone.
  const drawn = new Set(teamAssignments.map(a => a.member_id).filter(id => memberById[id]))
  const rosterRead = teamMembers.length > 0
  const tasksByMember = {}   // { memberId: Task[] }
  const unassignedTasks = []
  const offTeam = new Map()  // { taskId: what its assignee is, said }
  for (const t of tasks) {
    const mid = t.assignee_id && drawn.has(t.assignee_id) ? t.assignee_id : null
    if (mid) {
      if (!tasksByMember[mid]) tasksByMember[mid] = []
      tasksByMember[mid].push(t)
    } else {
      unassignedTasks.push(t)
      const who = t.assignee_id ? memberById[t.assignee_id]?.name : null
      if (who) offTeam.set(t.id, `Assignee “${who}”: not on this project's team`)
      else if (t.assignee_id && rosterRead) offTeam.set(t.id, 'Assignee: no longer in the project')
    }
  }

  // Sort members by name
  const sortedMembers = teamAssignments
    .map(a => memberById[a.member_id])
    .filter(Boolean)
    .slice()
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))

  for (const member of sortedMembers) {
    const memberTasks = tasksByMember[member.id] || []
    const assignment = assignmentByMember[member.id]
    const collapsed = collapsedSet?.has(member.id)
    const mStart = parseDate(assignment?.start_date)
    const mEnd = parseDate(assignment?.end_date)
    rows.push({
      key: `grp-tm-${member.id}`,
      kind: 'phase',
      isSubgroup: true,
      // VW1m (2026-10-16): a team member's row only groups — no Edit
      // phase, no phase move (it did both, by the member's id).
      groupOnly: true,
      label: member.name || 'Unnamed',
      phase: { id: member.id, name: member.name || 'Unnamed', start_date: assignment?.start_date, end_date: assignment?.end_date },
      phaseHint: member.id,
      depth: 0,
      collapsed,
      hasChildren: true,
      start: mStart, end: mEnd,
    })
    if (collapsed) continue
    for (const t of sortTasks(memberTasks)) {
      const sched = schedule.tasks[t.id]
      rows.push({
        key: `tk-${t.id}`, kind: 'task',
        label: t.title || 'Untitled task', task: t,
        phaseHint: member.id, depth: 1,
        start: sched?.start, end: sched?.end,
      })
    }
    rows.push({
      key: `dz-${member.id}`,
      kind: 'drop-zone',
      label: '+ New task',
      phase: { id: member.id, name: member.name || 'Unnamed' },
      phaseHint: member.id,
      depth: 1,
      phaseStart: mStart, phaseEnd: mEnd,
    })
  }

  // Unassigned tasks
  if (unassignedTasks.length > 0) {
    const unassignedCollapsed = collapsedSet?.has('__unassigned__')
    rows.push({
      key: 'grp-tm-unassigned',
      kind: 'phase',
      isSubgroup: true,
      groupOnly: true,
      label: 'Unassigned',
      phase: { id: '__unassigned__', name: 'Unassigned' },
      phaseHint: '__unassigned__',
      depth: 0,
      collapsed: unassignedCollapsed,
      hasChildren: true,
    })
    if (!unassignedCollapsed) {
      for (const t of sortTasks(unassignedTasks)) {
        const sched = schedule.tasks[t.id]
        rows.push({
          key: `tk-${t.id}`, kind: 'task',
          label: t.title || 'Untitled task', task: t,
          tooltip: offTeam.get(t.id),
          phaseHint: '__unassigned__', depth: 1,
          start: sched?.start, end: sched?.end,
        })
      }
      rows.push({
        key: 'dz-__unassigned__',
        kind: 'drop-zone',
        label: '+ New task',
        phase: { id: '__unassigned__', name: 'Unassigned' },
        phaseHint: '__unassigned__',
        depth: 1,
      })
    }
  }
  return rows
}

// ── buildRowsByAsset ────────────────────────────────────────
// Asset → Tasks (flat — no phase wrappers)
function buildRowsByAsset({ phases, assets, tasks, schedule, sortOrder = 'asc', collapsedSet, itemLookup = null, savedIdsOf = null, saved = [] }) {
  const sign = sortOrder === 'desc' ? -1 : 1
  const rows = []
  const assetById = Object.fromEntries(assets.map(a => [a.id, a]))

  function sortTasks(list) {
    return list.slice().sort((a, b) => {
      const as = schedule.tasks[a.id]?.start
      const bs = schedule.tasks[b.id]?.start
      if (as && bs && as.getTime() !== bs.getTime()) return sign * (as - bs)
      if (as && !bs) return -1
      if (!as && bs) return 1
      return sign * String(a.title || '').localeCompare(String(b.title || ''))
    })
  }

  // Bucket tasks by their combination of assets (VW1m: one asset, its row;
  // several, their combination's row; none, No asset). A link to an asset
  // the project no longer has reads under No asset, and — read from the
  // single field, with no lookup — its row says so (post-overhaul S5d: a
  // viewed bid version points at the assets of its day). Through the
  // lookup such an asset is not live and is left out (her Q-N4); review
  // round 1 (R1-3): a viewed version's task says so again, on whichever row
  // it sits (goneLinkTip).
  const {
    one: tasksByAsset,      // { assetId: Task[] }
    many: assetCombos,      // [{ key, ids, label, tasks }]
    none: noAssetTasks,
  } = bucketByCombination(tasks, 'asset', assetById, itemLookup, a => a.name || 'Untitled asset', saved)
  const goneTip = goneLinkTip('asset', 'Asset', assetById, itemLookup, savedIdsOf)

  // Sort assets by start_date then name
  const sortedAssets = assets.slice().sort((a, b) => {
    const as = parseDate(a.start_date)
    const bs = parseDate(b.start_date)
    if (as && bs && as.getTime() !== bs.getTime()) return sign * (as - bs)
    if (as && !bs) return -1
    if (!as && bs) return 1
    return sign * String(a.name || '').localeCompare(String(b.name || ''))
  })

  // Push each asset as a top-level group header with its tasks
  for (const asset of sortedAssets) {
    const assetTasks = tasksByAsset[asset.id] || []
    const collapsed = collapsedSet?.has(asset.id)
    const aStart = parseDate(asset.start_date)
    const aEnd = parseDate(asset.due_date)
    rows.push({
      key: `grp-as-${asset.id}`,
      kind: 'phase',
      isSubgroup: true,
      assetRef: asset,
      label: asset.name || 'Untitled asset',
      phase: { id: asset.id, name: asset.name || 'Untitled asset', start_date: asset.start_date, end_date: asset.due_date, status: asset.status },
      phaseHint: asset.id,
      depth: 0,
      collapsed,
      hasChildren: true,
      start: aStart, end: aEnd,
      items: { asset: [asset.id] },
    })
    if (collapsed) continue
    for (const t of sortTasks(assetTasks)) {
      const sched = schedule.tasks[t.id]
      rows.push({
        key: `tk-${t.id}`, kind: 'task',
        label: t.title || 'Untitled task', task: t,
        tooltip: goneTip(t),
        phaseHint: asset.id, depth: 1,
        start: sched?.start, end: sched?.end,
      })
    }
    // Drop zone — same pattern as phases
    rows.push({
      key: `dz-${asset.id}`,
      kind: 'drop-zone',
      label: '+ New task',
      phase: { id: asset.id, name: asset.name },
      phaseHint: asset.id,
      depth: 1,
      phaseStart: aStart, phaseEnd: aEnd,
    })
  }

  // VW1m (2026-10-16): each combination of two or more assets that holds a
  // task, after the single rows, A to Z by its name.
  for (const combo of assetCombos) {
    pushCombinationRows(rows, combo, { prefix: 'as', items: { asset: combo.ids }, collapsedSet, sortTasks, schedule, tooltipOf: goneTip })
  }

  // Tasks with no asset (last; VW1m: it only groups, and a drop on it or a
  // new task from it takes no asset)
  if (noAssetTasks.length > 0) {
    const noAssetCollapsed = collapsedSet?.has('__noasset__')
    rows.push({
      key: 'grp-as-noasset',
      kind: 'phase',
      isSubgroup: true,
      groupOnly: true,
      label: NO_KIND_LABEL.asset,
      phase: { id: '__noasset__', name: NO_KIND_LABEL.asset },
      phaseHint: '__noasset__',
      depth: 0,
      collapsed: noAssetCollapsed,
      hasChildren: true,
      items: { asset: [] },
    })
    if (!noAssetCollapsed) {
      for (const t of sortTasks(noAssetTasks)) {
        const sched = schedule.tasks[t.id]
        rows.push({
          key: `tk-${t.id}`, kind: 'task',
          label: t.title || 'Untitled task', task: t,
          tooltip: goneTip(t),
          phaseHint: '__noasset__', depth: 1,
          start: sched?.start, end: sched?.end,
        })
      }
      rows.push({
        key: 'dz-__noasset__',
        kind: 'drop-zone',
        label: '+ New task',
        phase: { id: '__noasset__', name: NO_KIND_LABEL.asset },
        phaseHint: '__noasset__',
        depth: 1,
      })
    }
  }

  return rows
}

// ── buildRowsByScene ────────────────────────────────────────
// Flat Scene → Shot → Tasks (no phase wrappers)
//
// Post-overhaul S3c. `scenes` / `shots` are the ACTIVE list's rows (D10),
// and the groups are those and nothing else. Before S3c a task linked to a
// scene or shot outside them was bucketed under a group this never drew,
// and VANISHED from the Timeline. Audrey's rule of 2026-10-02
// (linkHomes.linksInActive): removing a list never removes the Timeline —
// such a task reads as not assigned (NO_SCENE_GROUP; under its own scene when
// only its shot is outside), its stored link kept, so it is under its scene
// again once the scene is back in the active list; its row's tooltip says
// what it points at (`sceneById` / `shotById`, the provider's lookups over
// EVERY row, and `homeOf` for the lists that hold it). Every scene and shot
// row names its list in its tooltip: the gutter is too dense to print it
// (S3c brief, step 1).
//
// VW1m (2026-10-16): a task's scenes and shots are its items. Its scene row
// is the combination of the scenes of its shots in the active list when it
// has any, else of its own scenes there; inside a scene row, its shot row is
// the combination of those shots. Single scenes and shots keep their rows
// as before; combinations follow them, A to Z. Each link is resolved alone
// (linksInActive with one field), so every one outside the active list is
// named in the task's tooltip, as before.
function buildRowsByScene({ phases, assets, tasks, scenes, shots, schedule, sortOrder = 'asc', collapsedSet, sceneById = null, shotById = null, homeOf = null, itemLookup = null, savedIdsOf = null, saved = null }) {
  const sign = sortOrder === 'desc' ? -1 : 1
  const rows = []
  const tip = (row) => (homeOf ? homeOf(row.id).title(row.name || null) : undefined)
  const active = activeIdsOf(scenes, shots)

  // Group shots by scene
  const shotsByScene = {}
  const sceneOfShot = new Map()
  for (const sh of shots) {
    if (!sh.scene_id || !active.sceneIds.has(sh.scene_id)) continue
    sceneOfShot.set(sh.id, sh.scene_id)
    if (!shotsByScene[sh.scene_id]) shotsByScene[sh.scene_id] = []
    shotsByScene[sh.scene_id].push(sh)
  }

  function sortTasks(list) {
    return list.slice().sort((a, b) => {
      const as = schedule.tasks[a.id]?.start
      const bs = schedule.tasks[b.id]?.start
      if (as && bs && as.getTime() !== bs.getTime()) return sign * (as - bs)
      if (as && !bs) return -1
      if (!as && bs) return 1
      return sign * String(a.title || '').localeCompare(String(b.title || ''))
    })
  }

  // Bucket tasks by scene and shot (flat — ignore phases). Every task lands
  // in exactly one bucket: under its shots when the active list holds them
  // (and their scenes), else under its scenes when the active list holds
  // them, else under NO_SCENE_GROUP — never nowhere. VW1m: one scene or shot,
  // its own row; several, their combination's.
  const tasksByScene = {}   // { sceneId: Task[] }
  const tasksByShot = {}    // { shotId: Task[] }
  const shotCombosOf = {}   // { sceneId: Map(key → { key, ids, label, tasks }) }
  const sceneCombos = new Map() // key → { key, ids, label, tasks, shots: Map }
  const noSceneTasks = []
  const outsideOf = new Map() // { taskId: what its outside links point at }
  const sceneRowById = Object.fromEntries(scenes.map(s => [s.id, s]))
  const shotRowById = Object.fromEntries(shots.map(s => [s.id, s]))
  const inOrder = (kind, ids) => (itemLookup ? ids.slice().sort(itemLookup.orderOf(kind)) : ids.slice())
  const comboOf = (map, kind, ids, nameOf, extra = {}) => {
    const key = combinationKey(ids)
    if (!map.has(key)) {
      const ordered = inOrder(kind, ids)
      map.set(key, { key, ids: ordered, label: ordered.map(nameOf).join(', '), tasks: [], ...extra })
    }
    return map.get(key)
  }
  const sceneName = (id) => sceneRowById[id]?.name || 'Untitled scene'
  const shotName = (id) => shotRowById[id]?.name || 'Untitled shot'
  // Review round 1 (R1-3): a viewed version's links are its saved ids, gone
  // ones too, so one to a scene or shot the project no longer has is named in
  // the task's tooltip ("Shot: no longer in the project", S5d) and the task
  // reads as not assigned; live, the lookup's live items alone (her Q-N4).
  const linksOf = (t, kind) => (itemLookup && savedIdsOf ? savedIdsOf(t, kind) : itemIdsOf(itemLookup, t, kind))
  for (const t of tasks) {
    const outside = []
    const inScenes = []
    for (const id of linksOf(t, 'scene')) {
      const { sceneId, outside: o } = linksInActive({ scene_id: id }, { active, sceneById, shotById, homeOf })
      if (sceneId) inScenes.push(sceneId)
      outside.push(...o)
    }
    const inShots = []
    for (const id of linksOf(t, 'shot')) {
      const { shotId, outside: o } = linksInActive({ shot_id: id }, { active, sceneById, shotById, homeOf })
      if (shotId && sceneOfShot.has(shotId)) inShots.push(shotId)
      outside.push(...o)
    }
    if (outside.length) outsideOf.set(t.id, outside.join('\n'))
    const sceneIds = inShots.length ? [...new Set(inShots.map(id => sceneOfShot.get(id)))] : inScenes
    if (sceneIds.length === 0) {
      noSceneTasks.push(t)
    } else if (sceneIds.length === 1) {
      const sid = sceneIds[0]
      if (inShots.length === 1) {
        if (!tasksByShot[inShots[0]]) tasksByShot[inShots[0]] = []
        tasksByShot[inShots[0]].push(t)
      } else if (inShots.length > 1) {
        if (!shotCombosOf[sid]) shotCombosOf[sid] = new Map()
        comboOf(shotCombosOf[sid], 'shot', inShots, shotName).tasks.push(t)
      } else {
        if (!tasksByScene[sid]) tasksByScene[sid] = []
        tasksByScene[sid].push(t)
      }
    } else {
      const combo = comboOf(sceneCombos, 'scene', sceneIds, sceneName, { shots: new Map() })
      if (inShots.length) comboOf(combo.shots, 'shot', inShots, shotName).tasks.push(t)
      else combo.tasks.push(t)
    }
  }
  // VW1d (design §4.11, finding 8): the project's groupings, rows even while
  // empty. Two or more scenes: a scene combination. Shots: under their one
  // scene as a shot combination (two or more shots), or, spanning several
  // scenes, under a scene combination for those scenes. A grouping naming a
  // scene or shot outside the active list is no row here (S3c reads the
  // active list; the Tasks table, which reads every list, shows it).
  for (const ids of saved?.scene || []) {
    if (ids.length < 2 || !ids.every(id => sceneRowById[id] && active.sceneIds.has(id))) continue
    comboOf(sceneCombos, 'scene', ids, sceneName, { shots: new Map() })
  }
  for (const ids of saved?.shot || []) {
    if (ids.length === 0 || !ids.every(id => sceneOfShot.has(id))) continue
    const sceneIds = [...new Set(ids.map(id => sceneOfShot.get(id)))]
    if (sceneIds.length === 1) {
      if (ids.length < 2) continue
      if (!shotCombosOf[sceneIds[0]]) shotCombosOf[sceneIds[0]] = new Map()
      comboOf(shotCombosOf[sceneIds[0]], 'shot', ids, shotName)
    } else {
      comboOf(comboOf(sceneCombos, 'scene', sceneIds, sceneName, { shots: new Map() }).shots, 'shot', ids, shotName)
    }
  }
  const tooltipOf = (t) => outsideOf.get(t.id)

  // Sort scenes by scene_number then name
  const sortedScenes = scenes.slice().sort((a, b) => {
    const an = a.scene_number || 0, bn = b.scene_number || 0
    if (an !== bn) return sign * (an - bn)
    return sign * String(a.name || '').localeCompare(String(b.name || ''))
  })

  for (const scene of sortedScenes) {
    const directTasks = tasksByScene[scene.id] || []
    const sceneShots = (shotsByScene[scene.id] || []).slice()
      .sort((a, b) => (a.shot_number || 0) - (b.shot_number || 0))
    const shotTaskCount = sceneShots.reduce((n, sh) => n + (tasksByShot[sh.id] || []).length, 0)
    const collapsed = collapsedSet?.has(scene.id)
    const sStart = parseDate(scene.start_date)
    const sEnd = parseDate(scene.end_date)
    rows.push({
      key: `grp-sc-${scene.id}`, kind: 'phase',
      isSubgroup: true,
      // VW1m (2026-10-16): a scene's row only groups (no Edit phase, no
      // phase move); a drop on it or a new task from it takes this scene and
      // no shot of the active list.
      groupOnly: true,
      label: scene.name || 'Untitled scene',
      tooltip: tip(scene),
      phase: { id: scene.id, name: scene.name, start_date: scene.start_date, end_date: scene.end_date, status: scene.status },
      phaseHint: scene.id, depth: 0,
      collapsed, hasChildren: true, start: sStart, end: sEnd,
      items: { scene: [scene.id], shot: [] },
    })
    if (collapsed) continue
    for (const t of sortTasks(directTasks)) {
      const sched = schedule.tasks[t.id]
      rows.push({ key: `tk-${t.id}`, kind: 'task', label: t.title || 'Untitled task', task: t,
        tooltip: outsideOf.get(t.id),
        phaseHint: scene.id, depth: 1, start: sched?.start, end: sched?.end })
    }
    for (const shot of sceneShots) {
      const shotTasks = tasksByShot[shot.id] || []
      const shotCollapsed = collapsedSet?.has(shot.id)
      rows.push({
        key: `grp-sh-${shot.id}`, kind: 'phase',
        isSubgroup: true,
        groupOnly: true,
        label: shot.name || 'Untitled shot',
        tooltip: tip(shot),
        phase: { id: shot.id, name: shot.name, start_date: shot.start_date, end_date: shot.end_date, status: shot.status },
        phaseHint: shot.id, depth: 1,
        collapsed: shotCollapsed, hasChildren: true,
        start: parseDate(shot.start_date), end: parseDate(shot.end_date),
        items: { scene: [scene.id], shot: [shot.id] },
      })
      if (shotCollapsed) continue
      for (const t of sortTasks(shotTasks)) {
        const sched = schedule.tasks[t.id]
        rows.push({ key: `tk-${t.id}`, kind: 'task', label: t.title || 'Untitled task', task: t,
          tooltip: outsideOf.get(t.id),
          phaseHint: shot.id, depth: 2, start: sched?.start, end: sched?.end })
      }
      rows.push({
        key: `dz-${shot.id}`,
        kind: 'drop-zone',
        label: '+ New task',
        phase: { id: shot.id, name: shot.name },
        phaseHint: shot.id,
        depth: 2,
        phaseStart: parseDate(shot.start_date), phaseEnd: parseDate(shot.end_date),
      })
    }
    // VW1m: then each combination of this scene's shots, A to Z.
    for (const combo of [...(shotCombosOf[scene.id]?.values() || [])].sort(byLabel)) {
      pushCombinationRows(rows, combo, { prefix: 'sh', depth: 1, items: { scene: [scene.id], shot: combo.ids }, collapsedSet, sortTasks, schedule, tooltipOf })
    }
    // Scene-level drop zone (after shots)
    rows.push({
      key: `dz-${scene.id}`,
      kind: 'drop-zone',
      label: '+ New task',
      phase: { id: scene.id, name: scene.name },
      phaseHint: scene.id,
      depth: 1,
      phaseStart: sStart, phaseEnd: sEnd,
    })
  }

  // VW1m (2026-10-16): each combination of two or more scenes, after the
  // single scenes, A to Z; inside it, its tasks' combinations of shots.
  for (const combo of [...sceneCombos.values()].sort(byLabel)) {
    pushCombinationRows(rows, combo, {
      prefix: 'sc', items: { scene: combo.ids, shot: [] }, collapsedSet, sortTasks, schedule, tooltipOf,
      inner: () => {
        for (const shotCombo of [...combo.shots.values()].sort(byLabel)) {
          pushCombinationRows(rows, shotCombo, { prefix: 'sh', depth: 1, items: { scene: combo.ids, shot: shotCombo.ids }, collapsedSet, sortTasks, schedule, tooltipOf })
        }
      },
    })
  }

  // Tasks with no scene
  if (noSceneTasks.length > 0) {
    const noSceneCollapsed = collapsedSet?.has('__noscene__')
    rows.push({
      key: 'grp-noscene', kind: 'phase', isSubgroup: true, groupOnly: true, label: NO_SCENE_GROUP,
      phase: { id: '__noscene__', name: NO_SCENE_GROUP },
      phaseHint: '__noscene__',
      depth: 0, collapsed: noSceneCollapsed, hasChildren: true,
      items: { scene: [], shot: [] },
    })
    if (!noSceneCollapsed) {
      for (const t of sortTasks(noSceneTasks)) {
        const sched = schedule.tasks[t.id]
        rows.push({ key: `tk-${t.id}`, kind: 'task', label: t.title || 'Untitled task', task: t,
          tooltip: outsideOf.get(t.id),
          phaseHint: '__noscene__', depth: 1, start: sched?.start, end: sched?.end })
      }
      rows.push({
        key: 'dz-__noscene__',
        kind: 'drop-zone',
        label: '+ New task',
        phase: { id: '__noscene__', name: NO_SCENE_GROUP },
        phaseHint: '__noscene__',
        depth: 1,
      })
    }
  }
  return rows
}

// ── buildRowsByLevel ────────────────────────────────────────
function buildRowsByLevel({ tasks, levels, schedule, sortOrder = 'asc', collapsedSet, itemLookup = null, savedIdsOf = null, saved = [] }) {
  const sign = sortOrder === 'desc' ? -1 : 1
  const rows = []
  const levelById = Object.fromEntries(levels.map(l => [l.id, l]))

  // VW1m (2026-10-16): by the task's combination of levels, as by asset.
  const { one: tasksByLevel, many: levelCombos, none: noLevel } =
    bucketByCombination(tasks, 'level', levelById, itemLookup, l => l.name || 'Untitled level', saved)
  // Post-overhaul S5d: a level the project no longer has, said (R1-3: a
  // viewed version's too, on whichever row its task sits).
  const goneTip = goneLinkTip('level', 'Level', levelById, itemLookup, savedIdsOf)

  function sortTasks(list) {
    return list.slice().sort((a, b) => {
      const as = schedule.tasks[a.id]?.start
      const bs = schedule.tasks[b.id]?.start
      if (as && bs && as.getTime() !== bs.getTime()) return sign * (as - bs)
      if (as && !bs) return -1
      if (!as && bs) return 1
      return sign * String(a.title || '').localeCompare(String(b.title || ''))
    })
  }

  const sortedLevels = levels.slice().sort((a, b) => {
    const as = parseDate(a.start_date)
    const bs = parseDate(b.start_date)
    if (as && bs && as.getTime() !== bs.getTime()) return sign * (as - bs)
    if (as && !bs) return -1
    if (!as && bs) return 1
    return sign * String(a.name || '').localeCompare(String(b.name || ''))
  })

  for (const level of sortedLevels) {
    const levelTasks = tasksByLevel[level.id] || []
    const collapsed = collapsedSet?.has(level.id)
    const start = parseDate(level.start_date)
    const end = parseDate(level.end_date)
    rows.push({
      key: `grp-lv-${level.id}`,
      kind: 'phase',
      isSubgroup: true,
      // VW1m (2026-10-16): a level's row only groups (no Edit phase, no
      // phase move); a drop on it or a new task from it takes this level.
      groupOnly: true,
      label: level.name || 'Untitled level',
      phase: { id: level.id, name: level.name, start_date: level.start_date, end_date: level.end_date },
      phaseHint: level.id,
      depth: 0,
      collapsed,
      hasChildren: true,
      start, end,
      items: { level: [level.id] },
    })
    if (collapsed) continue
    for (const t of sortTasks(levelTasks)) {
      const sched = schedule.tasks[t.id]
      rows.push({
        key: `tk-${t.id}`, kind: 'task',
        label: t.title || 'Untitled task', task: t,
        tooltip: goneTip(t),
        phaseHint: level.id, depth: 1,
        start: sched?.start, end: sched?.end,
      })
    }
    rows.push({
      key: `dz-${level.id}`,
      kind: 'drop-zone',
      label: '+ New task',
      phase: { id: level.id, name: level.name },
      phaseHint: level.id,
      depth: 1,
      phaseStart: start, phaseEnd: end,
    })
  }

  for (const combo of levelCombos) {
    pushCombinationRows(rows, combo, { prefix: 'lv', items: { level: combo.ids }, collapsedSet, sortTasks, schedule, tooltipOf: goneTip })
  }

  if (noLevel.length > 0) {
    const noLevelCollapsed = collapsedSet?.has('__nolevel__')
    rows.push({
      key: 'grp-nolevel', kind: 'phase', isSubgroup: true, groupOnly: true, label: NO_KIND_LABEL.level,
      phase: { id: '__nolevel__', name: NO_KIND_LABEL.level },
      phaseHint: '__nolevel__',
      depth: 0, collapsed: noLevelCollapsed, hasChildren: true,
      items: { level: [] },
    })
    if (!noLevelCollapsed) {
      for (const t of sortTasks(noLevel)) {
        const sched = schedule.tasks[t.id]
        rows.push({
          key: `tk-${t.id}`, kind: 'task',
          label: t.title || 'Untitled task', task: t,
          tooltip: goneTip(t),
          phaseHint: '__nolevel__', depth: 1,
          start: sched?.start, end: sched?.end,
        })
      }
      rows.push({
        key: 'dz-__nolevel__',
        kind: 'drop-zone',
        label: '+ New task',
        phase: { id: '__nolevel__', name: NO_KIND_LABEL.level },
        phaseHint: '__nolevel__',
        depth: 1,
      })
    }
  }
  return rows
}

// ── buildRowsByExperience ───────────────────────────────────
function buildRowsByExperience({ tasks, experiences, schedule, sortOrder = 'asc', collapsedSet, itemLookup = null, savedIdsOf = null, saved = [] }) {
  const sign = sortOrder === 'desc' ? -1 : 1
  const rows = []
  const expById = Object.fromEntries(experiences.map(e => [e.id, e]))

  // VW1m (2026-10-16): by the task's combination of experiences, as by asset.
  const { one: tasksByExp, many: expCombos, none: noExp } =
    bucketByCombination(tasks, 'experience', expById, itemLookup, e => e.name || 'Untitled experience', saved)
  // Post-overhaul S5d: an experience the project no longer has, said (R1-3:
  // a viewed version's too, on whichever row its task sits).
  const goneTip = goneLinkTip('experience', 'Experience', expById, itemLookup, savedIdsOf)

  function sortTasks(list) {
    return list.slice().sort((a, b) => {
      const as = schedule.tasks[a.id]?.start
      const bs = schedule.tasks[b.id]?.start
      if (as && bs && as.getTime() !== bs.getTime()) return sign * (as - bs)
      if (as && !bs) return -1
      if (!as && bs) return 1
      return sign * String(a.title || '').localeCompare(String(b.title || ''))
    })
  }

  const sorted = experiences.slice().sort((a, b) => {
    const as = parseDate(a.start_date)
    const bs = parseDate(b.start_date)
    if (as && bs && as.getTime() !== bs.getTime()) return sign * (as - bs)
    if (as && !bs) return -1
    if (!as && bs) return 1
    return sign * String(a.name || '').localeCompare(String(b.name || ''))
  })

  for (const exp of sorted) {
    const expTasks = tasksByExp[exp.id] || []
    const collapsed = collapsedSet?.has(exp.id)
    const start = parseDate(exp.start_date)
    const end = parseDate(exp.end_date)
    rows.push({
      key: `grp-xp-${exp.id}`,
      kind: 'phase',
      isSubgroup: true,
      // VW1m (2026-10-16): an experience's row only groups (no Edit phase,
      // no phase move); a drop on it or a new task from it takes it.
      groupOnly: true,
      label: exp.name || 'Untitled experience',
      phase: { id: exp.id, name: exp.name, start_date: exp.start_date, end_date: exp.end_date },
      phaseHint: exp.id,
      depth: 0,
      collapsed,
      hasChildren: true,
      start, end,
      items: { experience: [exp.id] },
    })
    if (collapsed) continue
    for (const t of sortTasks(expTasks)) {
      const sched = schedule.tasks[t.id]
      rows.push({
        key: `tk-${t.id}`, kind: 'task',
        label: t.title || 'Untitled task', task: t,
        tooltip: goneTip(t),
        phaseHint: exp.id, depth: 1,
        start: sched?.start, end: sched?.end,
      })
    }
    rows.push({
      key: `dz-${exp.id}`,
      kind: 'drop-zone',
      label: '+ New task',
      phase: { id: exp.id, name: exp.name },
      phaseHint: exp.id,
      depth: 1,
      phaseStart: start, phaseEnd: end,
    })
  }

  for (const combo of expCombos) {
    pushCombinationRows(rows, combo, { prefix: 'xp', items: { experience: combo.ids }, collapsedSet, sortTasks, schedule, tooltipOf: goneTip })
  }

  if (noExp.length > 0) {
    const noExpCollapsed = collapsedSet?.has('__noexp__')
    rows.push({
      key: 'grp-noexp', kind: 'phase', isSubgroup: true, groupOnly: true, label: NO_KIND_LABEL.experience,
      phase: { id: '__noexp__', name: NO_KIND_LABEL.experience },
      phaseHint: '__noexp__',
      depth: 0, collapsed: noExpCollapsed, hasChildren: true,
      items: { experience: [] },
    })
    if (!noExpCollapsed) {
      for (const t of sortTasks(noExp)) {
        const sched = schedule.tasks[t.id]
        rows.push({
          key: `tk-${t.id}`, kind: 'task',
          label: t.title || 'Untitled task', task: t,
          tooltip: goneTip(t),
          phaseHint: '__noexp__', depth: 1,
          start: sched?.start, end: sched?.end,
        })
      }
      rows.push({
        key: 'dz-__noexp__',
        kind: 'drop-zone',
        label: '+ New task',
        phase: { id: '__noexp__', name: NO_KIND_LABEL.experience },
        phaseHint: '__noexp__',
        depth: 1,
      })
    }
  }
  return rows
}

// buildOverviewRows: a flatter, less-indented list for the
// minimap. The minimap shows PHASES ONLY — tasks are a detail-
// pane concern, and cluttering the minimap with individual task
// pills makes the project shape hard to read at a glance. Each
// phase row carries a pre-computed taskCount so the hover popup
// can show "N tasks" without reshipping the task list.
function buildOverviewRows({ phases, assets, tasks, schedule, sortOrder = 'asc', itemLookup = null }) {
  const out = []
  const childrenByParent = groupPhasesByParent(phases)
  const assetById = Object.fromEntries(assets.map(a => [a.id, a]))
  const phaseById = Object.fromEntries(phases.map(p => [p.id, p]))
  const sign = sortOrder === 'desc' ? -1 : 1

  // Count tasks that belong to each phase — directly via phase_id
  // or indirectly through the phase their assets share (phaseOfTask,
  // VW1m: the rows' one rule).
  // Only tasks the scheduler has actually placed count, so the
  // number matches what the user sees in the detail pane.
  const taskCountByPhase = {}
  for (const t of tasks) {
    if (!schedule.tasks[t.id]) continue
    const pid = phaseOfTask(t, { phaseById, assetById, lookup: itemLookup })
    if (!pid) continue
    taskCountByPhase[pid] = (taskCountByPhase[pid] || 0) + 1
  }

  function sortPhases(list) {
    return list.slice().sort((a, b) => {
      const as = schedule.phases[a.id]?.start
      const bs = schedule.phases[b.id]?.start
      if (as && bs && as.getTime() !== bs.getTime()) return sign * (as - bs)
      if (as && !bs) return -1
      if (!as && bs) return 1
      return sign * String(a.name || '').localeCompare(String(b.name || ''))
    })
  }

  function walk(phase) {
    const ps = schedule.phases[phase.id]
    out.push({
      key:    `ovr-ph-${phase.id}`,
      kind:   'phase',
      label:  phase.name,
      phase,
      phaseId: phase.id,
      taskCount: taskCountByPhase[phase.id] || 0,
      start:  ps?.start,
      end:    ps?.end,
    })
    for (const child of sortPhases(childrenByParent[phase.id] || [])) walk(child)
  }
  for (const p of sortPhases(childrenByParent['__root__'] || [])) walk(p)

  return out
}

function totalSpan(schedule) {
  const dates = []
  for (const v of Object.values(schedule.tasks  || {})) { if (v?.start) dates.push(v.start); if (v?.end) dates.push(v.end) }
  for (const v of Object.values(schedule.phases || {})) { if (v?.start) dates.push(v.start); if (v?.end) dates.push(v.end) }
  if (dates.length === 0) {
    return { start: addDays(TODAY, -7), end: addDays(TODAY, 60), days: 67 }
  }
  let min = dates[0]
  let max = dates[0]
  for (const d of dates) {
    if (d < min) min = d
    if (d > max) max = d
  }
  return { start: min, end: max, days: daysBetween(min, max) }
}

// Overview spans the project ± buffer so the user has plenty of
// room to drag forward into the future.
function computeOverviewSpan(schedule) {
  const inner = totalSpan(schedule)
  const start = addDays(inner.start, -180)        // ~6 months back
  const end   = addDays(inner.end,    540)        // ~18 months forward
  return { start, end, days: daysBetween(start, end) }
}

// ============================================================
// Date utils
// ============================================================

function startOfDay(d) {
  const x = new Date(d)
  x.setHours(0, 0, 0, 0)
  return x
}
function addDays(d, n) {
  const x = new Date(d)
  x.setDate(x.getDate() + n)
  return startOfDay(x)
}
function daysBetween(a, b) {
  if (!a || !b) return 0
  const ms = b.getTime() - a.getTime()
  return Math.round(ms / (24 * 60 * 60 * 1000))
}
// A stored date as the local midnight of the day it names. Post-overhaul S1
// (rulings B3–B5): through dates.js. `new Date('2026-12-01')` is UTC
// midnight, so west of Greenwich every bar, key date and group row drew a
// day EARLY — a bar dropped on Dec 3 stored Dec 3 and was redrawn on Dec 2.
function parseDate(value) {
  const d = parseIsoDate(value)
  return d ? startOfDay(d) : null
}
// Detail axis ticks: timelineMinimap.js's buildAxisTicks() since post-overhaul
// S1 (ruling B2, option B — a label prints only where it fits before the next
// tick, and a month's start always wins); moved there so it is tested without
// a DOM.

// Overview ticks: timelineMinimap.js's minimapTicks() since B3 (a line at
// every month boundary, as before, and a label on a stride that leaves every
// label its own room). Like the function it replaces, it does not force a
// tick at i === 0, which made stub labels when a span started mid-month.

// Aggregates for the SummaryBand.
function buildSummary({ phases, assets, tasks, schedule, criticalSet, holidays }) {
  const blocked = tasks.filter(t => t.status === 'blocked').length
  const span = totalSpan(schedule)
  let criticalDays = 0
  for (const t of tasks) {
    if (criticalSet.has(t.id)) criticalDays += Number(t.bid_days || 0)
  }
  const workingDays = countWorkingDays(span.start, span.end, holidays)
  return {
    phases: phases.length,
    assets: assets.length,
    tasks:  tasks.length,
    critical: criticalSet.size,
    blocked,
    spanDays: span.days,
    workingDays,
    criticalDays,
  }
}
