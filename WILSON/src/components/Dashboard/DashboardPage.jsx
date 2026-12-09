// ============================================================
// WILSON Dashboard (Session 8; UI overhaul C2)
// ============================================================
//
// The user's personal cross-tool surface (v1 = RABBIT data only), reached
// from Home below the tools. Three tabs:
//   MY TASKS — table / board / gallery of my assignments across projects
//   NOTES    — private rich-text notes (TipTap + Yjs)
//   PROFILE  — the shared ProfileSection (built in Session 4 for this reuse)
//
// Header carries the workspace presence strip ("who's online"), fed by the
// Session 8 workspace channel and rendered with real avatars where members
// have uploaded one. Its Live badge went in post-overhaul FX11 (Audrey,
// 2026-10-16, on the badge: "remove there too"); the faces stay.
//
// ── The overhaul ────────────────────────────────────────────────────────────
//
// Q1 moved this page onto the dark `paper` (the registry row flips in this
// commit, which is the rule: a page's `surface` changes with its own inks and
// never before). The hand-rolled tab bar — the third of three light-page tab
// bars, at its own size, its own tracking and its own padding, underlined in
// a `#f97316` that disagreed with the `#ea580c` bar 8px above it — is the
// kit's `Tabs`, and the strip that holds it is the kit's `Toolbar`, so the
// tabs and the presence chips finally share one baseline instead of being
// hand-nudged 4px apart (review D14, alignment 2).
//
// The page no longer sets its own padding or its own 32px gutter: it takes
// the 1240px data measure and the one 24px gutter, so the title in the orange
// bar and the first content column share a left edge (alignment 1, §3.3).
//
// 🚨 All three tabs stay MOUNTED once drawn (app-wide pattern): the notes
// editor must not lose its Y.Doc and the task views keep their scroll state.
// F11 (the review's shared-client C3): the Notes tab is drawn the first time
// it is shown (or at launch when a note is waiting for it, MO3), its editor
// loaded then, and it stays mounted from that moment; the tasks and profile
// tabs mount at once as before. `authSelectors.test.js` reads this file as
// source and pins the profile tab's `display` ternary and the bare
// `<ProfileSection />` call, because the profile tab being in the DOM on every
// authed page is what makes two `getByLabel` values collide in Playwright.
// Do not change either string without reading that test.

import { useEffect, useMemo, useState } from 'react'
import { useRabbit } from '../../tools/rabbit_v0.1.0/state/RabbitProvider'
import { useRabbitLive } from '../../tools/rabbit_v0.1.0/state/rabbitLive'
import { useWorkspaceMembers, isOwnAvatarUrl } from '../TeamMembers/useWorkspaceMembers'
import ProfileSection from '../settings/ProfileSection'
import DashboardTasksView from './DashboardTasksView'
import { LazyPart } from '../LazyPageBoundary'
import { OPEN_DASHBOARD_NOTE, peekPendingNote } from '../../tools/rabbit_v0.1.0/state/linkedThings'
import { usePipelineTab, PipelinePart } from '../../pipeline/PipelineTab'
import { Tabs, Toolbar } from '../../ui'
import './dashboard.css'

// F11 (C3): the Notes editor, loaded the first time its tab is shown.
const loadNotes = () => import('./NotesView')

const TABS = [
  { id: 'tasks', label: 'My tasks' },
  { id: 'notes', label: 'Notes' },
  { id: 'profile', label: 'Profile' },
]

const DASH_PANEL_ID = 'dashboard-panel'

