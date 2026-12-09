// =============================================================================
// _shared/assistant/fields.ts: the assistant's one description of the things
// it may read and change.
//
// Every tool the model sees, every check before a write, every field left out
// for a person or a place, and the database suite that pins this file to the
// real columns are made from this one table. A column that is not here does not
// exist for the assistant: it is never selected, so it can never reach the
// model. Adding a column to a table elsewhere therefore leaks nothing.
//
// Pure data and a few readers. No Deno, no network, no imports from src/
// (Edge Functions cannot reach src/; Vitest imports this file directly).
// =============================================================================

/**
 * Who may read a field, as a class of data.
 *  - facts:        what anyone who can open the project hears (names, statuses, dates)
 *  - detail:       an item's free text; a basic user hears it only on their own items
 *  - money_budget: the production budget's figures, and a task's bid and logged days
 *  - money_sales:  what the client pays and the payments
 *  - client:       a client's record (the contact, the email, the website)
 * Notes and the person's own notes page are not fields: their own tools read them.
 */
export type FieldClass = 'facts' | 'detail' | 'money_budget' | 'money_sales' | 'client'

/**
 * Who may set a field through the assistant, before the database decides again.
 *  - own:     anyone who may change the thing (a basic user on their own thing)
 *  - staff:   not a basic user (a reviewer on assets, scenes, shots, levels and experiences)
 *  - manager: an admin, a company manager, or the project's manager seat
 *  - money:   the project's money audience (an admin, or the project's manager seat)
 *  - nobody:  read only, or worked out by the database
 */
export type SetRule = 'own' | 'staff' | 'manager' | 'money' | 'nobody'

export type FieldType =
  | 'text' | 'longtext' | 'choice' | 'date' | 'datetime' | 'number' | 'integer' | 'percent'
  | 'boolean' | 'person' | 'ref' | 'url'

export type Field = {
  column: string
  type: FieldType
  class: FieldClass
  set: SetRule
  /** Part of the short view: list results, and things that are not a basic user's own. */
  short?: boolean
  options?: readonly string[]
  /** For type 'ref': the kind it points at. */
  ref?: KindName
  /** Longest text accepted. */
  max?: number
  /** Needed when the thing is created. */
  required?: boolean
  /** Lives on another table, one row per project (`project_deals`). */
  side?: 'project_deals'
  /** Comes from another build: dropped quietly while the column is not on the server yet. */
  optional?: boolean
  /** A sales fact (a project's client): hidden in a leads channel that is not open. */
  sales?: boolean
  /** The words the assistant uses for it. */
  label: string
}

export type KindName =
  | 'projects' | 'phases' | 'milestones' | 'tasks' | 'task_links' | 'assets'
  | 'scenes' | 'shots' | 'levels' | 'experiences'
  | 'clients' | 'client_links' | 'payments' | 'project_links' | 'reminders'

export type Kind = {
  name: KindName
  table: string
  /** One thing of this kind, in words. */
  label: string
  /** The column that names the project (`id` for a project itself); null for company-level kinds. */
  projectColumn: string | null
  /** For a kind that hangs off another: its parent kind and the column naming it. */
  parent?: { kind: KindName; column: string }
  /** The column that names one thing: duplicates and labels. */
  nameColumn: string
  /** What `create_item` may do with it. 'later' = a second step, refused with not_yet. */
  create: 'yes' | 'no' | 'later'
  /** How `delete_item` works: the Trash, a plain removal kept by history, or not at all. */
  remove: 'trash' | 'client_trash' | 'delete' | 'no'
  /** The database records its changes in edit_history (so Undo can take them back). */
  history: boolean
  /** Open windows hear its changes live. */
  live: boolean
  /** The `is_own_item` kind word, when "yours" applies (build 6). */
  ownKind?: 'task' | 'asset' | 'scene' | 'shot' | 'level' | 'experience'
  /** The column that holds "yours", for a list of mine. */
  ownColumn?: string
  /** A kind made by another build: its table may not be on the server yet. */
  optional?: boolean
  /** The app's own values for a new one (RabbitProvider's create paths). */
  defaults?: Readonly<Record<string, unknown>>
  fields: Readonly<Record<string, Field>>
}

