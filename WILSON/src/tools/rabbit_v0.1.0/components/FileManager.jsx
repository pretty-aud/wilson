// ============================================================
// RABBIT -- FileManager
// ============================================================
//
// Reusable file table/gallery component for managed files.
// Used in AssetDetailPopup (full CRUD) and TaskEditor (read-only).
//
// Props:
//   files          - array of managed file records
//   assetId        - the asset these files belong to
//   assetName      - display name of the asset
//   projectId      - current project ID
//   project        - project record (for slug, folder_root)
//   mode           - 'full' (asset popup: add/manage/delete)
//                    'readonly' (task popup: add/download only)
//   taskTitle      - if present, auto-name uploaded files after this task
//   taskId         - if present, tag uploaded files with this task id
//   onFileAdded    - callback after a file is added (refreshes parent)
//   onFileDeleted  - callback after a file is deleted
//   onFileUpdated  - callback after a file is updated
//
// UX Laws applied:
//   - Jakob's Law: table/gallery views match familiar file managers
//   - Cognitive Load: auto-naming, auto-versioning reduce decisions
//   - Doherty Threshold: progress bar for large file copies
//   - Chunking: files grouped by asset, properties organized in columns
//   - Fitts's Law: large add button, delete tucked away in full mode only

import { useState, useEffect, useCallback, useMemo, useRef, useId } from 'react'
import { createPortal } from 'react-dom'
import { Plus, Download, Trash2, FolderOpen, X, Check } from 'lucide-react'
import {
  Table, Row, Th, Td, Button, IconButton, Tabs, Banner, Badge, EmptyState, Dialog,
} from '../../../ui'
import '../views/rabbitFiles.css'
import { useRabbit } from '../state/RabbitProvider'
import { useProjectAccess } from '../state/useProjectAccess'
import GatedAction from '../../../permissions/GatedAction'
import FileThumbnail, { extensionOf } from './FileThumbnail'
import VideoPreview from './VideoPreview'
import { fileSlugify } from '../entityNaming'
// F9 (A1): the one place the renderer turns a project and a folder into a path
// on this computer (the copy's destination, Download, Open folder).
import { projectDiskPath } from './projectDiskPath'
import { isLegalFile } from '../fileTags'
import { guessMimeType } from './mimeTypes'
// Session 40 (§5f). Provider-keyed, because 50 MB is `rabbit-files`'s own limit
// and applies to PETAL workspaces only — an s3 workspace takes ~5 GB from the
// same browser, so a blanket "too large, use the desktop app" is a false
// refusal for exactly the customers already paying for their own storage.
import { classifyUpload, noticeAfterUpload, summarizeBatch } from '../storage/uploadNotices'
import { activeWorkspaceProvider, storesMediaOnServer, SERVER_MEDIA_SENTENCE } from '../storage'
import { localMediaUrl } from '../storage/localServerProvider'
import { S3_READ_RENEW_MARGIN_MS } from '../storage/s3Provider'
import { hasLocalServer } from '../../../lib/localData'
import { getWorkspaceStorageCached, fetchStorageUsage } from '../../../cloud/workspaceStorage'
import { releaseStaleUploadReservations } from '../../../cloud/storageApi'
import { ensureManagedVideoThumbnail } from '../storage/managedVideoThumbnail'
import { isVideoExtension } from '../storage/videoThumbnails'
// D2 (night 6): a signed download starts in the app on the desktop, never by
// sending the window to the signed address (electron/windowGuard.cjs).
import { startSignedDownload } from '../../../components/Resources/fileActions'
// B3 (Track B): the desktop loopback API refuses /api without the per-launch
// token; localFetch attaches it (same-origin URLs only).
import { localFetch } from '../../../lib/localServerFetch.js'

// P1: how often an s3 row's preview URLs are asked for again while they are on
// screen. HALF the margin below which s3Provider will not hand a cached URL
// out again, so between two asks every URL in the map keeps at least the
// other half of that margin to live.
const S3_THUMB_REASK_MS = S3_READ_RENEW_MARGIN_MS / 2

function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.floor(Math.log(bytes) / Math.log(1024))
  return `${(bytes / Math.pow(1024, i)).toFixed(i > 0 ? 1 : 0)} ${units[i]}`
}

function formatDate(iso) {
  if (!iso) return '—'   // one em dash for an empty value (R4-19), not "--"
  const d = new Date(iso)
  const m = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
  return `${m[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`
}

// Session 25: this was a third verbatim copy of fileSlugify, carrying the
// comment "Slugify matching the server's fileSlugify" — which names the hazard
// exactly. S26 builds the folder tree off these slugs, and a slug that
// disagrees between two renderer files creates two folders for one scene.
// One copy now lives in ../entityNaming.js alongside the naming it belongs to.
// The remaining duplicate is electron/main.cjs, which cannot import from here.

// Post-overhaul S4c (Audrey, 2026-10-05: "levels and experiences dont allow
// for me to add files to a them. remember these are folders too"): the
// level and experience popups mount this with `levelId` / `experienceId`.
// uploadFile (the cloud) already filed those scopes into levels/<id> and
// experiences/<id>; the Local Server's managed-files POST files them into
// LEVELS/<slug>/ and EXPERIENCES/<slug>/ through the entity's folder row now.
// 🚨 ONE empty list, shared. `files = []` as a default and `ctx?.files || []`
// below each made a NEW array on every render; `assetFiles` is memoised on
// that array, `thumbKeys` on `assetFiles`, and the signing effect on
// `thumbKeys` sets state — so a host that mounted this with no files at all
// re-rendered without end (post-overhaul S4c found it the moment the level
// and experience popups gained a Files section; the asset, scene and shot
// popups always passed a list the provider held). A stable empty array
// makes "no files" a value that does not change between renders.
const NO_FILES = Object.freeze([])