export default function DashboardPage({ pageActive = true } = {}) {
  // MO3: a note asked for from elsewhere opens the Notes tab (NotesView finds the note).
  const [tab, setTab] = useState(() => (peekPendingNote() ? 'notes' : 'tasks'))
  useEffect(() => {
    const toNotes = () => setTab('notes')
    window.addEventListener(OPEN_DASHBOARD_NOTE, toNotes)
    return () => window.removeEventListener(OPEN_DASHBOARD_NOTE, toNotes)
  }, [])
  // F11: the Notes tab mounts the first time it is shown and stays mounted. Set while drawing (React's own pattern
  // for state that follows a prop), so the first draw with the tab shown already holds it, never an empty frame.
  const [notesOpened, setNotesOpened] = useState(tab === 'notes')
  if (tab === 'notes' && !notesOpened) setNotesOpened(true)
  // The Pipeline tab (src/pipeline/PipelineTab.jsx): in the bar only once the database said yes.
  const pipeline = usePipelineTab({ tab, setTab, tabs: TABS, pageActive })

  // F4 (2026-11-13): the page no longer reads R.A.B.B.I.T.'s provider. It read
  // the whole value for the strip's two props, so it was drawn again at every
  // change of that value (a write to the open project among them). The strip
  // reads its own two now (below).
  return (
    <div className="dash-page">
      <Toolbar
        right={<WorkspacePresenceStrip />}
      >
        <Tabs
          label="Dashboard views"
          panelId={DASH_PANEL_ID}
          items={pipeline.items}
          value={tab}
          onChange={setTab}
        />
      </Toolbar>

      {/* The region the tabs switch. One tabpanel, three mounted children, of
          which one is shown — the hidden siblings are how this page keeps its
          state, not three panels the tablist has to point at. */}
      <div className="dash-panel" id={DASH_PANEL_ID} role="tabpanel" aria-label={`${pipeline.items.find(t => t.id === tab)?.label} view`}>
        <div className="dash-tabpane" style={{ display: tab === 'tasks' ? 'flex' : 'none' }}>
          <DashboardTasksView />
        </div>
        <div className="dash-tabpane" style={{ display: tab === 'notes' ? 'flex' : 'none' }}>
          {notesOpened && (
            <LazyPart load={loadNotes} title="Notes" waiting="Opening Notes…">
              {({ default: NotesView }) => <NotesView />}
            </LazyPart>
          )}
        </div>
        <div className="dash-tabpane" style={{ display: pipeline.shown ? 'flex' : 'none' }}>
          {pipeline.opened && <PipelinePart shown={pipeline.shown} />}
        </div>
        <div className="dash-tabpane dash-tabpane-scroll" style={{ display: tab === 'profile' ? 'block' : 'none' }}>
          {/* 🚨 THE LIGHT BRIDGE, AND IT IS TEMPORARY.
              `ProfileSection` belongs to Settings (lane D1) and hard-codes
              `surface="light"` on every kit control it renders, because until
              this commit both of its hosts were the light ground. On `paper`
              those controls resolve `--color-ink-light` — which is #1c1917,
              the paper itself — so the whole tab would render black on black.
              The review is explicit that this component "must be scheduled
              with its owning pass and explicitly left alone here" (D35), and
              D1 filed the fix as kit request 6: ProfileSection needs a
              `surface` prop.
              Until that lands, this region re-points the four light-surface
              tokens at their dark equivalents, so the shared component reads
              correctly on this ground without being edited. It is a token
              remap in one scoped place, not a second copy of the component.
              DELETE this wrapper and pass `surface="dark"` the moment the
              prop exists. Re-filed in the C2 hand-off. */}
          <div className="dash-profile-bridge">
            <ProfileSection />
          </div>
        </div>
      </div>
    </div>
  )
}

// ── workspace presence ("who's online") ─────────────────────
// Presence meta carries only { user_id, label } (auth user_metadata may be
// stale) — join against the workspace directory for display names + real
// avatars.
function WorkspacePresenceStrip() {
  const wm = useWorkspaceMembers()
  const rabbit = useRabbit()
  // F4: the channel's status and who is on it, each from its own context
  // (rabbitLive.js), read HERE and not handed down by the page: a heartbeat
  // draws this strip and nothing else on the page.
  const status = useRabbitLive('workspaceRealtimeStatus', rabbit)
  const users = useRabbitLive('workspacePresentUsers', rabbit)

  // Roster/avatar liveness (review finding M3): workspace_members events on
  // the workspace channel reload the ONE roster since F5 (useWorkspaceMembers'
  // noteRosterEvent), so avatar and name changes reach the chips without a
  // page revisit and without a read of this page's own.

  const resolved = useMemo(() => {
    const byId = {}
    for (const m of wm.members || []) byId[m.user_id] = m
    return (users || []).slice(0, 5).map(u => {
      const m = byId[u.user_id]
      return {
        user_id: u.user_id,
        label: m?.display_name || m?.username || u.label || 'Member',
        avatar_url: m?.avatar_url || null,
      }
    })
  }, [users, wm.members])

  // The faces only while the workspace channel is live (FX11 review round 1,
  // R1-11): with no badge beside them, a list left over from a channel error
  // would say people are online when nothing is listening.
  if (status !== 'live' || resolved.length === 0) return null

  const overflow = Math.max(0, (users?.length || 0) - resolved.length)

  return (
    <span className="dash-presence">
      {/* FX11: no Live badge before the faces (Audrey: "remove there too");
          whether live updates are on is the R.A.B.B.I.T. connection dot's
          word now. The names in words for a screen reader, as the faces
          carry them only in their hover titles. */}
      {resolved.length > 0 && (
        <span className="dash-avatars" role="group" aria-label={`Online now: ${resolved.map(u => u.label).join(', ')}${overflow > 0 ? ` and ${overflow} more` : ''}`}>
          {resolved.map(u => (
            isOwnAvatarUrl(u.avatar_url) ? (
              <img
                key={u.user_id}
                src={u.avatar_url}
                alt=""
                title={u.label}
                className="dash-avatar"
              />
            ) : (
              <span key={u.user_id} title={u.label} className="dash-avatar dash-avatar-initial">
                {(u.label || '?').trim().charAt(0).toUpperCase()}
              </span>
            )
          ))}
          {overflow > 0 && (
            <span className="dash-avatar dash-avatar-overflow">+{overflow}</span>
          )}
        </span>
      )}
    </span>
  )
}
