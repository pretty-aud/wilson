// ============================================================
// Projects — page-level container
// ============================================================
//
// Single unified project list, served by the RabbitProvider's
// active adapter (Local Server / Supabase / Drive). Both DOG
// and RABBIT read and write the same project records — fields
// are merged on the project row:
//
//   * Canonical:    id, workspace_id, title, description,
//                   status, status_tag, budget_*, dates, ...
//   * DOG-side:     documents[], visualAssets[]  (file payloads)
//   * RABBIT-side:  phases / assets / tasks / etc. live on the
//                   bundle, not on the project row itself.
//
// As of WILSON v0.6.x the legacy IndexedDB store has been
// replaced by this single source. Setting `activeProjectId` from
// here also lights up RABBIT's view body, so a project picked on
// this page is the same project RABBIT will open on navigation.
//
// v0.6.3+: documents + visualAssets are merged into a unified
// file list in the detail panel. Media files are auto-detected
// by MIME type. Files can be marked as core and classified.

import { useState, useCallback, useEffect } from 'react'
import { useRabbit } from '../../tools/rabbit_v0.1.0/state/RabbitProvider'
import { adapterSupportsWrites } from '../../tools/rabbit_v0.1.0/adapters'
import { usePermissions } from '../../permissions/usePermissions'
import { canOnProject } from '../../permissions/projectRoleMatrix'
import { useMoneyAccess } from '../../pipeline/deal/useMoneyAccess'
import { useProjectStages } from '../../pipeline/deal/useProjectStages'
import { detectDocumentKind } from '../../tools/rabbit_v0.1.0/components/ProjectFilesTable'
import { documentKindFor, NEW_ATTACHMENT_IS_CORE } from '../../tools/rabbit_v0.1.0/deckAttachments'
import { isLegalFile, LEGAL_NOT_CORE_REASON } from '../../tools/rabbit_v0.1.0/fileTags'
import ProjectListPanel from './ProjectListPanel'
import ProjectsWithoutTeamPanel from './ProjectsWithoutTeamPanel'
import ProjectDetailPanel from './ProjectDetailPanel'
import { Banner, Button, Field, Input } from '../../ui'
import { hasLocalServer } from '../../lib/localData'
// The assistant's track, build 5: a project's notes panel (its tabs load on first use, inside it).
import { notesHere } from '../../pipeline/notes/notesHere'
import { NotesPanel } from '../../pipeline/notes/NotesPanel'
import '../Resources/resources.css'

function isMediaMime(t) {
  return (t || '').startsWith('image/') || (t || '').startsWith('video/')
}

// 0151 (build 6): what the list says when a status change does not land. The
// database lets only a person who may write the project change its row
// (can_write_project: an admin, a company manager, or a manager or member
// seat; a project with no team, the admins and company managers alone), and
// it refuses an UPDATE three ways: a policy named, a permission denied, or the
// row hidden from the UPDATE so `.single()` has no row to answer with. Any of
// those is said as the rule; anything else (a dropped connection) in its own
// words, without the adapter's "[supabase]" tag.
const REFUSED_RE = /row-level security|permission denied|42501|single JSON object|\(or no\) rows/i
function statusNotChangedWords(title, err) {
  const name = title ? `“${title}”` : 'this project'
  const said = String(err?.message || '').replace(/^\[[^\]]*\]\s*/, '').trim()
  if (REFUSED_RE.test(said)) {
    return `The status of ${name} was not changed. Only an admin, a company manager, or one of the project's managers or members can change it; while it has no team, only an admin or a company manager can.`
  }
  return `The status of ${name} was not changed${said ? `: ${said}` : '.'}`
}

