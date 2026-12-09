// ============================================================
// Projects — detail panel (single project, read+write)
// ============================================================
//
// ── UI overhaul C1 ───────────────────────────────────────────────────────────
//
// Restyled through TOKENS AND KIT COMPONENTS ONLY. Track C carries +45 lines on
// this file unmerged (plan Q13), so the JSX keeps its shape — same sections in
// the same order, same two-column form, same fields, same drop zone, same
// read-only folder tree, same delete — and the later track merge conflicts on
// lines rather than on structure.
//
// The local `L` token object is gone (F-R01: every page on this surface
// defined its own, which is the mechanism underneath two thirds of the
// findings). What it held and what replaced it:
//
//   L.label     13px 700 UPPER 0.05em — the SAME typographic object this file
//               used for its BUTTONS at :114 (F-R17). Field labels are the
//               11px Label role now; buttons are 14px sentence case 600.
//   L.input     `rgba(120,70,30,0.55)` with `#fde8d0`, recorded as failing at
//               3.38:1 in lightSurface.js's own header, at 15px in MONO. One
//               kit Input, Body 14px sans (F-R08, F-R18).
//   L.select    the same, plus an inline `color` ternary that made the
//               extracted state rule unwinnable until it moved (commit 1).
//   L.section   16px 700 UPPER — SectionTitle, sentence case, hairline above.
//   L.divider   a 2px translucent brown rule at a symmetric 28px margin, which
//               at 11–13px type reads as a smudge rather than a line. One 1px
//               hairline, 32px above and 24px below (F-R25).
//
// Four more, each from its own finding:
//
//  · THE DETAIL VIEW HAS A PRIMARY ACTION NOW. Back, Open in RABBIT and Delete
//    Project were the same button at the same size — 8px 16px, 13px, 700,
//    uppercase — so the view technically had none, and Delete sat at the
//    bottom after a divider identical to every other divider on the page.
//    Back is a ghost with its chevron, Open in RABBIT is the secondary, and
//    Delete is a bounded region with a Label eyebrow so the eye stops counting
//    it among the navigation (F-R28). `#44403c`/`#fb923c`, a fourth button
//    colourway used exactly once, is retired with it.
//
//  · THE DROP ZONE STOPS MOVING THE PAGE. `transition: all 0.15s` sat on a
//    container whose padding AND margin were both conditional on `fileCount`,
//    so the first successful upload — the moment the feature proves it worked
//    — animated two layout properties and shifted everything below it by 28px.
//    Named properties, one padding and one 16px icon for both states, so the
//    jump does not exist to be animated (F-R30).
//
//  · THE FOLDER TREE STOPS DE-EMPHASISING WITH OPACITY. `opacity: 0.85` on a
//    coloured ground is a blend toward the ground — the grey-on-orange
//    mechanism the rule bans, arrived at by another route — and `#5c3415` was
//    a sixth brown ink on a surface meant to have one. Weight carries the
//    root; the indent stays, because the review's own note is that it is the
//    one thing there that works (F-R31).
//
//  · THE FILES TABLE FOLLOWS THE PAGE. `ProjectFilesTable` belongs to lane B
//    (plan §6.5) and is NOT edited here; it already ships a `variant` prop, so
//    the page asks it for `dark` instead of `warm`. Lane B converges its
//    internals on the values in this session's hand-off.
// ============================================================

import { useState, useRef } from 'react'
import {
  ChevronLeft, Rabbit as RabbitIcon, Upload, Trash2,
  Calendar, DollarSign, User, Film, Sparkles, FolderOpen, NotebookPen,
} from 'lucide-react'
import ProjectFilesTable from '../../tools/rabbit_v0.1.0/components/ProjectFilesTable'
import { useTeamMembers } from '../TeamMembers/useTeamMembers'
import {
  Banner, Button, Field, Input, SectionTitle, Select, TextArea, Toolbar,
} from '../../ui'
import '../Resources/resources.css'
// The client, stage and deal (src/pipeline/deal/): the cloud's, drawn by the Pipeline's own parts.
import { ClientField } from '../../pipeline/deal/ClientField'
import { ProjectCommercialFields } from '../../pipeline/deal/ProjectCommercialFields'