// ── Values, as the app offers them (tests pin each list to the app and to the database) ──

export const PROJECT_STATUSES = ['draft', 'active', 'on_hold', 'inactive', 'wrapped', 'completed', 'archived', 'cancelled'] as const
export const SALES_STAGES = ['discovery', 'bidding', 'active', 'delivered', 'cancelled'] as const
/** The nine the app offers (`tasksTableView.js` TASK_STATUSES); the database also knows 'bidding'. */
export const TASK_STATUSES = ['waiting_to_start', 'in_progress', 'pending_review', 'needs_revisions', 'approved', 'final', 'blocked', 'on_hold', 'omitted'] as const
/** The four the app offers (`tasksTableView.js` PRIORITIES); the database also knows 'critical'. */
export const TASK_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const
/** Assets, phases, scenes, shots, levels and experiences (`assetsTableView.js`, `scenesTableView.js`). */
export const ITEM_STATUSES = ['not_started', 'in_progress', 'pending_review', 'needs_revisions', 'approved', 'final', 'blocked', 'on_hold', 'omitted'] as const
export const ASSET_TYPES = [
  'character', 'environment', 'prop', 'vehicle', 'vfx', 'animation', 'rig', 'model', 'texture', 'audio', 'vo',
  'music', 'cinematic', 'ui', 'level', 'script', 'treatment', 'concept', 'storyboard', 'illustration', 'document',
  'deliverable', 'other',
] as const
export const SCENE_TYPES = ['interior', 'exterior', 'int_ext', 'other'] as const

// ── Small builders, so each kind reads as a list ──

const f = (column: string, type: FieldType, cls: FieldClass, set: SetRule, label: string, more: Partial<Field> = {}): Field =>
  Object.freeze({ column, type, class: cls, set, label, ...more })

const dates = (set: SetRule) => ({
  start_date: f('start_date', 'date', 'facts', set, 'start date', { short: true }),
  end_date: f('end_date', 'date', 'facts', set, 'end date', { short: true }),
})

/** Scenes, shots, levels and experiences share their shape: a status, free text, dates, an "assigned to". */
const production = (extra: Record<string, Field>) => ({
  name: f('name', 'text', 'facts', 'staff', 'name', { short: true, max: 200, required: true }),
  status: f('status', 'choice', 'facts', 'own', 'status', { short: true, options: ITEM_STATUSES }),
  description: f('description', 'longtext', 'detail', 'own', 'description', { max: 20000 }),
  notes: f('notes', 'longtext', 'detail', 'own', 'notes', { max: 20000 }),
  ...dates('staff'),
  assignee_id: f('assignee_id', 'person', 'facts', 'manager', 'assigned to', { short: true, optional: true }),
  ...extra,
})

// ── The kinds ──