export default function FileManager({
  files = NO_FILES,
  assetId,
  assetName,
  shotId,
  shotName,
  sceneId,
  sceneName,
  levelId,
  levelName,
  experienceId,
  experienceName,
  projectId,
  project,
  mode = 'full',
  taskTitle,
  taskId,
  onFileAdded,
  onFileDeleted,
  onFileUpdated,
  // Build 6: a window that knows its task's project's gate (the Dashboard's
  // task window) hands it; otherwise the open project's gate is read.
  canWrite: canWriteGiven,
  writeReason: writeReasonGiven,
}) {
  const ctx = useRabbit()
  // Build 6 (0151): a file is the central rule's to add, delete or annotate
  // (project.entity.write): a reviewer never could, and since 0151 a company
  // user on a project with no team cannot. Greyed with the reason (Session 29),
  // and every write funnel refuses too. The Local Server stays open (noRoles).
  const access = useProjectAccess()
  const canWrite = canWriteGiven ?? access.canWrite
  const writeReason = writeReasonGiven ?? access.writeReason
  const canWriteRef = useRef(canWrite)
  canWriteRef.current = canWrite
  const [viewMode, setViewMode] = useState('table')
  const [copying, setCopying] = useState(false)
  const [copyProgress, setCopyProgress] = useState(null) // { fileName, percent }
  const [editingNotes, setEditingNotes] = useState(null) // file id
  const [notesDraft, setNotesDraft] = useState('')
  const [uploadError, setUploadError] = useState(null)
  const cloudInputRef = useRef(null)

  // ── Session 40 (§5f): the three situations, and only one of them stops ────
  //
  // `refusedFiles` drives a DIALOG, because an over-cap upload has no result to
  // show and the user must do something different. `batchNotice` is the one
  // summary line. The per-row note is derived at render from the row itself
  // rather than held here — see the render sites — so it survives a reload
  // instead of vanishing the moment the component remounts.
  const [refusedFiles, setRefusedFiles] = useState(null) // string[] of messages
  const [batchNotice, setBatchNotice] = useState(null)
  // true | false | null. Whether THIS machine's desktop app has a
  // professional-codec decoder. null on the web, which cannot ask — and there
  // the "add it from the desktop app" pointer stands, because shipping that
  // decoder is the plan. `false` is measured, and drops the pointer: sending
  // someone to install an app that will fail the same way is worse than
  // saying nothing.
  const [desktopDecoder, setDesktopDecoder] = useState(null)
  // Session 40 (§5d.2): which row's video is open in the player, if any.
  const [previewFile, setPreviewFile] = useState(null)
  // B4 (W9): the file a delete is waiting on — the kit Dialog's question, which
  // was `window.confirm` — and the busy lock while it runs.
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [deleting, setDeleting] = useState(false)
  // The kit Tabs switch a region they can name (role="tabpanel").
  const panelId = useId()

  // ── Session 27: WHICH file store is behind this component ──────────────
  //
  // 🚨 This used to be `window.electronAPI?.rabbit`, and that was the bug.
  // That test is true whenever WILSON runs as a desktop app — including when
  // the SELECTED backend is Supabase. So in cloud mode the Add files button
  // called ctx.addManagedFile, which throws "Managed files require the Local
  // Server backend", and handleAddFiles' own early return meant that on the
  // web it did not even get that far. Files were unreachable from every entity
  // surface in cloud: assets, scenes, shots and the task editor.
  //
  //   managed (local_server + desktop) — versioned records beside real files
  //     on disk, added through a native picker and a streaming copy.
  //   cloud   (everything else)        — `files` rows + the rabbit-files
  //     bucket, added through a plain <input type="file">. S24 established
  //     that this works everywhere, Electron's renderer being Chromium.
  //
  // One component, two stores, because the alternative is two file managers
  // that drift.
  const managed = ctx?.supportsManagedFiles === true

  // Session 40: does THIS machine have the professional-codec decoder?
  //
  // 🚨 DELIBERATELY NOT GATED ON `managed`, and gating it was a real defect
  // (adversarial review). Every READER of `desktopDecoder` is a `!managed`
  // path — `rowNotice` returns null for managed rows, and `classifyUpload`
  // runs on the cloud upload — so probing only when `managed` measured it
  // exactly where nothing reads it and left it permanently `null` everywhere
  // it is used, making the `desktopDecoder === false` arm unreachable.
  //
  // The case that matters is precisely the ungated one: the DESKTOP app in
  // CLOUD mode, which serves this route AND takes the cloud upload path. On
  // the web there is no such route; the response is not JSON, `.json()`
  // rejects, and `desktopDecoder` stays `null` — which is the honest answer
  // for a surface that cannot ask.
  useEffect(() => {
    let cancelled = false
    localFetch('/api/rabbit/video-support')
      // 🚨 fetch RESOLVES for every status. An unchecked `.json()` here would
      // read a 404's body as junk and leave `ffmpeg` undefined — which is
      // falsy, so a missing ROUTE would report as a missing DECODER, and the
      // notice would stop pointing at a desktop app that works fine.
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!cancelled && d) setDesktopDecoder(d.ffmpeg === true) })
      .catch(() => { /* unknown stays unknown, and unknown keeps the pointer */ })
    return () => { cancelled = true }
  }, [])

  // Track C / 0074 (Audrey's ruling 2, 2026-09-07): opening Files releases
  // this person's own STALE upload reservations — rows a closed tab or a crash
  // left open, which would otherwise count against the company's quota for
  // 24 h (walkthrough 13's "refused for a day" case). Supabase backend only;
  // the keys THIS tab is still uploading are kept (uploadReservation.js tracks
  // them). Best-effort by design: nothing on screen depends on it, and a
  // database without 0074 answers "no such function", which is a 0.
  // ⚠️ Stated limit (§17): a second tab cannot see the first tab's in-flight
  // keys, so opening Files in tab B while tab A uploads releases A's row early.
  // The storage policy still refuses an over-quota object at commit
  // (0055/0073), so the cost is a late refusal, never an over-quota object.
  useEffect(() => {
    if (ctx?.adapterMode !== 'supabase') return
    releaseStaleUploadReservations().catch(() => {})
  }, [ctx?.adapterMode])

  // Filter to only files for this parent, exclude soft-deleted.
  //
  // The predicate is IDENTICAL for both stores, which is not a coincidence:
  // migration 0043 gave `files` the scene_id/shot_id columns this component
  // had always filtered on. They existed only in the local JSON store before,
  // so in cloud this matched nothing and showed an empty list rather than an
  // error — which is why nobody found it.
  // The category and the slug are the LEGACY shape of a managed file's
  // folder (ASSETS/<slug>), kept for an asset and for a record from before
  // the folder tree. S4c: a scene's, a shot's, a level's or an experience's
  // managed file goes where its FOLDER ROW says (the managed-files POST
  // answers `folder_path` from it, and every record carries its own), so a
  // shot's file lands in SCENES/<scene>/<shot>/ — the disk path is built
  // from the record, never recomputed here from a category.
  const parentType = sceneId ? 'SCENES' : shotId ? 'SHOTS' : levelId ? 'LEVELS' : experienceId ? 'EXPERIENCES' : 'ASSETS'
  const parentName = sceneName || shotName || levelName || experienceName || assetName
  const sourceFiles = managed ? (files || NO_FILES) : (ctx?.files || NO_FILES)
  const assetFiles = useMemo(() =>
    sourceFiles.filter(f => {
      if (f.deleted_at) return false
      // Invoices are manager-only and have their own surface. RLS already
      // hides them from anyone who cannot see them, but a manager WOULD get
      // them here, filed under whatever entity the budget line belonged to.
      // S4b (0088): a Legal file the same — its surface is the Files tab.
      if (f.is_financial || isLegalFile(f)) return false
      if (sceneId) return f.scene_id === sceneId
      if (shotId) return f.shot_id === shotId
      if (levelId) return f.level_id === levelId
      if (experienceId) return f.experience_id === experienceId
      return f.asset_id === assetId
    }).sort((a, b) => (b.uploaded_at || '').localeCompare(a.uploaded_at || '')),
    [sourceFiles, assetId, shotId, sceneId, levelId, experienceId]
  )
  // S4c: the entity's own folder, from its row in the tree when it has one
  // (a shot's is inside its scene's, or still under SHOTS until the
  // re-filing), else the legacy category + slug. Relative to the project
  // folder, no trailing slash.
  const entityFolderRel = useMemo(() => {
    const fk = sceneId ? ['scene_id', sceneId] : shotId ? ['shot_id', shotId] : levelId ? ['level_id', levelId] : experienceId ? ['experience_id', experienceId] : null
    const row = fk ? (ctx?.folders || []).find(f => f && f[fk[0]] === fk[1]) : null
    if (row && typeof row.path === 'string' && row.path) return row.path
    const fallback = fileSlugify(parentName || (shotId ? 'Untitled-Shot' : levelId ? 'Untitled-Level' : experienceId ? 'Untitled-Experience' : 'Untitled-Asset'))
    return `${parentType}/${fallback}`
  }, [ctx?.folders, sceneId, shotId, levelId, experienceId, parentType, parentName])
  /** A managed record's folder, relative to the project folder, no trailing slash. */
  const recordFolderRel = useCallback((f) => {
    const own = typeof f?.folder_path === 'string' ? f.folder_path.replace(/\/+$/, '') : ''
    return own || entityFolderRel
  }, [entityFolderRel])

  // The two stores name things differently: managed records carry a versioned
  // stored_name, cloud rows carry the original name. One accessor rather than
  // a conditional at every render site.
  const displayName = (f) => f.stored_name || f.name || 'file'

  // Session 40 (§5f): the per-row note, DERIVED rather than remembered.
  //
  // 🚨 A PURE FUNCTION OF THE ROW, which is what makes it survive a reload. The
  // obvious implementation — stash notices in state when the upload returns —
  // shows the note once and then loses it the moment the popup remounts, so the
  // video with no preview looks identical to every other file the next time
  // anyone opens the asset.
  //
  // ⚠️ CLOUD ROWS ONLY. A managed record has no `thumbnail_url` column at all
  // (its preview is an on-disk JPEG in the desktop cache, keyed by id), so
  // asking this question of one would answer "no preview" for every video
  // including the ones that have a perfectly good cached frame. The managed
  // tier says it at add-time through the batch line instead.
  const rowNotice = (f) => (managed ? null : noticeAfterUpload(f, { desktopDecoder }))

  // Session 40 (§5d.2): a video row's thumbnail becomes the play button.
  //
  // Keyed on the EXTENSION, via extensionOf — which reads `extension` on a
  // managed record and derives it from the name on a cloud row, where there is
  // no extension column at all. That absence is the same one that made every
  // cloud thumbnail invisible before S39, so it gets one accessor rather than
  // a second guess here.
  const isVideoRow = (f) => isVideoExtension(extensionOf(f))

  const uploadScope = useMemo(() => ({
    sceneId:      sceneId      || null,
    shotId:       shotId       || null,
    levelId:      levelId      || null,
    experienceId: experienceId || null,
    assetId:      assetId      || null,
    taskId:       taskId       || null,
  }), [sceneId, shotId, levelId, experienceId, assetId, taskId])

  // Session 39: signed display URLs for the cloud thumbnails on screen.
  //
  // 🚨 SIGNED IN ONE BATCH, keyed by object path, because rabbit-thumbnails is
  // private (0053 — a public bucket would be TPN-CLOUD-004 repeated for
  // pre-release frames). Only rows that HAVE a thumbnail_url are asked for, so
  // a list of documents costs nothing.
  //
  // Keys RLS refuses simply do not come back, so an invoice's thumbnail
  // silently falls through to a file-type icon for anyone without the money
  // seat. That is the gate doing its job, not an error to surface.
  // ⚠️ S44: ONLY PETAL-HOSTED PREVIEWS ARE ASKED FOR IN THIS BATCH. Since S44
  // a thumbnail lives at its body's provider (Audrey, 2026-08-08 — a still
  // frame IS the content, so it must not sit on Petal's infrastructure when
  // its source does not). An s3 row's preview is in the CUSTOMER's bucket, and
  // since P1 (night 4) it is signed there by its own arm, below — the arm this
  // comment said would slot in beside the supabase one once the provider was
  // carried.
  //
  // 🚨 THE TEST IS `!== 's3'`, NOT `=== 'supabase'`, AND THE THREE COPIES OF
  // THIS MAPPING MUST AGREE. Where a preview lives is:
  //
  //     s3             -> the customer's bucket   (the s3 arm: storage-read-urls)
  //     everything else -> rabbit-thumbnails       (this batch)
  //
  // — the same expression as 0054's thumbnail arm and the teardown sweep's
  // `.neq('storage_provider','s3')`. A `local_server` or `google_drive` row CAN
  // carry a Petal-hosted preview (0053 widened the purge trigger for exactly
  // that case), and `=== 'supabase'` would refuse to display a preview that is
  // sitting right there and perfectly signable. S44 shipped that mistake in the
  // teardown sweep, caught it, and its own review then found the same shape
  // surviving here.
  //
  // P1 (night 4): THE s3 ARM, beside it — the complement of the filter below.
  // An s3 row's preview is in the company's own bucket and is signed there by
  // storage-read-urls (`{ provider: 's3' }`). 🚨 ITS OWN STATE, MERGED BY A
  // MEMO into the one `thumbUrls` both render sites read: one state written by
  // two effects lets whichever answer lands last erase the other provider's
  // tiles, and a panel holding both is normal for a workspace that moved to
  // its bucket (its Petal rows stay where they were).
  const [petalThumbs, setPetalThumbs] = useState(() => new Map())
  const [s3Thumbs, setS3Thumbs] = useState(() => new Map())
  const [s3Ask, setS3Ask] = useState(0)
  const thumbUrls = useMemo(
    () => (s3Thumbs.size ? new Map([...petalThumbs, ...s3Thumbs]) : petalThumbs),
    [petalThumbs, s3Thumbs],
  )
  // Demo 2026-09-11: a PRIVATE project's previews live on THIS computer, at
  // a URL the desktop's own server serves (electron/localMedia.cjs) —
  // nothing to sign, and nothing a browser could show (off the desktop they
  // fall through to file-type icons). Split out before the signing round
  // trip and merged back into the same map the two render sites read.
  const localThumbs = useMemo(
    () => (hasLocalServer()
      ? assetFiles
        .filter(f => f.storage_provider === 'local_server' && f.thumbnail_url)
        .map(f => [f.thumbnail_url, localMediaUrl(f.thumbnail_url)])
      : []),
    [assetFiles],
  )
  const thumbKeys = useMemo(
    () => assetFiles
      .filter(f => f.storage_provider !== 's3')
      .filter(f => f.storage_provider !== 'local_server')
      .map(f => f.thumbnail_url)
      .filter(Boolean),
    [assetFiles],
  )
  // 🚨 DEPEND ON THE METHOD, NOT ON `ctx`. RabbitProvider builds its context
  // with a useMemo whose deps include `bundle`, so `ctx` gets a new identity
  // on every change to the open project — a colleague's row arriving, an
  // unrelated optimistic update. (Until F4, 2026-11-13, a collaborator's
  // presence ping and the channel's status were deps too; they are provided
  // beside the value now, state/rabbitLive.js. The rule stands.) Depending
  // on the whole object re-signs every visible thumbnail on each of those, and
  // because a fresh signed URL is a new `src`, every tile RELOADS. The
  // useCallback'd method is stable.
  const signThumbnails = ctx?.thumbnailUrls
  useEffect(() => {
    const local = new Map(localThumbs)
    if (!signThumbnails || thumbKeys.length === 0) {
      setPetalThumbs(local)
      return
    }
    let cancelled = false
    signThumbnails(thumbKeys).then(map => {
      // The list can change while a signing round trip is in flight; a late
      // response must not overwrite a newer one.
      if (!cancelled) setPetalThumbs(new Map([...local, ...map]))
    })
    return () => { cancelled = true }
    // thumbKeys is memoised on assetFiles, so this re-signs when the list
    // changes and not on every render.
  }, [signThumbnails, thumbKeys, localThumbs])

  // P1 (NETWORK_STORAGE_DESIGN.md §9.4): a company whose ACTIVE storage is
  // its own server has no cloud row for any of its media, so on the cloud
  // backend this panel is empty for a reason, and the empty state says it
  // (storage/index.js SERVER_MEDIA_SENTENCE). Read once from the cached
  // storage choice; any doubt (no answer, the fixtures) keeps today's words.
  // The Local Server backend lists the files themselves and never asks.
  // The cloud backend only, as the reservation sweep above (review round 1,
  // finding 6): Drive and the Local Server never ask.
  const [mediaOnServer, setMediaOnServer] = useState(false)
  const cloudBackend = !managed && ctx?.adapterMode === 'supabase'
  useEffect(() => {
    if (!cloudBackend) { setMediaOnServer(false); return undefined }
    let live = true
    getWorkspaceStorageCached()
      .then(row => { if (live) setMediaOnServer(storesMediaOnServer(row)) })
      .catch(() => { /* unknown keeps the ordinary empty state */ })
    return () => { live = false }
  }, [cloudBackend])

  // P1: the s3 rows' previews. A key keeps its last URL until a fresh one
  // comes, so a failed renewal (RabbitProvider answers an empty map) never
  // blanks a drawn tile; a key the signer refused never had one, and its tile
  // is the file-type icon. While s3 keys are on screen this re-asks every
  // S3_THUMB_REASK_MS, half the margin below which s3Provider will not hand a
  // cached URL out again, so a URL in the map always has minutes to live when
  // a lazy tile below the fold finally loads it.
  const s3ThumbKeys = useMemo(
    () => assetFiles
      .filter(f => f.storage_provider === 's3')
      .map(f => f.thumbnail_url)
      .filter(Boolean),
    [assetFiles],
  )
  useEffect(() => {
    if (!signThumbnails || s3ThumbKeys.length === 0) {
      setS3Thumbs(prev => (prev.size ? new Map() : prev))
      return undefined
    }
    let cancelled = false
    Promise.resolve(signThumbnails(s3ThumbKeys, { provider: 's3' })).then(map => {
      if (cancelled) return
      setS3Thumbs(prev => {
        const next = new Map()
        for (const k of s3ThumbKeys) {
          const url = map?.get?.(k) || prev.get(k)
          if (url) next.set(k, url)
        }
        return next
      })
    }).catch(() => { /* keep what is drawn */ })
    const timer = setTimeout(() => setS3Ask(n => n + 1), S3_THUMB_REASK_MS)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [signThumbnails, s3ThumbKeys, s3Ask])
  // A hidden tab's timers are throttled and a sleeping machine's stop, so a
  // tab that comes back, or a browser back online, asks at once.
  const hasS3Thumbs = s3ThumbKeys.length > 0
  useEffect(() => {
    if (!hasS3Thumbs || typeof window === 'undefined') return undefined
    const again = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      setS3Ask(n => n + 1)
    }
    document.addEventListener('visibilitychange', again)
    window.addEventListener('online', again)
    return () => {
      document.removeEventListener('visibilitychange', again)
      window.removeEventListener('online', again)
    }
  }, [hasS3Thumbs])

  // Listen for copy progress IPC events
  useEffect(() => {
    const api = window.electronAPI?.rabbit
    if (!api?.onCopyProgress) return
    const unsub = api.onCopyProgress((data) => {
      setCopyProgress({ fileName: data.fileName, percent: data.percent })
    })
    return unsub
  }, [])

  // ── Add files: cloud (Session 27) ──
  //
  // A plain <input type="file">, the same choice InvoiceAttachment made in
  // S24 — Electron's renderer is Chromium, so the desktop bridge was never
  // needed to pick a file and requiring it is what made this desktop-only.
  const handleAddCloudFiles = useCallback(async (fileList) => {
    if (!canWriteRef.current) return
    if (!fileList?.length || !ctx?.uploadFile) return
    // 🚨 SNAPSHOT THE FILES SYNCHRONOUSLY, BEFORE ANY await. THIS LINE'S
    // POSITION IS THE WHOLE FEATURE. The picker's onChange does
    // `handleAddCloudFiles(e.target.files); e.target.value = ''`, and MEASURED
    // in Electron 33's own Chromium: `input.files` returns ONE FileList object
    // that `value = ''` empties IN PLACE — {sameObject: true, afterLength: 0}.
    // So the moment this function suspends on an await, the caller's reset runs
    // first and the FileList this function is holding becomes empty.
    //
    // Before S40 the first statement inside the try was
    // `for (const file of Array.from(fileList))`, which read the list
    // synchronously. S40 introduced an `await getWorkspaceStorageCached()`
    // ahead of it for the §5f provider read, which moved the read into a
    // microtask — and turned EVERY cloud upload, on the beta and on
    // desktop-in-cloud-mode, into a silent no-op: no rows, no error, no
    // console output, just a spinner that stops. Found by the pre-push
    // adversarial review; the wiring tests could not see it because they grep
    // source text and this is an ordering property.
    const incoming = Array.from(fileList)
    setCopying(true)
    setUploadError(null)
    setBatchNotice(null)
    setRefusedFiles(null)
    try {
      // §5f. Which provider this workspace is on decides the ceiling, so the
      // read comes first.
      //
      // 🚨 A FAILED READ MUST NOT INVENT A REFUSAL. getWorkspaceStorageCached
      // THROWS rather than guessing, and uploadFile makes the same call and
      // will refuse with its own sentence — so the right behaviour here is to
      // skip the size gate entirely and let the real attempt produce the real
      // error. Defaulting to 'petal' would refuse a 200 MB file on an s3
      // workspace that would have taken it happily.
      let provider = null
      try {
        provider = activeWorkspaceProvider(await getWorkspaceStorageCached())
      } catch { provider = null }

      // Session 41: the Petal-cloud plan, so an over-quota or suspended company
      // gets a sentence instead of a raw RLS error.
      //
      // ⚠️ BOTH OF THESE AWAITS ARE SAFE ONLY BECAUSE THEY ARE HERE — after
      // `const incoming = Array.from(fileList)` above, which is the line whose
      // POSITION is the whole feature. Read that comment before moving either.
      //
      // 🚨 A FAILED READ MUST NOT INVENT A REFUSAL, for the same reason as the
      // provider read: fetchStorageUsage returns null rather than throwing, and
      // classifyUpload treats null as "say nothing". The restrictive policy is
      // the authority and will refuse if it must — refusing HERE on the strength
      // of a query that did not answer would block uploads the server would
      // have taken.
      let storagePlan = null
      try {
        storagePlan = await fetchStorageUsage()
      } catch { storagePlan = null }

      const refused = []
      const queued = []
      const notices = []
      // 🚨 THE PLAN FIGURE IS READ ONCE; THE POLICY RE-EVALUATES ON EVERY INSERT.
      // So a batch that CROSSES the ceiling is refused by the server for its
      // tail, while a loop judging every file against the snapshot taken before
      // the first upload blocks nothing — and the user gets exactly the raw RLS
      // string this feature exists to replace. Project this batch's own bytes
      // forward as we go.
      //
      // ⚠️ SESSION 42 REVERSED THE RULE THIS COMMENT USED TO STATE. The server
      // predicate is now `used + incoming <= quota` (migration 0057), so
      // classifyUpload DOES weigh the file being judged — and this cursor still
      // carries only the bytes of files queued AHEAD of it, because those are
      // the ones the snapshot could not know about. The two together reproduce
      // the server's arithmetic for every file in the batch.
      //
      // The projection still ignores the derived thumbnail bytes that
      // workspace_petal_bytes does meter, so it fires slightly LATE rather than
      // early — deliberately, on the standing rule that a client which refuses
      // what the server would accept is worse than one that lets the server
      // speak.
      let planCursor = storagePlan
      for (const file of incoming) {
        if (!provider) { queued.push(file); continue }
        const verdict = classifyUpload(file, {
          workspaceProvider: provider, desktopDecoder, storagePlan: planCursor,
        })
        // 🚨 ONLY `blocked` STOPS ANYTHING. The other notes ride along with a
        // file that uploads perfectly well — a warning that prevents a working
        // action is worse than the limitation it warns about.
        if (verdict.blocked) {
          // A quota refusal names no file, so without this a thirty-clip batch
          // adds thirty identical sentences to the dialog — the noise
          // uploadNotices' own header exists to prevent. A `too_large` message
          // DOES name its file, so those still list individually.
          if (!refused.includes(verdict.message)) refused.push(verdict.message)
          continue
        }
        notices.push(...verdict.notes.filter(n => n.code === 'slow' || n.code === 'nearly_full'))
        queued.push(file)
        // No figure to carry (anyone but an admin, 0121): the server weighs each file.
        if (planCursor && planCursor.usedBytes != null) {
          planCursor = {
            ...planCursor,
            usedBytes: planCursor.usedBytes + (Number(file?.size) || 0),
          }
        }
      }
      if (refused.length) setRefusedFiles(refused)

      // 🚨 ONE FILE'S FAILURE MUST NOT ABANDON THE REST. A single throw used to
      // exit the whole loop, so a batch of thirty clips where the fourth was
      // refused left twenty-six never attempted — with one error message and
      // nothing saying which files landed. The user cannot tell what to retry.
      const failed = []
      // F5 (rabbit C4): one batch per drop, so the cloud reads the facts the
      // files share (folder, privacy, scene) once, not once per file.
      const batch = {}
      for (const file of queued) {
        try {
        // taskTitle renaming is a managed-store behaviour: those records carry
        // a separate file_name and a version label. A cloud row keeps the real
        // filename, which is also what gets downloaded.
        // 🚨 SESSION 42 — THE BAR THE RESUMABLE PATH WAS BUILT TO FEED.
        //
        // The brief named progress as one of three things this path had to
        // bring, and until this line the whole chain existed with NO CALLER:
        // putResumable accepted onProgress, supabaseProvider.put forwarded it,
        // and the only upload call site passed nothing. That is the repo's
        // costliest pattern, and the review caught it here rather than in
        // production.
        //
        // Reuses the exact `copyProgress` surface the managed path already
        // renders — same shape, same bar — so a cloud upload and a Local Server
        // copy look identical to the person watching. Only the resumable
        // transport reports, so a small upload shows no bar rather than a fake
        // one that jumps 0 → 100.
        const row = await ctx.uploadFile(file, uploadScope, {
          batch,
          onProgress: (sent, total) => {
            if (!total) return
            setCopyProgress({
              fileName: file?.name || 'file',
              percent: Math.min(100, Math.round((sent / total) * 100)),
            })
          },
        })
        // Clear between files so a fast small upload after a slow large one
        // does not leave the previous file's bar sitting at 100%.
        setCopyProgress(null)
        // 🚨 THE ACCURATE ANSWER, and it replaces the extension heuristic
        // rather than joining it. The upload path already loaded this file
        // into a <video> and seeked it; a video row that came back with no
        // thumbnail_url means the browser genuinely could not decode it. That
        // is the same decoder answering the same question, not a guess.
        // `attempted: true` — WE JUST WATCHED THE DECODE. This is the one call
        // site entitled to the accurate claim; the render-time rowNotice below
        // deliberately omits it, because it cannot know whether a null
        // thumbnail_url means "the browser refused this codec" or "this row
        // predates S40, when video was refused outright".
        const after = noticeAfterUpload(row, { desktopDecoder, attempted: true })
        if (after) notices.push(after)
        } catch (err) {
          // Named per file, so "which ones failed" is answerable.
          failed.push(`${file?.name || 'a file'}: ${err?.message || String(err)}`)
          // ...and the bar must not be left frozen at whatever percent the
          // upload died on, which would read as "still working".
          setCopyProgress(null)
        }
      }
      if (failed.length) setUploadError(failed.join('\n'))
      setBatchNotice(summarizeBatch(notices))
      onFileAdded?.()
    } catch (err) {
      // 🚨 LOUD. The old managed path swallowed everything into console.error,
      // so a refused upload looked exactly like a successful one that produced
      // no row. RLS refusals are the common case here (a reviewer, a project
      // they cannot write to) and the user has to be told which.
      setUploadError(err?.message || String(err))
    } finally {
      setCopying(false)
      // The per-file clears above cannot run if the OUTER try threw (a failed
      // provider read, say), and a bar left on screen after the spinner stops
      // is the one state that reads as "still uploading" when nothing is.
      setCopyProgress(null)
    }
  }, [ctx, uploadScope, onFileAdded, desktopDecoder])

  // ── Add files: managed / Local Server ──
  const handleAddManagedFiles = useCallback(async () => {
    if (!canWriteRef.current) return
    const api = window.electronAPI?.rabbit
    if (!api) return
    const filePaths = await api.pickFiles()
    if (!filePaths || filePaths.length === 0) return

    setCopying(true)
    setCopyProgress(null)
    setBatchNotice(null)

    // Session 40: collected across the batch so thirty clips produce ONE line,
    // not thirty. §5f: "a confirmation that appears every time is a
    // confirmation nobody reads."
    const videoNotices = []

    try {
      for (const srcPath of filePaths) {
        // Get file info
        const stats = await api.getFileStats({ filePath: srcPath })
        if (!stats || !stats.isFile) continue

        const pathParts = srcPath.replace(/\\/g, '/').split('/')
        const originalName = pathParts[pathParts.length - 1]
        const extIdx = originalName.lastIndexOf('.')
        const ext = extIdx >= 0 ? originalName.substring(extIdx) : ''
        const baseName = extIdx >= 0 ? originalName.substring(0, extIdx) : originalName

        // If uploading from a task, use task title as file name
        const fileName = taskTitle || baseName

        // Create manifest record first to get the stored_name with version
        // — and, since S4c, the record's folder_path, which the server
        // answers from the entity's folder row: the ONE place the directory
        // is decided for a scene's, a shot's, a level's or an experience's
        // file, so the copy below lands where the tree says.
        const record = await ctx.addManagedFile({
          asset_id:      assetId || null,
          shot_id:       shotId || null,
          scene_id:      sceneId || null,
          level_id:      levelId || null,
          experience_id: experienceId || null,
          task_id:       taskId || null,
          file_name:     fileName,
          original_name: originalName,
          extension:     ext,
          mime_type:     guessMimeType(ext),
          size_bytes:    stats.size,
          notes:         '',
        })

        // Resolve destination directory: the record's own folder, under the
        // project's folder on this computer (projectDiskPath: its folder_root,
        // else the root this machine resolves under — S34's effectiveRootDir).
        const destDir = await projectDiskPath({ project, api, rel: recordFolderRel(record) })

        if (destDir) {
          // Copy file to asset folder using streaming IPC
          setCopyProgress({ fileName: record.stored_name, percent: 0 })
          await api.copyFile({
            sourcePath: srcPath,
            destDir,
            destFileName: record.stored_name,
            // Main refuses a copy outside this project's own folder, and a
            // source that did not come from the pick above (copyFileFence.cjs).
            projectId: record.project_id,
          })

          // ── Session 40: the still frame, AFTER the copy ──────────────────
          //
          // 🚨 A MANAGED FILE HAS NO `File` OBJECT. It arrives through
          // rabbit:pick-files → rabbit:copy-file, a path-to-path stream in the
          // main process, so the renderer never holds the bytes — which is why
          // this cannot reuse the cloud path's generate-from-memory step and
          // has to run once the file exists on disk.
          //
          // ⚠️ AND THIS DOES NOT GENERALISE TO CLOUD. Reading a file back to
          // make a thumbnail costs NOTHING here — it is a local disk read
          // through the loopback server. The same shape against a cloud body
          // means re-downloading the source: Petal egress on a `petal`
          // workspace, a presign round trip plus customer egress on an `s3`
          // one. That is the one expensive design §12.7b forbids, and it is why
          // the cloud arm generates from the copy already in memory.
          if (isVideoExtension(ext)) {
            const made = await ensureManagedVideoThumbnail({
              projectId,
              fileId: record.id,
              extension: ext,
            })
            if (made.ok) {
              // 'renderer' means ffmpeg was not there to do it, so this machine
              // has no professional-codec decoder. Recording it keeps the §5f
              // notice from pointing at a desktop app that would fail the
              // same way.
              if (made.via === 'renderer') setDesktopDecoder(false)
            } else if (made.reason === 'undecodable') {
              videoNotices.push({
                code: 'no_preview',
                message: 'Preview images aren\'t available for this format.',
              })
            }
          }
        }
      }

      setBatchNotice(summarizeBatch(videoNotices))
      onFileAdded?.()
    } catch (err) {
      setUploadError(err?.message || String(err))
    } finally {
      setCopying(false)
      setCopyProgress(null)
    }
  }, [ctx, assetId, shotId, sceneId, levelId, experienceId, recordFolderRel, project, projectId, taskTitle, taskId, onFileAdded])

  // ── Download: cloud (Session 27) ──
  // The managed path below opens an OS explorer window at the file's folder,
  // which only means anything when the file is on this machine. A cloud file
  // is a blob in a bucket, so this actually downloads it.
  // 🚨 SESSION 42 — THE SIGNED URL COMES FIRST, AND IT IS NOT AN OPTIMISATION.
  //
  // The Blob path below buffers the ENTIRE object into the renderer before a
  // byte reaches disk. Migration 0057 raised the upload ceiling from 50 MiB to
  // 50 GiB and left this untouched, so the product could accept files it could
  // never give back — a customer's 12 GB master would land, bill monthly, and
  // crash the tab on every attempt to retrieve it. Found by this session's
  // pre-deploy review; it was the one finding that could lose data.
  //
  // The signed URL hands the transfer to the browser's own download manager:
  // no memory ceiling, and it starts immediately instead of after a long,
  // silent buffer.
  //
  // ⚠️ NO `a.download` ON THIS BRANCH, DELIBERATELY. The attribute is IGNORED
  // for a cross-origin URL, and a signed Supabase URL always is one. The
  // filename and the attachment behaviour both ride on Content-Disposition,
  // which the adapter sets through createSignedUrl's `download` option —
  // setting the attribute here would look like it was doing the work and would
  // hide the fact that removing that option breaks the filename.
  //
  // The Blob path stays as the fallback for a provider that cannot sign (s3
  // today), so nothing that works now stops working.
  const handleCloudDownload = useCallback(async (file) => {
    if (!ctx?.downloadFile) return
    setUploadError(null)
    let url
    try {
      const signed = ctx.downloadUrl
        ? await ctx.downloadUrl(file, displayName(file))
        : null
      if (signed) {
        await startSignedDownload(signed)
        return
      }

      const blob = await ctx.downloadFile(file)
      url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = displayName(file)
      document.body.appendChild(a)
      a.click()
      a.remove()
    } catch (err) {
      setUploadError(err?.message || String(err))
    } finally {
      // Revoking synchronously can cancel the download in some browsers; a
      // tick after the click is enough and never leaks the object URL. Only the
      // Blob branch creates one.
      if (url) setTimeout(() => URL.revokeObjectURL(url), 10_000)
    }
  }, [ctx])

  // ── Download handler (managed) ──
  // S4c: the record's own folder_path (a shot's is SCENES/<scene>/<shot>/
  // once re-filed), the legacy category + slug for a record without one.
  const handleDownload = useCallback(async (file) => {
    const api = window.electronAPI?.rabbit
    if (!api) return
    // Open the file's folder in OS explorer
    const filePath = await projectDiskPath({ project, api, rel: recordFolderRel(file), leaf: file.stored_name })
    if (filePath) {
      await api.openInExplorer({ filePath })
    }
  }, [project, recordFolderRel])

  // ── Delete handler ──
  // W9 (B4): the question is the kit Dialog, not `window.confirm`. Asking and
  // doing are two steps now; what is asked and what is done are unchanged.
  const handleDelete = useCallback((file) => { if (canWriteRef.current) setDeleteTarget(file) }, [])
  const confirmDelete = useCallback(async () => {
    const file = deleteTarget
    if (!file || !canWriteRef.current) return
    setDeleting(true)
    try {
      // Cloud deletes are SOFT (0014) — deleteFile sets deleted_at and the
      // blob is deliberately left in place so a restore has something to
      // restore. Managed deletes go to the OS trash. The confirm copy differs
      // because the promise being made to the user differs.
      if (managed) await ctx.deleteManagedFile(file.id, false)
      else await ctx.deleteFile(file.id)
      onFileDeleted?.()
    } catch (err) {
      setUploadError(err?.message || String(err))
    } finally {
      setDeleting(false)
      setDeleteTarget(null)
    }
  }, [deleteTarget, ctx, managed, onFileDeleted])

  // ── Open folder in explorer ──
  // S4c: the entity's folder as the tree has it (entityFolderRel).
  const handleOpenFolder = useCallback(async () => {
    const api = window.electronAPI?.rabbit
    if (!api) return
    const folderPath = await projectDiskPath({ project, api, rel: entityFolderRel })
    if (folderPath) {
      await api.openInExplorer({ filePath: folderPath })
    }
  }, [project, entityFolderRel])

  // ── Notes editing ──
  const handleSaveNotes = useCallback(async (fileId) => {
    if (!canWriteRef.current) return
    try {
      await ctx.updateManagedFile(fileId, { notes: notesDraft })
      onFileUpdated?.()
    } catch (err) {
      console.error('Notes update failed:', err)
    }
    setEditingNotes(null)
  }, [ctx, notesDraft, onFileUpdated])

  // B4: one row of 28px controls on one baseline (R4-08, R4-16): the
  // section's name in the Label role, the kit's Add files (primary: white on
  // the signal fill, 5.2:1 — C6), and the kit Tabs for the two views (R4-07:
  // the same control the Tasks view and the Assets toolbar use).
  return (
    <div className="rb-fm-root">
      {/* Header bar */}
      <div className="rb-fm-head">
        <div className="rb-fm-title-group">
          <span className="rb-fm-title">
            Files ({assetFiles.length})
          </span>
          {/* Opening an OS explorer window only means anything when the file
              is on this machine. In cloud mode there is no folder to open, so
              the control is absent rather than present and inert. */}
          {managed && (
            <IconButton Icon={FolderOpen} size="sm" title="Open folder in explorer" onClick={handleOpenFolder} />
          )}
        </div>
        <div className="rb-fm-actions">
          {/* The cloud picker. Hidden input + a button, so the button can look
              identical in both modes. */}
          {!managed && (
            <input
              ref={cloudInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                handleAddCloudFiles(e.target.files)
                e.target.value = ''
              }}
            />
          )}
          <GatedAction allowed={canWrite} reason={writeReason}>
            <Button
              variant="primary"
              size="sm"
              Icon={Plus}
              loading={copying}
              loadingLabel={managed ? 'Copying…' : 'Uploading…'}
              onClick={() => (managed ? handleAddManagedFiles() : cloudInputRef.current?.click())}
            >
              Add files
            </Button>
          </GatedAction>
          <Tabs
            label="File view"
            panelId={panelId}
            items={[{ id: 'table', label: 'Table' }, { id: 'gallery', label: 'Gallery' }]}
            value={viewMode}
            onChange={setViewMode}
          />
        </div>
      </div>

      {/* 🚨 A refused upload used to reach console.error and nothing else, so
          "nothing happened" covered both an RLS refusal and a successful
          upload that produced no row. On this surface the common refusal is a
          real permission answer — a reviewer, or a project the user cannot
          write to — and it has to say so. */}
      {uploadError && (
        <Banner tone="danger" className="rb-fm-notice">{uploadError}</Banner>
      )}

      {/* ── Session 40 (§5f): ONE summary line per batch, never per file ────
          "Someone dragging in thirty clips would face thirty dialogs and learn
          to dismiss them without reading — which loses the one case that was a
          genuine failure." Informational styling, deliberately not the red the
          error banner above uses: nothing here failed. */}
      {batchNotice && (
        <Banner tone="info" className="rb-fm-notice"
          action={<IconButton Icon={X} size="sm" title="Dismiss" onClick={() => setBatchNotice(null)} />}>
          {batchNotice}
        </Banner>
      )}

      {/* ── Session 40 (§5f): the ONE case that is a real stop ──────────────
          Over the cap, so the upload genuinely fails and there is no result to
          show. A dialog is right here and wrong for the other two. One dialog
          for the whole batch, listing every refusal — not one per file. */}
      {refusedFiles?.length > 0 && (
        <Banner tone="danger" className="rb-fm-notice"
          action={<IconButton Icon={X} size="sm" title="Dismiss" onClick={() => setRefusedFiles(null)} />}>
          <span className="rb-fm-refused">
            {refusedFiles.map((m, i) => <span key={i}>{m}</span>)}
          </span>
        </Banner>
      )}

      {/* Copy progress bar */}
      {copyProgress && (
        <div className="rb-fm-progress">
          <div className="rb-fm-progress-line">
            <span className="rb-fm-progress-name">{copyProgress.fileName}</span>
            <span className="rb-fm-progress-pct">{copyProgress.percent}%</span>
          </div>
          <div className="rb-fm-progress-track">
            <div className="rb-fm-progress-fill" style={{ '--rb-fm-pct': `${copyProgress.percent}%` }} />
          </div>
        </div>
      )}

      {/* The one region the view Tabs switch. */}
      <div id={panelId} role="tabpanel" aria-label={viewMode === 'table' ? 'Table' : 'Gallery'} className="rb-fm-panel">

      {/* Empty state — the kit's (R4-13): sentence case, never uppercase. */}
      {assetFiles.length === 0 && !copying && (
        <EmptyState
          compact
          Icon={FolderOpen}
          title="No files yet"
          body={mediaOnServer ? SERVER_MEDIA_SENTENCE : 'Click “Add files” to get started.'}
          data-fm-empty={mediaOnServer ? 'server' : 'none'}
        />
      )}

      {/* Table view — the kit Table (R4-01, R4-06): the Label-step header on
          the raised paper, not 9px orange on a border-coloured fill; rows on
          paper with hairlines. 36px rows: the 32px preview tile sets them. */}
      {assetFiles.length > 0 && viewMode === 'table' && (
        <Table
          className="rb-fm-table"
          scrollClassName="rb-fm-scroll"
          head={(
            <Row>
              <Th width="var(--rb-fm-thumb)"><span className="sr-only">Preview</span></Th>
              <Th>Name</Th>
              <Th width="var(--rb-fm-version)">Version</Th>
              <Th width="var(--rb-fm-size)" numeric>Size</Th>
              <Th width="var(--rb-fm-date)">Date</Th>
              {/* Named for a screen reader and blank on screen, as every
                  other table's actions column (B4c review round two). */}
              <Th width="var(--rb-fm-acts)"><span className="sr-only">Actions</span></Th>
            </Row>
          )}
        >
            {assetFiles.map(f => {
              // 🚨 BOUND ONCE PER ROW, NOT DUPLICATED PER BRANCH. Writing the
              // element out in both arms of the video test would give this file
              // three FileThumbnail sites for two render surfaces — and the
              // wiring suite counts them, deliberately, because "the grid card
              // was forgotten" is exactly the shape S39 shipped. It must also
              // NOT become a component defined in render: a fresh component
              // TYPE every render remounts the subtree, throwing away
              // FileThumbnail's erroredSrc memory and reloading every tile.
              const tile = (
                <FileThumbnail
                  file={f}
                  size="small"
                  projectId={projectId}
                  thumbnailUrl={thumbUrls.get(f.thumbnail_url) || null}
                />
              )
              const name = displayName(f)
              return (
              <Row key={f.id}>
                <Td className="rb-fm-thumb-cell">
                  {/* §5d.2: on a video row the tile IS the play control. A
                      separate button would need its own column on a table that
                      is already tight, and the still frame is the obvious
                      affordance — it is a frame OF the thing it plays. */}
                  {isVideoRow(f) ? (
                    // Named by what it does: a title alone loses to the
                    // content, and a poster's alt (the file's name) would
                    // name it instead (B4c review round one).
                    <button
                      type="button"
                      onClick={() => setPreviewFile(f)}
                      title={`Play ${displayName(f)}`}
                      aria-label={`Play ${displayName(f)}`}
                      className="rb-fm-play"
                      data-playable="true"
                    >
                      {tile}
                    </button>
                  ) : tile}
                </Td>
                <Td>
                  <span className="rb-fm-name-stack">
                    <span className="rb-fm-name" title={name}>{name}</span>
                    {/* §5f: an inline note on the affected row. Does not block
                        anything and never has — the file uploaded fine. */}
                    {rowNotice(f) && (
                      <span className="rb-fm-row-notice" title={rowNotice(f).message}>
                        No preview for this format
                      </span>
                    )}
                    {/* Notes are a managed-record field. `files` has no notes
                        column, and inventing one for a field nobody has asked
                        for is how schema debt starts — so the editor is absent
                        in cloud rather than saving into nothing. */}
                    {!managed ? null : editingNotes === f.id ? (
                      <span className="rb-fm-notes-edit">
                        <input
                          autoFocus
                          type="text"
                          value={notesDraft}
                          onChange={(e) => setNotesDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleSaveNotes(f.id)
                            // B4: the note's Escape is the note's. Cancel it and
                            // MARK it handled (K4's mark), so the dialog this
                            // manager sits in stands down instead of closing on
                            // the same key. TaskDetailPopup's `markFilesEscape`
                            // did this from outside; it is gone.
                            if (e.key === 'Escape') { e.preventDefault(); setEditingNotes(null) }
                          }}
                          aria-label={`Notes for ${name}`}
                          className="rb-fm-notes-input"
                        />
                        <IconButton Icon={Check} size="sm" title="Save note" onClick={() => handleSaveNotes(f.id)} />
                        <IconButton Icon={X} size="sm" title="Cancel note" onClick={() => setEditingNotes(null)} />
                      </span>
                    ) : (
                      <GatedAction allowed={canWrite} reason={writeReason}>
                        <button
                          type="button"
                          onClick={() => { setEditingNotes(f.id); setNotesDraft(f.notes || '') }}
                          className="rb-fm-notes"
                          data-empty={f.notes ? undefined : 'true'}
                        >
                          {f.notes || 'Add notes…'}
                        </button>
                      </GatedAction>
                    )}
                  </span>
                </Td>
                <Td>
                  {/* Versioning belongs to the managed store, which mints a
                      stored_name per version. A cloud row has no version, and
                      printing "v001" on every one of them would be a confident
                      lie about a feature that is not there. */}
                  {(f.version_label || managed)
                    ? <Badge>{f.version_label || 'v001'}</Badge>
                    : <span className="rb-fm-none">—</span>}
                </Td>
                <Td numeric className="rb-fm-size">{formatBytes(f.size_bytes)}</Td>
                <Td className="rb-fm-date">{formatDate(f.uploaded_at)}</Td>
                <Td className="rb-fm-acts-cell">
                  <span className="rb-fm-acts">
                    <IconButton
                      Icon={Download}
                      size="sm"
                      title={managed ? `Show ${name} in explorer` : `Download ${name}`}
                      onClick={() => (managed ? handleDownload(f) : handleCloudDownload(f))}
                    />
                    {mode === 'full' && (
                      <GatedAction allowed={canWrite} reason={writeReason}>
                        <IconButton Icon={Trash2} size="sm" danger title={`Delete ${name}`} onClick={() => handleDelete(f)} />
                      </GatedAction>
                    )}
                  </span>
                </Td>
              </Row>
              )
            })}
        </Table>
      )}

      {/* Gallery view */}
      {/* Gallery view — cards on the raised paper, the tile in the paper
          well, one hairline; the version the kit Badge (R4-29: `#44403c` is a
          hairline, never a fill). */}
      {assetFiles.length > 0 && viewMode === 'gallery' && (
        <div className="rb-fm-gallery" data-file-view="gallery">
          {assetFiles.map(f => (
            <div key={f.id} className="rb-fm-card">
              <div className="rb-fm-card-media">
                {/* §5d.2, same rule as the table: on a video card the still
                    frame is the play control. On any other card it is inert
                    and named for its file (B4c: a picture tile left it with
                    no name at all). The name is an aria-label, the title's
                    words: a title loses to the content, so a poster's alt
                    or the extension label ("PDF") named it instead. */}
                <button
                  type="button"
                  onClick={isVideoRow(f) ? () => setPreviewFile(f) : undefined}
                  disabled={!isVideoRow(f)}
                  title={isVideoRow(f) ? `Play ${displayName(f)}` : displayName(f)}
                  aria-label={isVideoRow(f) ? `Play ${displayName(f)}` : displayName(f)}
                  className="rb-fm-play"
                  data-playable={isVideoRow(f) ? 'true' : undefined}
                >
                  <FileThumbnail
                    file={f}
                    size="large"
                    projectId={projectId}
                    thumbnailUrl={thumbUrls.get(f.thumbnail_url) || null}
                  />
                </button>
              </div>
              <div className="rb-fm-card-body">
                <span className="rb-fm-name" title={displayName(f)}>{displayName(f)}</span>
                {/* §5f: the same inline note on the gallery card. */}
                {rowNotice(f) && (
                  <span className="rb-fm-row-notice" title={rowNotice(f).message}>
                    No preview for this format
                  </span>
                )}
                <div className="rb-fm-card-meta">
                  {(f.version_label || managed)
                    ? <Badge>{f.version_label || 'v001'}</Badge>
                    : <span className="rb-fm-none">—</span>}
                  <span className="rb-fm-figure">{formatBytes(f.size_bytes)}</span>
                </div>
              </div>
              <div className="rb-fm-card-foot">
                <IconButton
                  Icon={Download}
                  size="sm"
                  title={managed ? `Show ${displayName(f)} in explorer` : `Download ${displayName(f)}`}
                  onClick={() => (managed ? handleDownload(f) : handleCloudDownload(f))}
                />
                {mode === 'full' && (
                  <GatedAction allowed={canWrite} reason={writeReason}>
                    <IconButton Icon={Trash2} size="sm" danger title={`Delete ${displayName(f)}`} onClick={() => handleDelete(f)} />
                  </GatedAction>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      </div>

      {/* ── Session 40 (§5d.2): the player ──────────────────────────────────
          Mounted only while a file is selected, so no <video> element and no
          decoder pipeline exists until someone asks for one. `handleDownload`
          is the external-open path because it is the ONE place that knows how
          to turn a managed record into a real disk path. */}
      {previewFile && (
        <VideoPreview
          // 🚨 KEYED ON THE FILE. Without this, opening a clip that fails, then
          // opening a different one, reuses the same component instance — and
          // `remints` is a useRef, so the second clip arrives with its re-mint
          // budget already spent and gets no retry on an expired URL. A key is
          // the fix rather than resetting the ref, because handleError calls
          // load() and a reset inside load() would make the retry loop forever.
          key={previewFile.id}
          file={previewFile}
          projectId={projectId}
          managed={managed}
          onClose={() => setPreviewFile(null)}
          onOpenExternally={managed ? () => handleDownload(previewFile) : undefined}
        />
      )}

      {/* W9 (B4): the delete question, on the kit Dialog. 🚨 PORTALLED: the
          kit Dialog does not portal, and this manager is drawn INSIDE other
          popups — the asset popup and the scene popup centre themselves with
          `transform`, which makes a `position: fixed` child lay out inside
          their box, not the window's. A sibling of the host is the usual
          answer (B3c); a component nested in three different hosts cannot
          reach one, so it renders into <body>. React events still bubble
          through the tree it was written in. */}
      {deleteTarget && createPortal(
        <Dialog
          width="confirm"
          title="Delete file"
          onClose={() => setDeleteTarget(null)}
          busy={deleting}
          footer={(
            <>
              <Button autoFocus onClick={() => setDeleteTarget(null)} disabled={deleting}>Cancel</Button>
              <Button variant="danger" onClick={confirmDelete} loading={deleting} loadingLabel="Deleting…">Delete</Button>
            </>
          )}
        >
          <p className="rb-fm-confirm">
            {managed
              ? `Delete "${displayName(deleteTarget)}"? This will move the file to trash.`
              : deleteTarget.storage_provider === 'network_share'
                ? `Delete "${displayName(deleteTarget)}"? It moves to the company server's bin for 30 days.`
                : deleteTarget.storage_provider === 'local_server'
                  ? `Delete "${displayName(deleteTarget)}"? It stays in this project's trash for 30 days.`
                  : `Delete "${displayName(deleteTarget)}"? It can be restored by an admin.`}
          </p>
        </Dialog>,
        document.body,
      )}
    </div>
  )
}

// The MIME type guesser lives in mimeTypes.js since S4c (the create forms'
// files are typed by the same map).
