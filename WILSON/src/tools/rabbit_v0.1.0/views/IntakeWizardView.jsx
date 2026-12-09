// ============================================================
// RABBIT — IntakeWizardView
// ============================================================
//
// Multi-step wizard that turns a pile of source documents into
// a structured project breakdown via runIngestion(). The flow:
//
//   prepare → run → review
//
// `prepare` consolidates what were originally three separate steps (upload,
// classify, core-definer). Session 17 deleted the three superseded step
// components — IntakePrepare.jsx is the whole of step 1 now.
//
// "New Project" opens a form page (not auto-create) so the user
// can fill in fields and confirm before anything is created.

import { useState, useCallback, useRef } from 'react'
import {
  Folder, Plus, Upload, X, DollarSign, UserCircle, FileText, Paperclip, File as FileIcon,
} from 'lucide-react'
import { useRabbit } from '../state/RabbitProvider'
import '../rabbitShell.css'
import { Toolbar } from '../../../ui/Toolbar'
import { Button } from '../../../ui/Button'
import { Dialog } from '../../../ui/Dialog'
import { useTeamMembers } from '../../../components/TeamMembers/useTeamMembers'
import { AGENCY_DEFAULT_PCT } from '../../../components/Budget/budgetMath'
import { usePipelineData } from '../../../pipeline/data/PipelineDataContext'
import { wordsOf } from '../../../pipeline/data/errors'
import { useToast } from '../../../ui/Toast'
import { useHeldOffline } from '../../../cloud/auth/heldSession'
import { offlineSentence } from '../../../cloud/ConnectionLostBanner'
import { PERSONA_LIST } from '../intake/personas'
import { loadRabbitSettings, DEFAULT_PROJECT_TYPE_TEMPLATES } from './TimelineView'
import IntakePrepare, { DEFAULT_GENERATION_OPTIONS } from './intake/IntakePrepare'
import IntakeProgress from './intake/IntakeProgress'
import IntakeReview from './intake/IntakeReview'

const STEPS = [
  { id: 'prepare', label: 'Prepare' },
  { id: 'run',     label: 'Run'     },
  { id: 'review',  label: 'Review'  },
]

const TYPE_OPTIONS     = ['commercial', 'film', 'series', 'music_video', 'branded_content', 'social', 'animation', 'documentary', 'video_game', 'interactive_experience', 'experiential_activation', 'other']
const TIER_OPTIONS     = ['micro', 'small', 'mid', 'large', 'enterprise']
const CURRENCY_OPTIONS = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY']

function fmt(s) { return (s || '').replace(/_/g, ' ') }