const KIND_LIST: Kind[] = [
  {
    name: 'projects', table: 'projects', label: 'project', projectColumn: 'id', nameColumn: 'title',
    create: 'yes', remove: 'trash', history: true, live: true,
    defaults: { status: 'active' },
    fields: {
      title: f('title', 'text', 'facts', 'manager', 'name', { short: true, max: 200, required: true }),
      status: f('status', 'choice', 'facts', 'manager', 'production status', { short: true, options: PROJECT_STATUSES }),
      sales_stage: f('sales_stage', 'choice', 'facts', 'money', 'stage', { short: true, options: SALES_STAGES, optional: true }),
      client_id: f('client_id', 'ref', 'facts', 'money', 'client record', { ref: 'clients', optional: true, sales: true }),
      client_name: f('client_name', 'text', 'facts', 'manager', 'client', { short: true, max: 200, sales: true }),
      project_type: f('project_type', 'text', 'facts', 'manager', 'type', { short: true, max: 100 }),
      ...dates('manager'),
      description: f('description', 'longtext', 'facts', 'manager', 'description', { max: 20000 }),
      producer_id: f('producer_id', 'person', 'facts', 'manager', 'producer'),
      director_id: f('director_id', 'person', 'facts', 'manager', 'director'),
      budget_currency: f('budget_currency', 'text', 'facts', 'money', 'currency', { max: 3 }),
      is_private: f('is_private', 'boolean', 'facts', 'nobody', 'private'),
      bid_budget: f('bid_budget', 'number', 'money_sales', 'money', 'bid budget', { side: 'project_deals', optional: true }),
      actual_budget: f('actual_budget', 'number', 'money_sales', 'money', 'actual budget', { side: 'project_deals', optional: true }),
      award_chance: f('award_chance', 'percent', 'money_sales', 'money', 'award chance', { side: 'project_deals', optional: true }),
    },
  },
  {
    name: 'phases', table: 'phases', label: 'phase', projectColumn: 'project_id', nameColumn: 'name',
    create: 'yes', remove: 'trash', history: true, live: true,
    fields: {
      name: f('name', 'text', 'facts', 'manager', 'name', { short: true, max: 200, required: true }),
      status: f('status', 'choice', 'facts', 'manager', 'status', { short: true, options: ITEM_STATUSES }),
      description: f('description', 'longtext', 'detail', 'manager', 'description', { max: 20000 }),
      ...dates('manager'),
      parent_phase_id: f('parent_phase_id', 'ref', 'facts', 'manager', 'parent phase', { ref: 'phases' }),
    },
  },
  {
    name: 'milestones', table: 'milestones', label: 'milestone', projectColumn: 'project_id', nameColumn: 'title',
    create: 'yes', remove: 'trash', history: true, live: true,
    fields: {
      title: f('title', 'text', 'facts', 'manager', 'name', { short: true, max: 200, required: true }),
      date: f('date', 'date', 'facts', 'manager', 'date', { short: true }),
      description: f('description', 'longtext', 'detail', 'manager', 'description', { max: 20000 }),
      phase_id: f('phase_id', 'ref', 'facts', 'manager', 'phase', { ref: 'phases' }),
    },
  },
  {
    name: 'tasks', table: 'tasks', label: 'task', projectColumn: 'project_id', nameColumn: 'title',
    create: 'yes', remove: 'trash', history: true, live: true,
    ownKind: 'task', ownColumn: 'assignee_id',
    defaults: { status: 'waiting_to_start', priority: 'medium' },
    fields: {
      title: f('title', 'text', 'facts', 'manager', 'name', { short: true, max: 200, required: true }),
      status: f('status', 'choice', 'facts', 'own', 'status', { short: true, options: TASK_STATUSES }),
      priority: f('priority', 'choice', 'facts', 'manager', 'priority', { short: true, options: TASK_PRIORITIES }),
      assignee_id: f('assignee_id', 'person', 'facts', 'manager', 'assigned to', { short: true }),
      reviewer_id: f('reviewer_id', 'person', 'facts', 'manager', 'reviewer', { short: true }),
      ...dates('manager'),
      description: f('description', 'longtext', 'detail', 'own', 'description', { max: 20000 }),
      notes: f('notes', 'longtext', 'detail', 'own', 'notes', { max: 20000 }),
      phase_id: f('phase_id', 'ref', 'facts', 'manager', 'phase', { ref: 'phases' }),
      assigned_role_slug: f('assigned_role_slug', 'text', 'facts', 'manager', 'role', { max: 100 }),
      bid_days: f('bid_days', 'number', 'money_budget', 'money', 'bid days'),
      logged_days: f('logged_days', 'number', 'money_budget', 'money', 'logged days'),
    },
  },
  {
    name: 'task_links', table: 'task_links', label: 'link on a task', projectColumn: null, nameColumn: 'label',
    parent: { kind: 'tasks', column: 'task_id' },
    create: 'yes', remove: 'delete', history: true, live: true,
    fields: {
      task_id: f('task_id', 'ref', 'facts', 'nobody', 'task', { ref: 'tasks', short: true, required: true }),
      // A task's links are its free text: a basic user hears them on their own tasks only.
      label: f('label', 'text', 'detail', 'own', 'label', { short: true, max: 200 }),
      url: f('url', 'url', 'detail', 'own', 'address', { short: true, max: 2000, required: true }),
    },
  },
  {
    name: 'assets', table: 'assets', label: 'asset', projectColumn: 'project_id', nameColumn: 'name',
    create: 'yes', remove: 'trash', history: true, live: true,
    ownKind: 'asset', ownColumn: 'assignee_id',
    defaults: { status: 'not_started', type: 'other' },
    fields: {
      // Assets have no `notes` and no `end_date`: a due date instead.
      name: f('name', 'text', 'facts', 'staff', 'name', { short: true, max: 200, required: true }),
      type: f('type', 'choice', 'facts', 'staff', 'type', { short: true, options: ASSET_TYPES }),
      status: f('status', 'choice', 'facts', 'own', 'status', { short: true, options: ITEM_STATUSES }),
      description: f('description', 'longtext', 'detail', 'own', 'description', { max: 20000 }),
      start_date: f('start_date', 'date', 'facts', 'staff', 'start date', { short: true }),
      due_date: f('due_date', 'date', 'facts', 'staff', 'due date', { short: true }),
      phase_id: f('phase_id', 'ref', 'facts', 'staff', 'phase', { ref: 'phases' }),
      assignee_id: f('assignee_id', 'person', 'facts', 'manager', 'assigned to', { short: true, optional: true }),
    },
  },
  {
    name: 'scenes', table: 'scenes', label: 'scene', projectColumn: 'project_id', nameColumn: 'name',
    create: 'later', remove: 'no', history: true, live: false,
    ownKind: 'scene', ownColumn: 'assignee_id',
    fields: production({
      scene_number: f('scene_number', 'integer', 'facts', 'staff', 'scene number', { short: true }),
      type: f('type', 'choice', 'facts', 'staff', 'type', { options: SCENE_TYPES }),
    }),
  },
  {
    name: 'shots', table: 'shots', label: 'shot', projectColumn: 'project_id', nameColumn: 'name',
    create: 'later', remove: 'no', history: true, live: false,
    ownKind: 'shot', ownColumn: 'assignee_id',
    fields: production({
      scene_id: f('scene_id', 'ref', 'facts', 'nobody', 'scene', { ref: 'scenes', short: true }),
      shot_number: f('shot_number', 'integer', 'facts', 'staff', 'shot number', { short: true }),
      framing: f('framing', 'text', 'facts', 'staff', 'framing', { max: 100 }),
      camera_movement: f('camera_movement', 'text', 'facts', 'staff', 'camera movement', { max: 100 }),
    }),
  },
  {
    name: 'levels', table: 'levels', label: 'level', projectColumn: 'project_id', nameColumn: 'name',
    create: 'yes', remove: 'no', history: true, live: false,
    ownKind: 'level', ownColumn: 'assignee_id',
    fields: production({}),
  },
  {
    name: 'experiences', table: 'experiences', label: 'experience', projectColumn: 'project_id', nameColumn: 'name',
    create: 'yes', remove: 'no', history: true, live: false,
    ownKind: 'experience', ownColumn: 'assignee_id',
    fields: production({}),
  },
  {
    name: 'clients', table: 'clients', label: 'client', projectColumn: null, nameColumn: 'name',
    create: 'yes', remove: 'client_trash', history: true, live: true, optional: true,
    fields: {
      name: f('name', 'text', 'facts', 'own', 'name', { short: true, max: 200, required: true }),
      industry: f('industry', 'text', 'client', 'own', 'industry', { max: 100 }),
      website: f('website', 'text', 'client', 'own', 'website', { max: 2000 }),
      poc_name: f('poc_name', 'text', 'client', 'own', 'contact person', { max: 200 }),
      poc_email: f('poc_email', 'text', 'client', 'own', 'contact email', { max: 320 }),
      hq_location: f('hq_location', 'text', 'client', 'own', 'location', { max: 200 }),
      timezone: f('timezone', 'text', 'client', 'own', 'time zone', { max: 64 }),
    },
  },
  {
    name: 'client_links', table: 'client_links', label: 'link on a client', projectColumn: null, nameColumn: 'label',
    parent: { kind: 'clients', column: 'client_id' },
    create: 'yes', remove: 'delete', history: true, live: true, optional: true,
    fields: {
      client_id: f('client_id', 'ref', 'client', 'nobody', 'client', { ref: 'clients', short: true, required: true }),
      label: f('label', 'text', 'client', 'own', 'label', { short: true, max: 200 }),
      url: f('url', 'url', 'client', 'own', 'address', { short: true, max: 2000, required: true }),
    },
  },
  {
    name: 'payments', table: 'project_payments', label: 'payment', projectColumn: 'project_id', nameColumn: 'label',
    create: 'yes', remove: 'delete', history: true, live: true, optional: true,
    fields: {
      label: f('label', 'text', 'money_sales', 'money', 'label', { short: true, max: 200 }),
      amount: f('amount', 'number', 'money_sales', 'money', 'amount', { short: true, required: true }),
      due: f('due', 'date', 'money_sales', 'money', 'due', { short: true }),
      invoiced_on: f('invoiced_on', 'date', 'money_sales', 'money', 'invoiced on', { short: true }),
      paid_on: f('paid_on', 'date', 'money_sales', 'money', 'paid on', { short: true }),
    },
  },
  {
    name: 'project_links', table: 'project_links', label: 'link on a project', projectColumn: 'project_id', nameColumn: 'label',
    create: 'yes', remove: 'delete', history: true, live: true, optional: true,
    fields: {
      label: f('label', 'text', 'facts', 'money', 'label', { short: true, max: 200 }),
      url: f('url', 'url', 'facts', 'money', 'address', { short: true, max: 2000, required: true }),
    },
  },
  {
    name: 'reminders', table: 'reminders', label: 'reminder', projectColumn: 'project_id', nameColumn: 'body',
    create: 'yes', remove: 'delete', history: false, live: false, optional: true,
    fields: {
      body: f('body', 'text', 'facts', 'own', 'text', { short: true, max: 500, required: true }),
      due_at: f('due_at', 'datetime', 'facts', 'own', 'when', { short: true, required: true }),
      client_id: f('client_id', 'ref', 'facts', 'own', 'client', { ref: 'clients' }),
      done_at: f('done_at', 'datetime', 'facts', 'own', 'done at', { short: true }),
    },
  },
]