const CURRENCY_OPTIONS = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY']

const STATUS_OPTIONS = [
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
]

/* ── helpers ──────────────────────────────────────────────── */

function fmtDate(d) {
  if (!d) return null
  try {
    return new Date(d).toLocaleDateString(undefined, {
      month: 'short', day: 'numeric', year: 'numeric',
    })
  } catch { return null }
}

/* ── main component ───────────────────────────────────────── */

export default function ProjectDetailPanel({
  project,
  onBack,
  onUpdate,
  onOpenInRabbit,
  // The assistant's track, build 5: opens the project's notes panel; absent
  // where notes cannot be kept (the page decides: signed in, on the cloud).
  onOpenNotes = null,
  onDelete,
  deleteConfirm,
  onRequestDelete,
  onCancelDelete,
  allFiles,
  folders = [],
  filesBusy = false,
  onFileUpdate,
  onFileDelete,
  onFileUpload,
  // C3. Drive is read-only (adapterSupportsWrites is false for it), so the
  // drop zone would only ever produce a thrown sentence — it says so instead.
  canUpload = true,
  // MO1: whether the caller may choose the producer (project.roster.manage).
  canManageTeam = true,
  // C3, §6 #31 trap (g). TRUE in cloud mode, where deleteFile is 0014's soft
  // delete: the row keeps deleted_at, the blob stays, and the space is held
  // for 30 days. FALSE on Local Server, where the same button unlinks the
  // body immediately and certificates it as 'purged'. The copy below is the
  // only place a person is told which one they are about to do.
  //
  // 🚨 THREE STATES, NOT TWO — review round 2. Round 1 defaulted this to
  // `false` on a "never worse than the truth" argument, which held on the
  // destructiveness axis and failed on the accuracy one: the false branch
  // NAMES A BACKEND ("there is no trash in Local Server mode"), so a renderer
  // that forgot the prop on a cloud surface would tell a Supabase user they
  // were in Local Server mode AND that a restorable, quota-holding soft delete
  // was permanent. A default cannot know which backend it is on, so it says
  // nothing: null means "do not make a claim about deletion", and each renderer
  // that knows passes true or false.
  deletesAreSoft = null,
  saveError,
  storageWarning,
  // The cloud: the Client pill, the stage and the deal in place of the free
  // text and the Budget amount, which is money (drawn only for `money`'s
  // audience: an admin, or this project's manager; useMoneyAccess).
  cloudDeal = false,
  money = { ready: false, allowed: false },
}) {
  const tm = useTeamMembers()
  const [isDragging, setIsDragging] = useState(false)
  const inputRef = useRef(null)

  const handleDrop = (e) => {
    e.preventDefault()
    setIsDragging(false)
    if (!canUpload) return
    if (e.dataTransfer.files.length > 0) onFileUpload?.(e.dataTransfer.files)
  }

  const fileCount = (allFiles || []).length
  const imageCount = (allFiles || []).filter(f => f.is_image).length
  const docCount = fileCount - imageCount

  const memberOptions = (tm.members || []).map(m => ({ value: m.id, label: m.name }))
  const clientInput = (
    <Input
      value={project.client_name || ''}
      onChange={(v) => onUpdate({ client_name: v })}
      placeholder="Client name"
    />
  )

  return (
    <div className="rs-page">
      {/* ── Navigation ──────────────────────────────────────
          One primary per region, and this region's is "go back to the list" —
          which is navigation, so it is the GHOST, and the region's filled
          primary is none. Three equal-weight buttons meant the view had no
          primary at all (F-R28). */}
      <Toolbar
        right={(
          <div className="pj-meta">
            {project.created_at && (
              <span>Created <span className="pj-meta-value">{fmtDate(project.created_at)}</span></span>
            )}
            {project.updated_at && (
              <span>Updated <span className="pj-meta-value">{fmtDate(project.updated_at)}</span></span>
            )}
          </div>
        )}
      >
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ChevronLeft aria-hidden="true" /> Back to projects
        </Button>
        {onOpenInRabbit && (
          <Button size="sm" onClick={onOpenInRabbit} title="Open this project in R.A.B.B.I.T.">
            <RabbitIcon aria-hidden="true" /> Open in R.A.B.B.I.T.
          </Button>
        )}
        {onOpenNotes && (
          <Button variant="secondary" size="sm" onClick={onOpenNotes}>
            <NotebookPen aria-hidden="true" /> Notes
          </Button>
        )}
      </Toolbar>

      <div className="rs-body pj-scroll">
        {saveError && <Banner tone="danger">{saveError}</Banner>}
        {storageWarning && (
          <Banner tone="warning">
            Storage usage is high. Consider removing unused files to free up space.
          </Banner>
        )}

        {/* ── Project details ──────────────────────────── */}
        <SectionTitle rule={false}>Project details</SectionTitle>

        <div className="pj-form">
          {/* ── Left column ── */}
          <div className="pj-form-col">
            <Field label="Title">
              <Input value={project.title || ''} onChange={(v) => onUpdate({ title: v })} />
            </Field>

            <Field label="Description">
              <TextArea
                value={project.description || ''}
                onChange={(v) => onUpdate({ description: v })}
                rows={3}
                placeholder="Brief description of the project"
              />
            </Field>

            <Field label={<><Film aria-hidden="true" /> Director</>}>
              <Select
                value={project.director_id || ''}
                onChange={(v) => onUpdate({ director_id: v })}
                placeholder="Select director"
                options={memberOptions}
              />
            </Field>

            {/* MO1 (R11, SEC-6): choosing the producer seats a manager, so only
                someone who manages this project's team may (0107 refuses the rest). */}
            <Field
              label={<><Sparkles aria-hidden="true" /> Producer</>}
              hint={canManageTeam ? undefined : "Only someone who manages this project's team can choose its producer."}
            >
              <Select
                value={project.producer_id || ''}
                onChange={(v) => onUpdate({ producer_id: v })}
                placeholder="Select producer"
                options={memberOptions}
                disabled={!canManageTeam}
              />
            </Field>
          </div>

          {/* ── Right column ── */}
          <div className="pj-form-col">
            <Field label="Status">
              <Select
                className="pl-status"
                data-status={project.status || 'active'}
                value={project.status || 'active'}
                onChange={(v) => onUpdate({ status: v ?? 'active' })}
                options={STATUS_OPTIONS}
              />
            </Field>

            {/* 🚨 A `Field` renders a <label>, and a label names its FIRST
                labelable descendant — so one Field around two inputs is a
                visible word that names nothing, and the old sub-labels
                ("Start", "End") would have gone with it. Each control gets its
                own Field; the group keeps its heading. */}
            <div className="pj-group">
              <span className="pj-group-label"><Calendar aria-hidden="true" /> Dates</span>
              <div className="pj-pair">
                <Field label="Start">
                  <Input
                    type="date"
                    value={project.startDate || project.start_date || ''}
                    onChange={(v) => onUpdate({ startDate: v, start_date: v })}
                  />
                </Field>
                <Field label="End">
                  <Input
                    type="date"
                    value={project.endDate || project.end_date || ''}
                    onChange={(v) => onUpdate({ endDate: v, end_date: v })}
                  />
                </Field>
              </div>
            </div>

            <Field label={<><User aria-hidden="true" /> Client</>}>
              {cloudDeal ? (
                <ClientField projectId={project.id} money={money} fallback={clientInput} />
              ) : clientInput}
            </Field>

            {/* On the cloud the amount is the deal's Bid budget (below), and the
                group is money: drawn only for the money audience. */}
            {(!cloudDeal || (money.ready && money.allowed)) && (
            <div className="pj-group">
              <span className="pj-group-label"><DollarSign aria-hidden="true" /> Budget</span>
              <div className="pj-budget">
                {!cloudDeal && (
                <Field label="Amount">
                  <Input
                    type="number"
                    value={project.budget_total ?? ''}
                    onChange={(v) => onUpdate({ budget_total: v ? Number(v) : null })}
                    placeholder="0.00"
                  />
                </Field>
                )}
                <Field label="Currency">
                  <Select
                    value={project.budget_currency || 'USD'}
                    onChange={(v) => onUpdate({ budget_currency: v ?? 'USD' })}
                    options={CURRENCY_OPTIONS}
                  />
                </Field>
              </div>
            </div>
            )}
          </div>
        </div>

        {cloudDeal && (
          <div className="pj-section">
            <SectionTitle>Pipeline</SectionTitle>
            <ProjectCommercialFields projectId={project.id} money={money} currency={project.budget_currency || 'USD'} />
          </div>
        )}

        {/* Folder location */}
        {project.folder_root && (
          <div className="pj-section">
            {/* Not a Field: a <div> is not labelable, so a <label> around it
                names nothing. It is a read-only readout with a heading. */}
            <div className="pj-group">
              <span className="pj-group-label"><FolderOpen aria-hidden="true" /> Project folder</span>
              <div className="pj-path">{project.folder_root}</div>
            </div>
          </div>
        )}

        {/* ── Project files ───────────────────────────── */}
        <div className="pj-section">
          <SectionTitle
            description={
              'Upload documents, images, and media. Mark core project files with the '
              + 'checkbox — D.O.G. treats those as the sources that define the project '
              + 'and everything else as reference.'
              // C3, §6 #31 trap (g): which kind of delete this backend does. The
              // null default makes no claim, so a renderer that forgot the prop
              // cannot tell a Supabase user they are in Local Server mode.
              + (deletesAreSoft === true
                ? ' Deleting moves a file to the trash and keeps it for 30 days; it holds storage until then.'
                : deletesAreSoft === false
                  ? ' Deleting moves the file to this project\'s trash on this computer. It stays there, and holds its space, for 30 days after the project next opens.'
                  : '')
            }
            actions={fileCount > 0 ? (
              <span className="rs-count">
                {fileCount} file{fileCount !== 1 ? 's' : ''}
                {imageCount > 0 && docCount > 0
                  ? ` · ${docCount} doc${docCount !== 1 ? 's' : ''}, ${imageCount} media`
                  : imageCount > 0
                    ? ` · ${imageCount} media`
                    : docCount > 0
                      ? ` · ${docCount} doc${docCount !== 1 ? 's' : ''}`
                      : ''
                }
              </span>
            ) : null}
          >
            Project files
          </SectionTitle>

          {/* Drop zone — one padding and one icon size for both states, so the
              first upload does not shift the page under the pointer.
              C3: on a read-only backend (Drive) it is a disabled button that
              says so — `canUpload` — rather than a click that ends in a thrown
              `readOnly('uploadFile')` sentence. */}
          <button
            type="button"
            className="pj-drop"
            data-dragging={isDragging || undefined}
            disabled={!canUpload}
            onDrop={handleDrop}
            onDragOver={(e) => { e.preventDefault(); if (canUpload) setIsDragging(true) }}
            onDragLeave={() => setIsDragging(false)}
            onClick={() => { if (canUpload) inputRef.current?.click() }}
          >
            <Upload className="pj-drop-icon" aria-hidden="true" />
            <span className="pj-drop-text">
              {!canUpload
                ? 'This backend is read-only — files cannot be uploaded to it'
                : filesBusy
                  ? 'Uploading…'
                  : isDragging ? 'Drop to upload' : 'Drop files here or click to browse'}
            </span>
          </button>
          <input
            ref={inputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files.length > 0) onFileUpload?.(e.target.files)
              e.target.value = ''
            }}
          />

          {/* Files table — lane B4's file (plan §5 item 5). Since B4 it has
              one language, the dark one this page is on, so there is no
              surface to pass. */}
          {fileCount > 0 && (
            <ProjectFilesTable
              files={allFiles}
              onUpdate={onFileUpdate}
              onDelete={onFileDelete}
              // 🚨 C3 review round 2, §6 #31 trap (f) at the surface the drop
              // zone already guarded. `canUpload` disabled the drop zone and
              // left the Core checkbox, the Kind select, the Description cell
              // and Delete fully live on a read-only backend — where every one
              // of them ends in a thrown `readOnly(...)` stub. One backend, one
              // answer.
              readOnly={!canUpload}
              maxHeight={380}
            />
          )}
        </div>

        {/* ── Project folder (Session 27) ───────────────────── */}
        {/*
            Audrey, 2026-08-03: "these details of the project should also be
            seen in the project page in the resources section of wilson."

            The tree is the same one R.A.B.B.I.T. files things into, read from
            the backend the company chose. It is READ-ONLY here on purpose:
            folders follow their entities (renaming a scene moves its folder),
            so an editable tree on this page would be a second way to name the
            same thing.
        */}
        <div className="pj-section">
          <SectionTitle
            actions={folders.length > 0 ? (
              <span className="rs-count">{folders.length} folder{folders.length !== 1 ? 's' : ''}</span>
            ) : null}
          >
            Project folder
          </SectionTitle>

          {folders.length === 0 ? (
            <p className="rs-lede">
              No folder structure yet. It is created the first time this project
              is opened in R.A.B.B.I.T., or when its first asset or scene is added.
            </p>
          ) : (
            <>
              <p className="rs-lede">
                {/* Said plainly, because the alternative is someone editing the
                    file and expecting WILSON to notice. */}
                <code>PROJECT.json</code>{' '}
                sits at the top of this folder and describes the project — its
                settings, this folder list and who is on it. WILSON writes it;
                editing it by hand changes nothing.
              </p>
              <div className="pj-tree">
                {[...folders]
                  .sort((a, b) => (a.path || '').localeCompare(b.path || ''))
                  .map(f => (
                    <div
                      key={f.id || f.path}
                      className="pj-tree-row"
                      data-kind={f.kind}
                      style={{
                        // One step of indent per path segment, so the shape of
                        // the tree is visible without drawing one.
                        paddingLeft: ((f.path || '').split('/').filter(Boolean).length) * 16,
                      }}
                    >
                      {f.kind === 'root' ? (f.slug || '(project root)') : f.slug}
                      {f.label && f.label !== f.slug && (
                        <span className="pj-tree-label">  {f.label}</span>
                      )}
                    </div>
                  ))}
              </div>
            </>
          )}
        </div>

        {/* ── Danger zone (null onRequestDelete hides it — permission-gated) ──
            Bounded, with its own eyebrow and a heavier gap above than any
            other section, so Delete stops being counted among the navigation
            (F-R28). The control, the confirmation and the two outcomes are
            exactly what they were. */}
        {(deleteConfirm || onRequestDelete) && (
          <div className="pj-danger">
            <span className="pj-danger-eyebrow">Danger zone</span>
            {deleteConfirm ? (
              <>
                <span className="pj-danger-question">Delete this project? This cannot be undone.</span>
                <Button variant="danger" size="sm" onClick={onDelete}>Delete project</Button>
                <Button variant="ghost" size="sm" onClick={onCancelDelete}>Cancel</Button>
              </>
            ) : (
              <Button variant="ghost" size="sm" onClick={onRequestDelete}>
                <Trash2 aria-hidden="true" /> Delete project
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