export default function IntakeWizardView() {
  const ctx = useRabbit()
  const activeProjectId = ctx?.activeProjectId
  const project = ctx?.project
  const createProject = ctx?.createProject
  const setActiveProject = ctx?.setActiveProject
  // S2 (RECONNECT_DESIGN.md §11.8): a sign-in held at an offline launch, on the cloud adapter.
  const heldOffline = useHeldOffline() && ctx?.adapterMode === 'supabase'

  const [step, setStep] = useState('prepare')
  const [files, setFiles] = useState([])
  const [enabledPersonas, setEnabledPersonas] = useState(
    PERSONA_LIST.filter(p => p.defaultEnabled).map(p => p.id)
  )
  const [generationOptions, setGenerationOptions] = useState({ ...DEFAULT_GENERATION_OPTIONS })
  const [overwriteConfirmed, setOverwriteConfirmed] = useState(false)
  const [runResult, setRunResult] = useState(null)
  const [showNewProjectForm, setShowNewProjectForm] = useState(false)

  const phases = ctx?.phases || []
  const assets = ctx?.assets || []
  const tasks  = ctx?.tasks  || []
  const existingDataCounts = (phases.length > 0 || assets.length > 0 || tasks.length > 0)
    ? { phases: phases.length, assets: assets.length, tasks: tasks.length }
    : null

  function resetWizard() {
    setStep('prepare')
    setFiles([])
    setRunResult(null)
    setOverwriteConfirmed(false)
    setEnabledPersonas(PERSONA_LIST.filter(p => p.defaultEnabled).map(p => p.id))
    setGenerationOptions({ ...DEFAULT_GENERATION_OPTIONS })
  }

  const handleProjectCreated = useCallback((id) => {
    setActiveProject?.(id)
    setShowNewProjectForm(false)
    resetWizard()
  }, [setActiveProject])

  // No project? Show gate with new-project option
  if (!activeProjectId) {
    // S2: offline there is nothing to create a project in — the sentence alone.
    if (heldOffline) return <NoProjectGate offline />
    if (showNewProjectForm) {
      return <NewProjectForm createProject={createProject} cloud={ctx?.adapterMode === 'supabase'} onCreated={handleProjectCreated} onCancel={() => setShowNewProjectForm(false)} />
    }
    return <NoProjectGate onNewProject={() => setShowNewProjectForm(true)} />
  }

  // New project form overlay (when a project already exists but user wants a new one)
  if (showNewProjectForm) {
    return <NewProjectForm createProject={createProject} cloud={ctx?.adapterMode === 'supabase'} onCreated={handleProjectCreated} onCancel={() => setShowNewProjectForm(false)} />
  }

  return (
    <div className="h-full flex flex-col" style={{ backgroundColor: 'var(--color-paper)' }}>
      {/* Step indicator */}
      <StepIndicator step={step} />

      <div className="flex-1 overflow-hidden">
        {step === 'prepare' && (
          <IntakePrepare
            files={files}
            onChange={setFiles}
            enabledPersonas={enabledPersonas}
            onPersonasChange={setEnabledPersonas}
            generationOptions={generationOptions}
            onNewProject={() => setShowNewProjectForm(true)}
            onGenerationOptionsChange={setGenerationOptions}
            existingDataCounts={existingDataCounts}
            overwriteConfirmed={overwriteConfirmed}
            onOverwriteConfirmedChange={setOverwriteConfirmed}
            scenesEnabled={project?.scenes_enabled}
            onRun={() => setStep('run')}
          />
        )}
        {step === 'run' && (
            <IntakeProgress
              projectId={activeProjectId}
              files={files.filter(f => f.is_core_definer)}
              personas={enabledPersonas}
              onComplete={(result) => {
                // Filter result based on generation options
                if (result?.breakdown) {
                  if (!generationOptions.generate_timeline) result.breakdown.phases = []
                  if (!generationOptions.generate_assets) result.breakdown.assets = []
                  if (!generationOptions.generate_tasks) result.breakdown.tasks = []
                }
                setRunResult(result)
                setStep('review')
              }}
              onBack={() => setStep('prepare')}
            />
        )}
        {step === 'review' && (
          <IntakeReview
            result={runResult}
            onBack={() => setStep('prepare')}
            onSaved={resetWizard}
            onDiscarded={resetWizard}
          />
        )}
      </div>
    </div>
  )
}