export const KINDS: Readonly<Record<KindName, Kind>> = Object.freeze(
  Object.fromEntries(KIND_LIST.map((k) => [k.name, Object.freeze({ ...k, fields: Object.freeze({ ...k.fields }) })])) as Record<KindName, Kind>,
)

export const KIND_NAMES = Object.freeze(KIND_LIST.map((k) => k.name)) as readonly KindName[]

/** The kinds the five generic tools work on. Reminders have a tool of their own. */
export const GENERIC_KINDS = Object.freeze(KIND_NAMES.filter((n) => n !== 'reminders')) as readonly KindName[]

export function kindOf(name: unknown): Kind | null {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(KINDS, name) ? KINDS[name as KindName] : null
}

/** The columns read from a kind's own table (side-table fields excluded). */
export function ownTableFields(kind: Kind): Field[] {
  return Object.values(kind.fields).filter((fd) => !fd.side)
}

/** Columns every read of a kind carries for the executor's own checks; never shown unless also a field. */
export function scopeColumns(kind: Kind): string[] {
  const cols = new Set<string>(['id'])
  if (kind.projectColumn && kind.projectColumn !== 'id') cols.add(kind.projectColumn)
  if (kind.parent) cols.add(kind.parent.column)
  if (kind.name === 'projects') { cols.add('is_private'); cols.add('personal_owner_id') }
  return [...cols]
}