export default function ProjectsPage({ onNavigate }) {
  const ctx = useRabbit()
  const projectsIndex = ctx?.projectsIndex || {}
  const createProject = ctx?.createProject
  const updateProject = ctx?.updateProject
  const deleteProject = ctx?.deleteProject
  const setActiveProject = ctx?.setActiveProject

  // Create/delete affordances (Session 6) — DB-side RLS is the real gate;
  // cloud mode hides them below the matrix roles, local mode stays open.
  const perms = usePermissions()
  const { can, offline } = perms
  const cloud = ctx?.adapterMode === 'supabase'
  // Build 3: each project's stage and client, read-only in the list (not money).
  // Keyed on the provider's own index (stable until the list changes).
  const stages = useProjectStages(cloud, ctx?.projectsIndex)
  // S2 (RECONNECT_DESIGN.md §11.8): a sign-in held at an offline launch, on the cloud.
  const heldOffline = !!offline && cloud
  // 🚨 §6 #31 trap (f): gate on the adapter MODE, never on
  // `typeof adapter.uploadFile`. Every adapter HAS an uploadFile — the Google
  // Drive one is `readOnly('uploadFile')`, a function that throws — so a
  // typeof check reads as "this backend can store files" for the one backend
  // that cannot. adapterSupportsWrites is the existing answer to exactly this
  // question ('supabase' or 'local_server') and is what RabbitProvider itself
  // uses before writing folders.
  const canStoreFiles = adapterSupportsWrites(ctx?.adapterMode)
  const canCreate = !cloud || can('project.create')
  const canDelete = !cloud || can('project.delete')

  const projects = Object.values(projectsIndex).sort((a, b) => {
    const ad = a.updated_at ? new Date(a.updated_at).getTime() : 0
    const bd = b.updated_at ? new Date(b.updated_at).getTime() : 0
    return bd - ad
  })

  const [view, setView] = useState('list') // 'list' | 'create' | 'detail'
  const [activeId, setActiveId] = useState(null)
  const [newTitle, setNewTitle] = useState('')
  // Demo 2026-09-11: a PRIVATE project (migration 0072) — its rows in
  // Supabase, its media on this computer, visible to nobody else. The
  // checkbox shows only where it can work: a cloud session whose database
  // has the column (the adapter probes it) on the desktop (the media needs
  // a home on this computer).
  const [newPrivate, setNewPrivate] = useState(false)
  const [privateOk, setPrivateOk] = useState(false)
  const getAdapter = ctx?.getAdapter
  useEffect(() => {
    let cancelled = false
    const adapter = getAdapter?.()
    if (!cloud || !hasLocalServer() || typeof adapter?.supportsPrivateProjects !== 'function') {
      setPrivateOk(false)
      return
    }
    adapter.supportsPrivateProjects()
      .then(ok => { if (!cancelled) setPrivateOk(!!ok) })
      .catch(() => { if (!cancelled) setPrivateOk(false) })
    return () => { cancelled = true }
  }, [cloud, getAdapter])
  const [deleteConfirm, setDeleteConfirm] = useState(null)
  // The id of the project whose notes panel is open, or null.
  const [notesFor, setNotesFor] = useState(null)
  const [saveError, setSaveError] = useState('')
  const [busy, setBusy] = useState(false)

  const activeProject = projects.find(p => p.id === activeId) || null
  // MO1 (R11, SEC-6): only someone who manages this project's team may choose
  // its producer (0107's guard refuses the rest). The seat is RABBIT's open
  // project's, which opening a project here sets (handleOpen); until the two
  // agree, there is no seat to read, and the matrix answers from the app role.
  const sameOpen = !!activeProject && ctx?.activeProjectId === activeProject.id
  // …and the roster must be this project's: right after opening, it is still
  // the previous project's until refreshProjectMembers lands (review round 1,
  // finding 8), which reads as "not known yet", never as that project's seat.
  const rosterIsThis = sameOpen
    && (ctx?.projectMembers || []).every(m => !m?.project_id || m.project_id === activeProject.id)
  const canManageTeam = !cloud || canOnProject({
    appRole: perms.role,
    projectRole: rosterIsThis ? ctx?.myProjectRole : null,
    isStaffed: rosterIsThis ? ctx?.projectIsStaffed : false,
    ready: perms.ready && (rosterIsThis || !sameOpen),
  }, 'project.roster.manage')
  // The deal's money on the cloud (src/pipeline/deal/useMoneyAccess.js): the
  // existing rule, asked of the database (a roster still loading reads as no
  // seat, so the seat is not taken from it). Fails closed: nothing is drawn
  // until it says yes.
  const money = useMoneyAccess({ projectId: cloud ? activeProject?.id ?? null : null })

  // ── Create / open / delete ────────────────────────────────
  const handleCreateProject = async () => {
    if (!newTitle.trim() || !createProject) return
    setBusy(true)
    setSaveError('')
    try {
      const created = await createProject({
        title:        newTitle.trim(),
        description:  '',
        status:       'active',
        documents:    [],
        visualAssets: [],
        ...(privateOk && newPrivate ? { is_private: true } : {}),
      })
      setNewTitle('')
      setNewPrivate(false)
      if (created?.id) {
        setActiveId(created.id)
        setActiveProject?.(created.id)
        setView('detail')
      }
    } catch (err) {
      setSaveError(err.message || 'Failed to create project.')
    } finally {
      setBusy(false)
    }
  }

  const handleOpen = (id) => {
    setActiveId(id)
    setActiveProject?.(id)
    setView('detail')
    // Session 27: the cloud file rows are fetched per project rather than
    // read from the provider bundle, because this page's selection and
    // RabbitProvider's activeProjectId are separate state.
    setFileRows([])
    setFolders([])
    loadFileRows(id)
    loadFolders(id)
  }

  const handleDeleteProject = async (id) => {
    if (!deleteProject) return
    try {
      await deleteProject(id)
      setDeleteConfirm(null)
      if (notesFor === id) setNotesFor(null)
      if (activeId === id) {
        setActiveId(null)
        setView('list')
      }
    } catch (err) {
      setSaveError(err.message || 'Failed to delete project.')
    }
  }

  const updateActive = useCallback(async (patch) => {
    if (!activeId || !updateProject) return
    try {
      await updateProject(activeId, patch)
      setSaveError('')
    } catch (err) {
      setSaveError(err.message || 'Failed to save changes.')
    }
  }, [activeId, updateProject])

  // 0151: the list's status select. The list holds no project's seat, so it
  // cannot grey the select ahead of time; a refusal is caught here and said in
  // the page's banner (statusNotChangedWords), never left unhandled, and the
  // select keeps the stored status (the provider changes nothing it was refused).
  const updateStatus = async (id, status) => {
    if (!updateProject) return
    try {
      await updateProject(id, { status })
      setSaveError('')
    } catch (err) {
      setSaveError(statusNotChangedWords(projectsIndex[id]?.title, err))
    }
  }

  // ── The project's file rows (Session 27; both backends since C3) ──
  //
  // `public.files` + the rabbit-files bucket in cloud mode, `bundle.files` +
  // the project's files directory on Local Server. This page never showed
  // either: it only ever knew about the DOG-side documents/visualAssets
  // arrays on the project row.
  //
  // ⚠️ NAMED `fileRows`, NOT `cloudFiles`. S27 called it cloudFiles because it
  // only ever held cloud rows; C3's reroute makes Local Server fill the same
  // state, and a name that says "cloud" would have been read as "this branch
  // is cloud-only" by the next person the way it was by this one.
  //
  // 🚨 Read with the adapter DIRECTLY and an explicit project id, never
  // through ctx.uploadFile / ctx.files. Those are scoped to RabbitProvider's
  // activeProjectId, and this page has its OWN selection — opening a project
  // here sets the active one, but the two are separate pieces of state and
  // nothing guarantees they agree at the moment of a write. Uploading through
  // the context would eventually file somebody's brief into whichever project
  // RABBIT happened to have open.
  const [fileRows, setFileRows] = useState([])
  const [folders, setFolders] = useState([])
  const [filesBusy, setFilesBusy] = useState(false)

  // The folder tree (0041) for the selected project, so this page can show
  // WHERE the project's files live and that the folder describes itself.
  // Audrey, 2026-08-03: "these details of the project should also be seen in
  // the project page in the resources section of wilson."
  const loadFolders = useCallback(async (projectId) => {
    const adapter = ctx?.getAdapter?.()
    if (!adapter?.listFolders || !projectId) { setFolders([]); return }
    try {
      setFolders(await adapter.listFolders(projectId) || [])
    } catch {
      setFolders([])
    }
  }, [ctx])

  const loadFileRows = useCallback(async (projectId) => {
    const adapter = ctx?.getAdapter?.()
    if (!adapter?.listFiles || !projectId) { setFileRows([]); return }
    try {
      const rows = await adapter.listFiles(projectId)
      // Invoices are manager-only and have their own surface in the budget.
      // RLS already hides them from anyone who cannot see them — this stops a
      // manager finding them mixed in with the project's ordinary documents.
      // Local Server mirrors is_financial on its own rows (0038's twin in
      // electron/main.cjs), so the one filter is right on both backends.
      // S4b (0088): Legal files are NOT filtered out. The database hands them
      // only to the people who may see them (a member never receives the
      // row), and this is the one page where a project file is deleted — a
      // Legal file added by mistake must be removable, and "add it again" is
      // how Legal is changed. Its Core box is locked (ProjectFilesTable), as
      // a Legal file is never core.
      setFileRows((rows || []).filter(f => !f.deleted_at && !f.is_financial))
    } catch {
      // A backend that cannot list files is not an error on this page; the
      // legacy arrays below still render.
      setFileRows([])
    }
  }, [ctx])

  // ── Unified file handlers ─────────────────────────────────

  /**
   * Upload files into the project's ONE file store, on every backend that has
   * one.
   *
   * 🚨 SESSION 27 REROUTED CLOUD; C3 REROUTES LOCAL SERVER, AND THAT IS THE
   * WHOLE POINT OF MASTER_PLAN §6 #31. S27's note here said Local Server was
   * "deliberately NOT rerouted" because switching it would be a silent
   * behaviour change to a tool this session is not otherwise touching. C3 IS
   * that session. Leaving it split is what breaks Audrey's parity rule
   * (2026-08-10, "all functionality should be the same in both versions of the
   * app"): the same drop zone wrote base64 into a project-row array on the
   * desktop and a real files row in the cloud, so a project's attachments
   * meant two different things and D.O.G. could only ever read one of them.
   *
   * Both write-capable backends now take the same path: adapter.uploadFile →
   * a row in public.files (cloud) or bundle.files (Local Server) → the body in
   * rabbit-files or the project's files directory. uploadFile has worked on
   * the web, the desktop, Supabase and Local Server since S24's
   * InvoiceAttachment rode it, so the parity is free rather than built.
   *
   * 🚨 §6 #31 trap (e) — LOCAL MODE STAYS READABLE. Nothing here touches the
   * legacy documents/visualAssets arrays, and the detail panel below still
   * merges them into the list. An old project's attachments keep rendering and
   * keep feeding D.O.G. exactly as before; only NEW files go to the store. The
   * one-time move is Settings → Storage → "Move deck attachments into
   * project files" (runAttachmentMigration), on her command and with a dry
   * run, never as a side effect of opening a page.
   */
  const handleFileUpload = useCallback(async (fileList) => {
    if (!activeProject) return
    if (!canStoreFiles) {
      // Drive: readOnly('uploadFile') would throw a less useful sentence.
      setSaveError('This backend is read-only — files cannot be uploaded to it.')
      return
    }
    const adapter = ctx?.getAdapter?.()
    if (!adapter?.uploadFile) {
      setSaveError('This backend cannot store files.')
      return
    }
    setFilesBusy(true)
    setSaveError('')
    try {
      for (const file of Array.from(fileList)) {
        await adapter.uploadFile(activeProject.id, {
          // 0075's column. NULL for media — an image is not a document and
          // must not claim a kind (suite 79 probe 4 is why the column allows
          // it) — and the detected kind or 'other' for anything else.
          //
          // 🚨 NOT `detectDocumentKind(name) || null`, which is what the legacy
          // writer on this page did. D.O.G. finds a project's attachments in
          // `files` by `document_kind IS NOT NULL OR mime is image/video`, and
          // detectDocumentKind returns null for a PDF whose name matches none
          // of its heuristics — so "Nightjar_v3.pdf" would upload, list in the
          // grid, and be invisible to generation. §6 #31 trap (c), measured on
          // `legacy.pdf` by this bundle's round-trip diff.
          documentKind: documentKindFor(file.type, file.name, detectDocumentKind),
          // 🚨 §6 #31 trap (b), THE POLARITY — and review round 1 found the
          // first version of this line had it BACKWARDS.
          //
          // The claim it carried was that `false` matched "what the legacy
          // writer on this page already wrote (is_core_definer: false)". It
          // did write that key, and NOTHING READ IT: D.O.G.'s legacy reader
          // looks at `doc.isCore`, which that writer never set, and reads a
          // missing flag as CORE. So the identical gesture — drop a brief on
          // Resources, Local Server — produced a CORE file before C3 and a
          // REFERENCE file after it: "a primary source of truth for what this
          // project IS" became "supporting reference material only", silently,
          // with nothing failing. That is exactly the consequence §6 #31's
          // disposition row names, arriving through the WRITE path while both
          // measured diffs — which cover the read path and the migration —
          // stayed at zero.
          //
          // CORE it is, which is also what runAttachmentMigration carries
          // across, so a brief dropped today means what one dropped last month
          // means. See deckAttachments.NEW_ATTACHMENT_IS_CORE for the RABBIT
          // side of this flag.
          isCoreDefiner: NEW_ATTACHMENT_IS_CORE,
        }, file)
      }
      await loadFileRows(activeProject.id)
    } catch (err) {
      setSaveError(err.message || 'Upload failed.')
    } finally {
      setFilesBusy(false)
    }
  }, [activeProject, canStoreFiles, ctx, loadFileRows])

  /** Update a file property (is_core_definer, description, document_kind, etc.) */
  const handleFileUpdate = useCallback((fileId, patch) => {
    if (!activeProject) return

    // A stored row is not in either legacy array, so it has to be recognised
    // FIRST — otherwise both findIndex calls miss, the function returns
    // silently, and marking a file as core appears to do nothing.
    //
    // ⚠️ Until 0075 this optimistic setState was the ONLY thing that happened
    // to document_kind and description on a cloud row: neither was a column,
    // so toColumns stripped both and the PATCH was a no-op the local state
    // hid until the next listFiles(). The write is real now — FILE_COLUMNS
    // carries both names and columnAllowlist.test.js pins them.
    const storedRow = fileRows.find(f => f.id === fileId)
    // S4b: a Legal file is never core — refused here too, not only by the
    // locked box and the database's CHECK.
    if (storedRow && patch?.is_core_definer && isLegalFile(storedRow)) {
      setSaveError(LEGAL_NOT_CORE_REASON)
      return
    }
    if (storedRow) {
      // 🚨 Review round 2, §6 #31 trap (f) — the SAME defect D.O.G.'s Core
      // toggle had, on the sibling surface that finding was about, left
      // unfixed by round 1. `if (!adapter?.updateFile)` is the typeof check
      // the trap names: Drive's is `readOnly('updateFile')`, a function that
      // throws, so the guard passes.
      if (!canStoreFiles) {
        setSaveError('This backend is read-only — files cannot be changed on it.')
        return
      }
      const adapter = ctx?.getAdapter?.()
      if (!adapter?.updateFile) return
      // 🚨 AND IT REVERTS. Round 1 fixed the optimistic-write-with-no-revert
      // in D.O.G. and left it here, where its own sibling `handleFileDelete`
      // already re-reads on failure: a rejected write left the Core tick, the
      // Kind or the Description showing a value the row does not have, with an
      // error message beside it, until the project was reopened.
      const before = storedRow
      setFileRows(prev => prev.map(f => (f.id === fileId ? { ...f, ...patch } : f)))
      adapter.updateFile(fileId, { ...patch, project_id: activeProject.id })
        .catch(err => {
          setSaveError(err.message || 'Failed to update file.')
          setFileRows(prev => prev.map(f => (f.id === fileId ? before : f)))
        })
      return
    }

    const docs   = Array.isArray(activeProject.documents)    ? [...activeProject.documents]    : []
    const assets = Array.isArray(activeProject.visualAssets) ? [...activeProject.visualAssets] : []

    // 🚨 R1: A LEGACY ROW HAS TWO NAMES FOR ONE FLAG, and this page was
    // writing the one nothing reads. ProjectFilesTable's Core checkbox emits
    // `is_core_definer` — right for a stored row, where it is the column — but
    // a legacy entry's CORE/REFERENCE role lives in `isCore`, which is what
    // D.O.G. reads and what runAttachmentMigration carries across. Ticking the
    // box therefore appeared to work and changed nothing about the split the
    // checkbox is captioned for. Both are written so the row is consistent
    // however it is read, and `allFiles` below derives the checkbox's state
    // from `isCore` so an unticked box no longer lies about a CORE file.
    const legacyPatch = ('is_core_definer' in patch)
      ? { ...patch, isCore: !!patch.is_core_definer }
      : patch

    const docIdx = docs.findIndex(f => f.id === fileId)
    if (docIdx >= 0) {
      docs[docIdx] = { ...docs[docIdx], ...legacyPatch }
      updateActive({ documents: docs })
      return
    }

    const assetIdx = assets.findIndex(f => f.id === fileId)
    if (assetIdx >= 0) {
      assets[assetIdx] = { ...assets[assetIdx], ...legacyPatch }
      updateActive({ visualAssets: assets })
    }
  }, [activeProject, updateActive, fileRows, ctx, canStoreFiles])

  /** Remove a file — a stored row, or an entry in either legacy array */
  const handleFileDelete = useCallback((fileId) => {
    if (!activeProject) return

    const storedRow = fileRows.find(f => f.id === fileId)
    if (storedRow) {
      if (!canStoreFiles) {
        setSaveError('This backend is read-only — files cannot be deleted from it.')
        return
      }
      // The server refuses this delete, because the row and the real file go together through Files and M.O.T.H.
      if (storedRow.storage_provider === 'network_share') {
        setSaveError('A file on the office server is deleted from Files or M.O.T.H., so the file itself goes with it.')
        return
      }
      const adapter = ctx?.getAdapter?.()
      if (!adapter?.deleteFile) return
      // 🚨 §6 #31 trap (g), AND IT IS TWO DIFFERENT THINGS. In CLOUD mode
      // deleteFile is a soft delete (0014): the row keeps deleted_at, the blob
      // stays where it is so a restore has something to restore, and the space
      // is held for the 30-day window. On LOCAL SERVER the same call is
      // PERMANENT — electron/main.cjs unlinks the body and certificates it as
      // 'purged', because there is no local trash. One button, two meanings,
      // so the panel is told which one it is (deletesAreSoft) and says so
      // above the table rather than promising "removed" in both.
      setFileRows(prev => prev.filter(f => f.id !== fileId))
      adapter.deleteFile(fileId, activeProject.id)
        .catch(err => {
          setSaveError(err.message || 'Failed to delete file.')
          loadFileRows(activeProject.id)
        })
      return
    }

    const docs   = (activeProject.documents    || []).filter(f => f.id !== fileId)
    const assets = (activeProject.visualAssets || []).filter(f => f.id !== fileId)
    updateActive({ documents: docs, visualAssets: assets })
  }, [activeProject, updateActive, fileRows, ctx, loadFileRows, canStoreFiles])

  // ── Create prompt view ────────────────────────────────────
  //
  // UI overhaul C1. Tokens and kit components only, the shape untouched:
  // Track C carries +207 lines on this file unmerged (plan Q13), so the merge
  // must conflict on lines rather than on structure. One field, one checkbox,
  // two buttons, one error — exactly as before.
  //
  // The title is gone from here too (F-R06): the orange bar already says
  // "Projects". The field was a BLACK well (`#1c1917` with `#f4a261` text) on
  // the light orange page, which is one of the two the review named as the
  // clearest sign the page class was fighting the page (F-R08); on `paper` it
  // is simply the one input. `#ea580c` with white measured 3.56:1 and is now
  // `signal-fill` (5.18:1, Q16); `#44403c`/`#a8a29e` and `text-red-400` go
  // with it (F-R14).
  if (view === 'create') {
    return (
      <div className="rs-page pj-create">
        <div className="pj-create-inner">
          <Field label="Project title">
            <Input
              value={newTitle}
              onChange={setNewTitle}
              onKeyDown={(e) => { if (e.key === 'Enter') handleCreateProject() }}
              placeholder="Enter a project title"
              autoFocus
            />
          </Field>
          {privateOk && (
            <label className="pj-private" data-private-project>
              <input
                type="checkbox"
                checked={newPrivate}
                onChange={(e) => setNewPrivate(e.target.checked)}
              />
              <span>
                <strong>Private project.</strong> Only you (and workspace admins) can see it, and its media is stored on this computer — not in the cloud — so it cannot be shared. Its database stays in Supabase. For demos.
              </span>
            </label>
          )}
          <div className="pj-create-actions">
            <Button
              variant="ghost"
              onClick={() => { setView('list'); setNewTitle(''); setNewPrivate(false) }}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={handleCreateProject}
              disabled={busy || !newTitle.trim()}
            >
              {busy ? 'Creating…' : 'Create project'}
            </Button>
          </div>
          {saveError && <Banner tone="danger">{saveError}</Banner>}
        </div>
      </div>
    )
  }

  // ── Detail view ───────────────────────────────────────────
  if (view === 'detail' && activeProject) {
    // Normalize fields the detail panel expects
    const normalized = {
      ...activeProject,
      title:           activeProject.title       || '',
      description:     activeProject.description || '',
      status:          activeProject.status      || 'active',
      startDate:       activeProject.startDate   || activeProject.start_date || '',
      endDate:         activeProject.endDate     || activeProject.end_date   || '',
      client_name:     activeProject.client_name || '',
      director_id:     activeProject.director_id || '',
      producer_id:     activeProject.producer_id || '',
      // Money: on the cloud the deal's Bid budget stands for it, and this page
      // no longer reads it.
      budget_total:    cloud ? null : activeProject.budget_total ?? null,
      budget_currency: activeProject.budget_currency || 'USD',
      folder_root:     activeProject.folder_root || '',
      documents:       Array.isArray(activeProject.documents)    ? activeProject.documents    : [],
      visualAssets:    Array.isArray(activeProject.visualAssets) ? activeProject.visualAssets : [],
    }

    // Merge documents + visualAssets + the cloud file rows into one list.
    //
    // Session 27 added the third source; C3 made it the one every backend
    // writes to. `public.files` (cloud) and `bundle.files` (Local Server) are
    // where a project's files actually live, and this page had never shown
    // either — so a file uploaded from RABBIT was invisible here and a file
    // "uploaded" here in cloud mode never existed at all.
    //
    // 🚨 §6 #31 trap (e): THE TWO LEGACY ARRAYS ARE STILL READ, on every
    // backend. They hold real content on Local Server for every project that
    // predates C3.
    //
    // ⚠️ THEY CANNOT HOLD ANYTHING IN CLOUD MODE, and this comment used to say
    // they might ("rows written before S12 stopped accepting them"). Review
    // round 2 settled it against the schema: the cloud `projects` table has no
    // such columns and never has, `mapDogProjectFields` deletes both keys, and
    // an insert carrying them 42703s. So the cloud branch of this read is
    // structurally empty — kept because it costs nothing and because the same
    // code serves both backends, not because there is anything there.
    //
    // Nothing writes them any more, so on Local Server the list shrinks toward
    // the single store as Audrey runs the migration — never underneath her.
    //
    // ProjectFilesTable keys on `name`, `size_bytes`, `type` and `is_image`
    // (B4: one size field, the `files` column's). A stored row spells `type`
    // differently, so it is mapped rather than spread. A legacy row written
    // before B4 holds its size as `size`: that saved shape is read here, once.
    const allFiles = [
      // 🚨 R1: the Core checkbox reads `is_core_definer`, and a legacy row's
      // real flag is `isCore` with a DEFAULT OF TRUE. Mapping it here is what
      // makes the box show the state D.O.G. is actually using; without it an
      // unmarked legacy attachment rendered unticked while generating as CORE.
      ...normalized.documents.map(f => ({
        ...f,
        size_bytes: f.size_bytes ?? f.size ?? null,
        is_core_definer: f.isCore !== false,
        is_image: f.is_image ?? isMediaMime(f.type),
      })),
      ...normalized.visualAssets.map(f => ({
        ...f,
        size_bytes: f.size_bytes ?? f.size ?? null,
        is_core_definer: f.isCore !== false,
        is_image: f.is_image ?? true,
      })),
      ...fileRows.map(f => ({
        ...f,
        type:       f.mime_type || '',
        is_image:   isMediaMime(f.mime_type),
        created_at: f.uploaded_at || f.created_at || null,
        storage:    'stored',
      })),
    ]

    return (
      <>
      <ProjectDetailPanel
        project={normalized}
        onBack={() => { setView('list'); setActiveId(null); setNotesFor(null) }}
        onUpdate={updateActive}
        onOpenInRabbit={() => onNavigate?.('rabbit')}
        onOpenNotes={notesHere(ctx, perms) ? () => setNotesFor(activeProject.id) : null}
        onDelete={() => handleDeleteProject(activeProject.id)}
        deleteConfirm={deleteConfirm === activeProject.id}
        onRequestDelete={canDelete ? () => setDeleteConfirm(activeProject.id) : null}
        onCancelDelete={() => setDeleteConfirm(null)}
        allFiles={allFiles}
        folders={folders}
        filesBusy={filesBusy}
        onFileUpdate={handleFileUpdate}
        onFileDelete={handleFileDelete}
        onFileUpload={handleFileUpload}
        canUpload={canStoreFiles}
        canManageTeam={canManageTeam}
        // §6 #31 trap (g). Cloud deletes are soft and hold quota for 30 days;
        // Local Server deletes unlink the body there and then. The panel says
        // which, because "Delete" alone means the wrong one half the time.
        // THREE states, not two (merge review C-R1-07): the false branch NAMES
        // Local Server, so it is passed only when that IS the backend. On
        // Google Drive (read-only — Delete is refused outright) the panel gets
        // null and makes no claim about deletion. The dev fixtures are not a
        // fourth case (round 2, C-R2-04): with no local server the provider's
        // mode is 'supabase' and selectAdapter serves them from that slot, so
        // `cloud` is true there — and the fixtures adapter soft-deletes with a
        // 'trashed' event, so the trash sentence is the right one for them.
        deletesAreSoft={cloud ? true : ctx?.adapterMode === 'local_server' ? false : null}
        cloudDeal={cloud}
        money={money}
        saveError={saveError}
        storageWarning={false}
      />
      {notesFor === activeProject.id && (
        <NotesPanel id={activeProject.id} name={activeProject.title} onClose={() => setNotesFor(null)} />
      )}
      </>
    )
  }

  // ── List view (default) ───────────────────────────────────
  return (
    <ProjectListPanel
      projects={projects}
      offline={heldOffline}
      notice={<ProjectsWithoutTeamPanel />}
      stages={stages}
      onCreate={canCreate && !heldOffline ? () => setView('create') : null}
      onOpen={handleOpen}
      onUpdateStatus={updateStatus}
      deleteConfirm={deleteConfirm}
      onRequestDelete={canDelete ? (id) => setDeleteConfirm(id) : null}
      onConfirmDelete={(id) => handleDeleteProject(id)}
      onCancelDelete={() => setDeleteConfirm(null)}
      saveError={saveError}
      storageWarning={false}
    />
  )
}