// ─── New Project Form ───
// Exported for its render test (rabbitBudgetRender.test.jsx: the agency
// fee's one default, F2).
// On the cloud the typed total is the deal's Bid budget (money, kept off the
// project row): written to the new project's deal once it exists.
export const BID_BUDGET_NOT_SAVED = (title) => `${title} was made, but its bid budget was not saved. Type it in the project's Pipeline card.`
export function NewProjectForm({ createProject, onCreated, onCancel, cloud = false }) {
  const tm = useTeamMembers()
  const pipelineData = usePipelineData()
  // A typed amount never vanishes silently: the project is made and the form
  // closes, so a bid budget the deal did not take is said in the app's toast.
  const toast = useToast()
  const [draft, setDraft] = useState({
    title: '',
    client_name: '',
    project_code: '',
    description: '',
    project_type: '',
    project_tier: '',
    start_date: '',
    end_date: '',
    director_id: '',
    producer_id: '',
    budget_currency: 'USD',
    budget_total: '',
    budget_margin_pct: '',
    budget_contingency_pct: '',
    budget_agency_enabled: false,
    budget_agency_pct: '',
    notes: '',
  })
  const [files, setFiles] = useState([])
  const fileInputRef = useRef(null)
  const [creating, setCreating] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)

  function patch(field, value) { setDraft(d => ({ ...d, [field]: value })) }

  function handleReviewAndConfirm() {
    if (!draft.title.trim()) return
    setShowConfirm(true)
  }

  async function handleConfirmCreate() {
    if (creating) return
    setCreating(true)
    try {
      // Build payload
      const payload = { title: draft.title.trim() }
      if (draft.client_name.trim()) payload.client_name = draft.client_name.trim()
      if (draft.project_code.trim()) payload.project_code = draft.project_code.trim()
      if (draft.description.trim()) payload.description = draft.description.trim()
      if (draft.project_type) payload.project_type = draft.project_type
      if (draft.project_tier) payload.project_tier = draft.project_tier
      if (draft.start_date) payload.start_date = draft.start_date
      if (draft.end_date) payload.end_date = draft.end_date
      if (draft.director_id) payload.director_id = draft.director_id
      if (draft.producer_id) payload.producer_id = draft.producer_id
      if (draft.budget_currency) payload.budget_currency = draft.budget_currency
      if (draft.budget_total && !cloud) payload.budget_total = Number(draft.budget_total) || 0
      if (draft.budget_margin_pct) payload.budget_margin_pct = Number(draft.budget_margin_pct) || 0
      if (draft.budget_contingency_pct) payload.budget_contingency_pct = Number(draft.budget_contingency_pct) || 0
      payload.budget_agency_enabled = draft.budget_agency_enabled
      // The fee ticked with nothing typed is the one default, written (her
      // answer to walkthrough 91's F2 Q1): left out, the cloud stores 0.
      if (draft.budget_agency_pct) payload.budget_agency_pct = Number(draft.budget_agency_pct) || 0
      else if (draft.budget_agency_enabled) payload.budget_agency_pct = AGENCY_DEFAULT_PCT
      if (draft.notes.trim()) payload.notes = draft.notes.trim()
      if (files.length > 0) payload.files = files
      payload.status = 'draft'

      // Apply database toggle defaults from type template
      if (draft.project_type) {
        const settings = loadRabbitSettings()
        const tpl = settings.projectTypeTemplates?.[draft.project_type] || DEFAULT_PROJECT_TYPE_TEMPLATES[draft.project_type]
        if (tpl) {
          if (tpl.scenes_enabled !== undefined) payload.scenes_enabled = tpl.scenes_enabled
          if (tpl.levels_enabled !== undefined) payload.levels_enabled = tpl.levels_enabled
          if (tpl.experiences_enabled !== undefined) payload.experiences_enabled = tpl.experiences_enabled
          if (tpl.uses_realtime_engine !== undefined) payload.uses_realtime_engine = tpl.uses_realtime_engine
        }
      }

      const created = await createProject?.(payload)
      // Its creator holds its manager seat, so may write its deal.
      if (created?.id && cloud && draft.budget_total) {
        try {
          await pipelineData.saveDeal(created.id, { bid_budget: Math.round((Number(draft.budget_total) || 0) * 100) / 100 })
        } catch (err) {
          toast.push({ tone: 'warning', title: BID_BUDGET_NOT_SAVED(payload.title), body: wordsOf(err), duration: 15000 })
        }
      }
      if (created?.id) onCreated(created.id)
    } catch (err) {
      console.error('Failed to create project:', err)
    } finally {
      setCreating(false)
    }
  }

  const canSubmit = draft.title.trim().length > 0

  return (
    <div className="h-full flex flex-col" style={{ backgroundColor: 'var(--color-paper)' }}>
      {/* Header */}
      {/* The kit's Toolbar: 44px, the gutter, one hairline — not a 2px signal
          rule under a Label-step shout. The title is a title (H2, sentence). */}
      <Toolbar right={<Button size="sm" onClick={onCancel}>Cancel</Button>}>
        <Plus className="rb-card-icon" aria-hidden="true" />
        <h2 className="text-h2" style={{ color: 'var(--color-ink)', margin: 0 }}>Create new project</h2>
      </Toolbar>

      {/* Form body — two-column: left form, right files */}
      <div className="flex-1 overflow-auto">
        <div className="max-w-5xl mx-auto p-6 grid gap-6" style={{ gridTemplateColumns: '3fr 2fr' }}>

        {/* ── LEFT COLUMN ── */}
        <div className="flex flex-col gap-5">

          {/* ── Section: Project Info ── */}
          <SectionCard icon={<Folder className="w-3.5 h-3.5" />} title="Project Info">
            <FormField label="Project name" required>
              <input type="text" autoFocus value={draft.title} onChange={e => patch('title', e.target.value)}
                placeholder="e.g. Nike — Summer Campaign"
                className="ui-input" data-size="md" data-surface="dark" />
            </FormField>

            <div className="grid grid-cols-2 gap-4">
              <FormField label="Client / Studio">
                <input type="text" value={draft.client_name} onChange={e => patch('client_name', e.target.value)}
                  placeholder="Company name"
                  className="ui-input" data-size="md" data-surface="dark" />
              </FormField>
              <FormField label="Project code">
                <input type="text" value={draft.project_code} onChange={e => patch('project_code', e.target.value.toUpperCase())}
                  placeholder="PROJ"
                  className="ui-input" data-size="md" data-surface="dark" />
              </FormField>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <FormField label="Project type">
                <select value={draft.project_type} onChange={e => patch('project_type', e.target.value)}
                  className="ui-input rb-field" data-size="md" data-surface="dark"
                  data-empty={draft.project_type ? undefined : 'true'}>
                  <option value="">Select type...</option>
                  {TYPE_OPTIONS.map(t => <option key={t} value={t}>{fmt(t)}</option>)}
                </select>
              </FormField>
              <FormField label="Project tier">
                <select value={draft.project_tier} onChange={e => patch('project_tier', e.target.value)}
                  className="ui-input rb-field" data-size="md" data-surface="dark"
                  data-empty={draft.project_tier ? undefined : 'true'}>
                  <option value="">Select tier...</option>
                  {TIER_OPTIONS.map(t => <option key={t} value={t}>{fmt(t)}</option>)}
                </select>
              </FormField>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <FormField label="Start date">
                <input type="date" value={draft.start_date} onChange={e => patch('start_date', e.target.value)}
                  className="ui-input rb-field" data-size="md" data-surface="dark"
                  data-empty={draft.start_date ? undefined : 'true'} style={{ colorScheme: 'dark' }} />
              </FormField>
              <FormField label="End date">
                <input type="date" value={draft.end_date} onChange={e => patch('end_date', e.target.value)}
                  className="ui-input rb-field" data-size="md" data-surface="dark"
                  data-empty={draft.end_date ? undefined : 'true'} style={{ colorScheme: 'dark' }} />
              </FormField>
            </div>
          </SectionCard>

          {/* ── Section: People ── */}
          <SectionCard icon={<UserCircle className="w-3.5 h-3.5" />} title="People">
            <div className="grid grid-cols-2 gap-4">
              <FormField label="Director">
                <select value={draft.director_id} onChange={e => patch('director_id', e.target.value)}
                  className="ui-input rb-field" data-size="md" data-surface="dark"
                  data-empty={draft.director_id ? undefined : 'true'}>
                  <option value="">Select director...</option>
                  {(tm.members || []).map(m => <option key={m.id} value={m.id}>{m.name}{m.title ? ` — ${m.title}` : ''}</option>)}
                </select>
              </FormField>
              <FormField label="Producer">
                <select value={draft.producer_id} onChange={e => patch('producer_id', e.target.value)}
                  className="ui-input rb-field" data-size="md" data-surface="dark"
                  data-empty={draft.producer_id ? undefined : 'true'}>
                  <option value="">Select producer...</option>
                  {(tm.members || []).map(m => <option key={m.id} value={m.id}>{m.name}{m.title ? ` — ${m.title}` : ''}</option>)}
                </select>
              </FormField>
            </div>
          </SectionCard>

          {/* ── Section: Budget ── */}
          <SectionCard icon={<DollarSign className="w-3.5 h-3.5" />} title="Budget">
            <div className="grid grid-cols-3 gap-4">
              <FormField label="Currency">
                <select value={draft.budget_currency} onChange={e => patch('budget_currency', e.target.value)}
                  className="ui-input" data-size="md" data-surface="dark">
                  {CURRENCY_OPTIONS.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </FormField>
              <FormField label={cloud ? 'Bid budget' : 'Budget total'}>
                <input type="number" value={draft.budget_total} onChange={e => patch('budget_total', e.target.value)}
                  placeholder="0"
                  className="ui-input" data-size="md" data-surface="dark" />
              </FormField>
              <div />
            </div>

            <div className="grid grid-cols-3 gap-4">
              <FormField label="Margin %">
                <input type="number" value={draft.budget_margin_pct} onChange={e => patch('budget_margin_pct', e.target.value)}
                  placeholder="0" min="0" max="100" step="0.5"
                  className="ui-input" data-size="md" data-surface="dark" />
              </FormField>
              <FormField label="Contingency %">
                <input type="number" value={draft.budget_contingency_pct} onChange={e => patch('budget_contingency_pct', e.target.value)}
                  placeholder="0" min="0" max="100" step="0.5"
                  className="ui-input" data-size="md" data-surface="dark" />
              </FormField>
              <div className="flex flex-col gap-1">
                <FormField label="Agency fee">
                  <div className="flex items-center gap-2">
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input type="checkbox" checked={draft.budget_agency_enabled} onChange={e => patch('budget_agency_enabled', e.target.checked)}
                        className="accent-signal" />
                      <span className="text-dense" style={{ color: 'var(--color-ink-2)' }}>Enable</span>
                    </label>
                    {draft.budget_agency_enabled && (
                      <input type="number" value={draft.budget_agency_pct} onChange={e => patch('budget_agency_pct', e.target.value)}
                        placeholder={String(AGENCY_DEFAULT_PCT)} min="0" max="100" step="0.5"
                        className="ui-input w-20" data-size="sm" data-surface="dark" />
                    )}
                  </div>
                </FormField>
              </div>
            </div>
          </SectionCard>

          {/* ── Section: Details ── */}
          <SectionCard icon={<FileText className="w-3.5 h-3.5" />} title="Details">
            <FormField label="Description">
              <textarea value={draft.description} onChange={e => patch('description', e.target.value)}
                placeholder="Brief project description..."
                rows={3}
                className="ui-input resize-y" data-size="md" data-surface="dark" />
            </FormField>
            <FormField label="Notes">
              <textarea value={draft.notes} onChange={e => patch('notes', e.target.value)}
                placeholder="Internal notes..."
                rows={2}
                className="ui-input resize-y" data-size="md" data-surface="dark" />
            </FormField>
          </SectionCard>

        </div>{/* end LEFT COLUMN */}

        {/* ── RIGHT COLUMN: Attachments ── */}
        <div className="flex flex-col gap-5" style={{ position: 'sticky', top: 24, alignSelf: 'start' }}>
          <SectionCard icon={<Paperclip className="w-3.5 h-3.5" />} title="Attachments">
            <input ref={fileInputRef} type="file" multiple onChange={e => {
              const newFiles = Array.from(e.target.files || []).map(f => ({
                name: f.name,
                path: f.path || f.name,
                size: f.size || 0,
                type: f.type || '',
                lastModified: f.lastModified || null,
              }))
              setFiles(prev => [...prev, ...newFiles])
              e.target.value = ''
            }} className="hidden" />
            <button type="button" onClick={() => fileInputRef.current?.click()}
              className="w-full flex items-center justify-center gap-2 px-4 py-3 text-dense rounded-control hover:bg-hover transition-colors"
              style={{ color: 'var(--color-ink-2)', border: '1px dashed var(--color-rule)' }}>{/* one hairline (§3.3; P1 §7 audit) */}
              <Upload className="w-4 h-4" /> Drop or click to add files
            </button>
            {files.length > 0 && (
              <div className="flex flex-col gap-2 mt-1">
                <span className="text-label font-mono uppercase" style={{ color: 'var(--color-ink-3)' }}>
                  {files.length} file{files.length !== 1 ? 's' : ''} attached
                </span>
                {files.map((f, i) => (
                  <div key={i} className="flex items-start gap-2.5 px-3 py-2.5 rounded-control" style={{ backgroundColor: 'var(--color-paper)', border: '1px solid var(--color-rule)' }}>
                    <FileIcon className="w-4 h-4 flex-shrink-0 mt-0.5" style={{ color: 'var(--color-ink)' }} />
                    <div className="flex-1 min-w-0">
                      <div className="text-dense truncate" style={{ color: 'var(--color-ink)' }}>{f.name}</div>
                      <div className="flex items-center gap-3 mt-1">
                        {f.size > 0 && (
                          <span className="text-dense font-mono tabular-nums" style={{ color: 'var(--color-ink-3)' }}>
                            {f.size < 1024 ? `${f.size} B` : f.size < 1048576 ? `${(f.size / 1024).toFixed(1)} KB` : `${(f.size / 1048576).toFixed(1)} MB`}
                          </span>
                        )}
                        {f.type && (
                          <span className="text-caption" style={{ color: 'var(--color-ink-3)' }}>{f.type.split('/').pop()}</span>
                        )}
                        {f.lastModified && (
                          <span className="text-caption font-mono" style={{ color: 'var(--color-ink-3)' }}>
                            {new Date(f.lastModified).toLocaleDateString()}
                          </span>
                        )}
                      </div>
                    </div>
                    <button type="button" onClick={() => setFiles(prev => prev.filter((_, j) => j !== i))}
                      className="p-0.5 hover:bg-hover rounded-control transition-colors flex-shrink-0" style={{ color: 'var(--color-danger)' }}>
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {files.length === 0 && (
              <div className="text-center py-4">
                <Paperclip className="w-6 h-6 mx-auto mb-2" style={{ color: 'var(--color-ink-3)' }} />
                <p className="text-dense" style={{ color: 'var(--color-ink-3)' }}>
                  No files attached yet. Upload scripts, briefs, references, or any project documents.
                </p>
              </div>
            )}
          </SectionCard>
        </div>

        </div>{/* end grid */}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between px-6 py-3" style={{ borderTop: '1px solid var(--color-rule)', backgroundColor: 'var(--color-paper-raised)' }}>
        <span className="text-dense" style={{ color: 'var(--color-ink-3)' }}>
          Nothing is saved until you confirm.
        </span>
        <div className="flex items-center gap-3">
          <Button onClick={onCancel}>Cancel</Button>
          <Button variant="primary" onClick={handleReviewAndConfirm} disabled={!canSubmit}>
            Review and create
          </Button>
        </div>
      </div>

      {/* ── Confirmation dialog ── */}
      {showConfirm && (
        /* The kit's Dialog (R11; Q17 ruled its Escape, stack and busy lock
           in). The backdrop click still closes it, as it always did
           (dismissOnBackdrop), and the busy lock holds only while the
           project is being created. The hand-rolled 2px signal frame, the
           one-off shadow and the vh cap go. */
        <Dialog
          title="Confirm project creation"
          onClose={() => setShowConfirm(false)}
          dismissOnBackdrop
          busy={creating}
          footer={(
            <>
              <Button onClick={() => setShowConfirm(false)}>Go back</Button>
              <Button variant="primary" onClick={handleConfirmCreate} disabled={creating}>
                {creating ? 'Creating…' : 'Confirm and create'}
              </Button>
            </>
          )}
        >
            <div>
              <p className="text-dense mb-4" style={{ color: 'var(--color-ink-2)' }}>
                Please verify the details below are correct. This will create a new project in your workspace.
              </p>
              <div className="flex flex-col gap-3">
                {/* Project info */}
                <div className="rounded-control p-3 flex flex-col gap-1.5" style={{ backgroundColor: 'var(--color-paper)', border: '1px solid var(--color-rule)' }}>
                  <span className="text-label uppercase font-semibold mb-0.5" style={{ color: 'var(--color-ink-3)' }}>Project</span>
                  <ConfirmRow label="Name" value={draft.title} />
                  {draft.client_name && <ConfirmRow label="Client" value={draft.client_name} />}
                  {draft.project_code && <ConfirmRow label="Code" value={draft.project_code} />}
                  {draft.project_type && <ConfirmRow label="Type" value={fmt(draft.project_type)} />}
                  {draft.project_tier && <ConfirmRow label="Tier" value={fmt(draft.project_tier)} />}
                  {draft.start_date && <ConfirmRow label="Start" value={draft.start_date} />}
                  {draft.end_date && <ConfirmRow label="End" value={draft.end_date} />}
                </div>
                {/* People */}
                {(draft.director_id || draft.producer_id) && (
                  <div className="rounded-control p-3 flex flex-col gap-1.5" style={{ backgroundColor: 'var(--color-paper)', border: '1px solid var(--color-rule)' }}>
                    <span className="text-label uppercase font-semibold mb-0.5" style={{ color: 'var(--color-ink-3)' }}>People</span>
                    {draft.director_id && <ConfirmRow label="Director" value={(tm.members || []).find(m => m.id === draft.director_id)?.name || draft.director_id} />}
                    {draft.producer_id && <ConfirmRow label="Producer" value={(tm.members || []).find(m => m.id === draft.producer_id)?.name || draft.producer_id} />}
                  </div>
                )}
                {/* Budget */}
                {(draft.budget_total || draft.budget_margin_pct || draft.budget_contingency_pct || draft.budget_agency_enabled) && (
                  <div className="rounded-control p-3 flex flex-col gap-1.5" style={{ backgroundColor: 'var(--color-paper)', border: '1px solid var(--color-rule)' }}>
                    <span className="text-label uppercase font-semibold mb-0.5" style={{ color: 'var(--color-ink-3)' }}>Budget</span>
                    <ConfirmRow label="Currency" value={draft.budget_currency} />
                    {draft.budget_total && <ConfirmRow label={cloud ? 'Bid budget' : 'Total'} value={Number(draft.budget_total).toLocaleString()} />}
                    {draft.budget_margin_pct && <ConfirmRow label="Margin" value={`${draft.budget_margin_pct}%`} />}
                    {draft.budget_contingency_pct && <ConfirmRow label="Contingency" value={`${draft.budget_contingency_pct}%`} />}
                    {draft.budget_agency_enabled && <ConfirmRow label="Agency fee" value={`${draft.budget_agency_pct || AGENCY_DEFAULT_PCT}%`} />}
                  </div>
                )}
                {/* Details */}
                {(draft.description || draft.notes) && (
                  <div className="rounded-control p-3 flex flex-col gap-1.5" style={{ backgroundColor: 'var(--color-paper)', border: '1px solid var(--color-rule)' }}>
                    <span className="text-label uppercase font-semibold mb-0.5" style={{ color: 'var(--color-ink-3)' }}>Details</span>
                    {draft.description && <ConfirmRow label="Description" value={draft.description} />}
                    {draft.notes && <ConfirmRow label="Notes" value={draft.notes} />}
                  </div>
                )}
                {/* Files */}
                {files.length > 0 && (
                  <div className="rounded-control p-3 flex flex-col gap-1.5" style={{ backgroundColor: 'var(--color-paper)', border: '1px solid var(--color-rule)' }}>
                    <span className="text-label uppercase font-semibold mb-0.5" style={{ color: 'var(--color-ink-3)' }}>Attachments</span>
                    <ConfirmRow label="Files" value={`${files.length} file${files.length !== 1 ? 's' : ''}`} />
                  </div>
                )}
              </div>
            </div>
        </Dialog>
      )}
    </div>
  )
}

function SectionCard({ icon, title, children }) {
  return (
    <div className="rounded-control flex flex-col gap-4 p-4" style={{ backgroundColor: 'var(--color-paper-raised)', border: '1px solid var(--color-rule)' }}>
      <div className="flex items-center gap-2 pb-2" style={{ borderBottom: '1px solid var(--color-rule)' }}>
        <span style={{ color: 'var(--color-ink)' }}>{icon}</span>
        <span className="text-label uppercase font-semibold" style={{ color: 'var(--color-ink)' }}>{title}</span>
      </div>
      {children}
    </div>
  )
}

function FormField({ label, required, children }) {
  return (
    <div>
      <label className="block text-label uppercase mb-1.5" style={{ color: 'var(--color-ink-3)' }}>
        {label}{required && <span style={{ color: 'var(--color-danger)' }}> *</span>}
      </label>
      {children}
    </div>
  )
}

function ConfirmRow({ label, value }) {
  const isLong = value && value.length > 60
  return (
    <div className="rb-confirm-row" data-long={isLong ? 'true' : undefined}>
      <span className="rb-confirm-label text-label uppercase flex-shrink-0">{label}</span>
      <span className="rb-confirm-value text-caption">{value}</span>
    </div>
  )
}


// ─── Step indicator strip ───
function StepIndicator({ step }) {
  const stepIdx = STEPS.findIndex(s => s.id === step)
  return (
    <div
      className="flex items-center gap-2 px-6 py-3"
      style={{ borderBottom: '1px solid var(--color-rule)', backgroundColor: 'var(--color-paper-raised)' }}
    >
      {STEPS.map((s, i) => {
        const done = i < stepIdx
        const active = i === stepIdx
        return (
          <div key={s.id} className="flex items-center gap-2">
            <div
              className="rb-step flex items-center gap-1.5 px-2 py-0.5"
              data-state={active ? 'active' : done ? 'done' : 'future'}
            >
              <span className="text-dense tabular-nums">{i + 1}</span>
              <span className="text-dense">{s.label}</span>
            </div>
            {i < STEPS.length - 1 && (
              <span className="text-caption" style={{ color: 'var(--color-ink-3)' }}>›</span>
            )}
          </div>
        )
      })}
    </div>
  )
}

// ─── No-project gate ───
function NoProjectGate({ onNewProject, offline = false }) {
  return (
    <div
      className="h-full flex flex-col items-center justify-center gap-4 p-8"
      style={{ backgroundColor: 'var(--color-paper)' }}
    >
      <Folder className="w-10 h-10" style={{ color: 'var(--color-ink-3)' }} />
      <div
        className="text-dense text-center max-w-md"
        style={{ color: 'var(--color-ink-2)' }}
      >
        {offline ? offlineSentence('projects') : (
          <>
            No project selected. Open the <span style={{ color: 'var(--color-ink)' }}>Summary</span> tab
            to pick an existing project, or create a new one below.
          </>
        )}
      </div>
      {!offline && <Button variant="primary" Icon={Plus} onClick={onNewProject}>New project</Button>}
    </div>
  )
}

