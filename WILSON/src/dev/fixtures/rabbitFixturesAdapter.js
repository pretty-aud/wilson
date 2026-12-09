// =============================================================================
// rabbitFixturesAdapter.js — the RabbitAdapter contract over the in-memory
// store (adapters/index.js's typedef, plus the budget, scenes, folders, task
// template, bins and take methods the Supabase and Local Server adapters grew
// since). `mode` is 'fixtures'.
//
// How it is reached: in a dev build with the fixtures on, `selectAdapter(
// 'supabase')` returns THIS adapter instead of the cloud one, so
// `adapterMode` stays 'supabase' and every `adapterMode === 'supabase'` gate
// in the provider, the Dashboard, the Projects page and the drawers opens the
// cloud feature set onto fixture data. Registering a fourth visible mode would
// have closed all of those gates and shown Audrey the local-server subset.
//
// Reads clone. Writes mutate the store for the session. Writes the fixtures
// cannot honour — bytes (upload, download), the OS (file pickers, opening a
// file, relinking a drive) — are refused with devWriteRefused(): a toast and
// a thrown Error, never a silent drop.
//
// rabbitFixturesAdapter.contract.test.js proves every method the Supabase
// adapter exposes exists here, by name, from the real factory.
//
// Shot lists, items and edits (post-overhaul S3a, migration 0084) enforce the
// S3a contract's rules here the way the database does — uniqueness, the
// archive guard, the active-list guard on the project row, same-project
// membership, and the delete sweep — so a screen walked on the fixtures sees
// the refusals Audrey will see on a real backend. Review round 1 added the
// membership deltas (upsert / delete named items), a scene delete that takes
// its shots, trimmed titles and the one-chain rule for edits (the round-1
// addendum, sections A, C, D, E). Round 2 reverted round 1's frozen
// membership of an archived list (R2-1) and added the positions-only reorder,
// which never inserts (R2-2).
//
// Custom table views and groupings (VW1c, migration 0098) keep 0098's rules
// the same way and answer as the cloud adapter does — see the note above
// tvError.
// =============================================================================

import { devWriteRefused } from '../devFixtures'
import { planProjectFolders, planEntityFolder, ENTITY_FK_COLUMN } from '../../tools/rabbit_v0.1.0/folderPaths'
import { pendingShotRefiling, shotsCategoryRow, shotsCategoryEmpty } from '../../tools/rabbit_v0.1.0/shotRefiling'
import { FILE_TAG_IDS, GATED_TAG, isLegalFile, storedTags, legalRefusalSentence } from '../../tools/rabbit_v0.1.0/fileTags'
import {
  clone, newId, now, findById, live, upsert, patch, remove, softDelete, restore, notFound,
  syncTaskItemColumns,
} from './store'
// FX2 (0096): a task's items — the one statement of their rules (pure).
import {
  ITEM_KINDS, COLUMN_KINDS, KIND_FIELD, isItemKind, itemShapeProblem, compareItems,
  planLegacyFieldWrite, seedItemsFor, buildItemLookup,
} from '../../tools/rabbit_v0.1.0/state/taskItemsModel'
import { splitSetAside, isSetAside } from '../../tools/rabbit_v0.1.0/state/setAside'
import { isMoneyKey, moneyFolderChainLocked } from '../../tools/rabbit_v0.1.0/storage/index'
// MO3 (0127): the typed link's one rule (pure), so the fake cloud reads a key out of the words as the trigger does.
import { mentionKeys, isMentionKey } from '../../tools/rabbit_v0.1.0/state/mentionTokens'
import { EDIT_SAVED_SINCE, EDIT_SAVED_SINCE_MESSAGE } from '../../tools/rabbit_v0.1.0/state/shotListModel'
// MO4 (0130 to 0133): boards, their channels and a folder's trash and moves (boardsFixtures.js).
import { createBoardsFixtures, BOARD_WORDS } from './boardsFixtures'
// VW1c (0098): custom table views and groupings — the one statement of their
// rules (pure, imports nothing; devFixtures.test.js allows it).
import {
  VIEWS_PER_TABLE_MAX, GROUPINGS_PER_TABLE_MAX, isTableKey, viewNameProblem, viewConfigProblem, configsEqual,
  groupingProblem, normalizeEntityIds, findGroupingBySet, compareViewRows, compareGroupingRows,
  planReorderViews, planForgetItem, tableViewLastKeyProblem, isViewIdOrAll, mergeTableViewLast,
} from '../../tools/rabbit_v0.1.0/state/tableViewsModel'

const PRIMARY = 'primary'

// Key dates in the order both real adapters return them: by date, undated
// last, ties on id (state/milestoneOrder.js's byMilestoneDate — restated here
// because devFixtures.test.js allow-lists what src/dev may import).
function byMilestoneDate(a, b) {
  const ta = a.date ? Date.parse(a.date) : NaN
  const tb = b.date ? Date.parse(b.date) : NaN
  if (Number.isNaN(ta) && Number.isNaN(tb)) return String(a.id).localeCompare(String(b.id))
  if (Number.isNaN(ta)) return 1
  if (Number.isNaN(tb)) return -1
  return (ta - tb) || String(a.id).localeCompare(String(b.id))
}

// ── Shot lists, items and edits (post-overhaul S3a, migration 0084) ─────────
// The refusals are the S3a contract's, word for word: the provider shows the
// message, and the Local Server route and the database refuse the same inputs
// with the same text. `status` / `code` are the Local Server's HTTP answer, so
// a caller branches on one shape whichever backend it is talking to.
function refusal(status, code, message) {
  const err = new Error(message)
  err.status = status
  err.code = code
  return err
}
const invalid = (message) => refusal(400, 'invalid', message)
const conflict = (message) => refusal(409, 'conflict', message)
const forbidden = (message) => refusal(403, 'forbidden', message)
const missing = (message) => refusal(404, 'not_found', message)

const LIST_ARCHIVE_ONLY = 'shot lists are archived and restored only by a project manager or a workspace admin, through archive_shot_list()'
const EDIT_ARCHIVE_ONLY = 'edits are archived and restored only by a project manager or a workspace admin, through archive_edit()'
const ACTIVE_LIST_ONLY = 'the active shot list is changed only by a project manager or a workspace admin, through set_active_shot_list()'
// 0089 (post-overhaul S5): the guard's and the RPC's sentences, word for word.
const OPEN_VERSION_ONLY = 'the open bid version is changed only by someone who can see this project\'s budget (a project manager or a workspace admin)'
const SELECTED_BID_ONLY = 'the selected bid is chosen only by someone who can see this project\'s budget (a project manager or a workspace admin)'
// 0090 (S5b): the set-aside stamp and the budget's settings, word for word.
const SET_ASIDE_ONLY = 'a row is set aside or brought back only by someone who can see this project\'s budget (a project manager or a workspace admin): the bid versions decide it'
const BUDGET_SETTINGS_ONLY = 'the budget\'s settings (margin, contingency, agency, actuals and the lock) are changed only by someone who can see this project\'s budget (a project manager or a workspace admin)'
const BUDGET_SETTINGS = ['budget_margin_pct', 'budget_contingency_pct', 'budget_agency_pct', 'budget_agency_enabled', 'budget_actual_column_mode', 'budget_actual_column_count', 'budget_active', 'budget_active_version_id', 'budget_finalized']
const VERSION_NOT_HERE = 'bid version not found in this project'
// BC1 (0091): the bins refusal map's sentences, word for word with the cloud
// adapter's BINS_REFUSALS (restated here because devFixtures.test.js
// allow-lists what src/dev may import; binsAdapterParity.test.js pins the two).
const BINS_SENTENCES = {
  locationShape: 'A footage location is written as its network address, like \\\\server\\footage — never a drive letter, never this computer (localhost), never an administrative share like C$, never with .. in it, and without a trailing backslash.',
  locationExists: 'This location is already in the company\'s list.',
  locationInUse: 'This location still has clips in it — move or remove them before taking it away.',
  locationName: 'A footage location needs a name.',
  remoteViewingOff: 'This company has not allowed files to be viewed from outside the office network, so WILSON keeps no picture of this clip in the cloud. A workspace admin can turn that on in the company settings.',
  switchAdminOnly: 'Only a workspace admin can change whether files may be viewed from outside the office network.',
}
// 0091's unc_path CHECK, as the database refuses it: two leading backslashes,
// a server and at least a share, no forbidden characters, no . or .. segment,
// no trailing backslash.
const UNC_SEGMENT = '[^\\\\/:*?"<>|]+'
const UNC_RE = new RegExp(`^\\\\\\\\${UNC_SEGMENT}(\\\\${UNC_SEGMENT})+$`)
// The same two refusals as 0091's CHECK and electron/rabbitBins.cjs (review
// round 1 of BC1): an administrative share (C$, ADMIN$, IPC$) and the
// loopback host. binsAdapterParity.test.js holds this copy to the desktop's.
// Review round 2: every spelling of 127.0.0.1, an all-digit or 0-led host,
// and any segment ending in a dot or a space (Windows strips both).
const UNC_LOOPBACK_HOST_RE = /^(localhost|127(\.\d+)*|0[\d.x].*|\d+)$/i
const UNC_ADMIN_SHARE_RE = /^([a-z]|admin|ipc)\$$/i
const TRAILING_DOT_OR_SPACE_RE = /[. ]$/
function isUncPath(p) {
  if (typeof p !== 'string' || p.length > 1024 || !UNC_RE.test(p)) return false
  // BC3 review round 1: no control, zero-width, bidi, separator or
  // formatting character; round 2: by Unicode property, one regex on every
  // backend (the desktop's and the renderer's, held equal by
  // binsAdapterParity.test.js).
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(p)) return false
  const segs = p.split('\\')
  if (segs.slice(2).some(seg => seg === '.' || seg === '..' || TRAILING_DOT_OR_SPACE_RE.test(seg))) return false
  return !UNC_LOOPBACK_HOST_RE.test(segs[2]) && !UNC_ADMIN_SHARE_RE.test(segs[3])
}
// The fake cloud's capability object: a browser signed in to a company —
// no OS pickers, no bytes, no relink; locations, the switch, signed posters.
// `resolveFiles` is true because the dataset answers `online` itself (every
// fixture file is "reachable", there being no disk behind it).
const FIXTURES_BINS_CAPABILITIES = Object.freeze({
  backend: 'fixtures',
  pickFiles: false, probe: false, stream: false, resolveFiles: true, relink: false, openInOs: false,
  posters: 'cloud', locations: true, remoteViewingSwitch: true,
})
// BC3 (`?bins=browser`): the fake cloud as the real cloud answers a BROWSER —
// it cannot say what this computer reaches, so no row carries `online` and
// the provider marks every one "not on this computer" (B3). The same keys,
// one answer changed (binsBrowserVariant.test.js pins it).
const FIXTURES_BROWSER_BINS_CAPABILITIES = Object.freeze({ ...FIXTURES_BINS_CAPABILITIES, resolveFiles: false })
// For binsAdapterParity.test.js: the sentences and the capability object,
// pinned against the cloud adapter's.
export { BINS_SENTENCES as FIXTURES_BINS_SENTENCES, FIXTURES_BINS_CAPABILITIES, FIXTURES_BROWSER_BINS_CAPABILITIES }

// VW1c (0098): what the cloud ADAPTER answers when the database refuses a view
// or grouping write — supabaseAdapter's TABLE_VIEWS_REFUSALS, restated because
// devFixtures.test.js allow-lists what src/dev may import
// (rabbitFixturesAdapter.contract.test.js pins the two) — and the database's
// own words for its caps and its ids' check (0098 §4a, §4c; the contract test
// holds them to the migration), which the adapter passes through as they are.
// A CHECK's words are the model's, on both sides.
const TABLE_VIEWS_SENTENCES = Object.freeze({
  gate: 'You can no longer change views on this project.',
  groupingGate: 'You can no longer change groupings on this project.',
  position: 'A view\'s place in the list must be a whole number of at least 0.',
  tableKey: 'A view belongs to one of the six tables: tasks, assets, scenes, shots, levels or experiences.',
  groupingIds: 'A grouping names 1 to 100 items, each once.',
  nothingToChange: 'A change to a view names its name, its place in the list or its settings.',
})
// Postgres' initcap, for the one-word lowercase table keys the caps name.
const initcap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1).toLowerCase()
const viewsCapWords = (tableKey) => `A project's ${initcap(tableKey)} table holds at most ${VIEWS_PER_TABLE_MAX} saved views.`
const groupingsCapWords = (tableKey) => `A project's ${initcap(tableKey)} table holds at most ${GROUPINGS_PER_TABLE_MAX} groupings.`
const groupingIdsCheckWords = (kind, notFound, named) => `A grouping can name only this project's own ${kind}s: ${notFound} of the ${named} named are not in it (or are in the trash).`
export { TABLE_VIEWS_SENTENCES as FIXTURES_TABLE_VIEWS_SENTENCES, viewsCapWords, groupingsCapWords, groupingIdsCheckWords }
// Build 6: what the cloud ADAPTER answers when task_items' rules refuse an item (42501): supabaseAdapter's
// TASK_ITEMS_REFUSALS.gate, restated for the same reason (rabbitFixturesAdapter.contract.test.js pins the two).
const TASK_ITEMS_GATE = 'You cannot change this task\'s items.'
export { TASK_ITEMS_GATE as FIXTURES_TASK_ITEMS_GATE }
// 0084 §7a's frozen-row sentences: an archived list or edit ROW is frozen.
// Its MEMBERSHIP is not — round 1 (addendum B) gave LIST_FROZEN to every item
// write on an archived list too, and round 2 reverted that (R2-1, below).
const LIST_FROZEN = 'this shot list is archived — restore it before changing it'
const EDIT_FROZEN = 'this edit is archived — restore it before changing it'
// D6, one linear chain of edits per list (review round 1, addendum E): 0084 §5's
// edits_one_root_per_list_key and edits_one_child_key, and §7a's guard.
const CHAIN_ONE_ROOT = "this shot list's edits form one chain — a new edit continues from the latest one"
const CHAIN_ONE_CHILD = "an edit's parent must be the latest edit of its shot list"
const CHAIN_FIXED = "an edit's place in its chain cannot change"
// Membership refusals — the Local Server's words (electron/rabbitShotLists.cjs),
// shared by the whole-list replace, the two delta writes and the reorder.
const ITEM = {
  notArray: 'items must be a JSON array',
  idsNotArray: 'ids must be a JSON array',
  shape: 'each item names exactly one scene or one shot',
  foreign: 'an item names a scene or shot that is not in this project',
  once: 'a shot list holds each scene and each shot once',
  position: "an item's position must be a whole number of at least 0",
  idTwice: 'an item id appears more than once',
  // R2-2: a reorder moves rows that exist, so each one is named by its id.
  repositionId: 'each item of a reorder needs an id',
}

// S4a (0085): which of its CHECKs refuses these tags, named as Postgres names
// it — it tests a row's CHECKs in alphabetical order by name (the CREATE
// TABLE docs, since 9.5), so a two-level list is flat_chk's, an unknown word
// known_chk's, a tenth tag len_chk's (round 2, R2-TST-14: every refusal said
// known_chk). A value that is not a list never reaches a CHECK: Postgres
// cannot read it as text[].
function fileTagsRefusal(tags) {
  if (!Array.isArray(tags)) return `malformed array literal: ${JSON.stringify(String(tags))}`
  const check = tags.some(t => Array.isArray(t)) ? 'files_tags_flat_chk'
    : tags.some(t => !FILE_TAG_IDS.includes(t)) ? 'files_tags_known_chk'
      : tags.length > 9 ? 'files_tags_len_chk'
        : null
  return check && `new row for relation "files" violates check constraint "${check}"`
}

// S4b (0088): the two Legal CHECKs, as the fake cloud's row can show them.
// A fixture row's path is not the cloud's key, so the "folder" is what the
// row was created as (isLegalFile of the row BEFORE the write): the legal
// tag may not be added to or removed from a file after it is added
// (files_legal_folder_chk), and a Legal file may not be core
// (files_legal_not_core_chk). Both sort before files_tags_*, so they are
// reported first, as Postgres would.
function legalRefusal(before, after) {
  const wasLegal = isLegalFile(before)
  const tagged = storedTags(after).includes(GATED_TAG)
  const check = tagged !== wasLegal ? 'files_legal_folder_chk'
    : (after.is_core_definer && (tagged || wasLegal)) ? 'files_legal_not_core_chk'
      : null
  return check && `new row for relation "files" violates check constraint "${check}"`
}

function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}
// '' counts as absent, as the database's NULLIF(e ->> 'scene_id', '') does.
const present = (v) => v !== undefined && v !== null && v !== ''
// Plain code-unit order, not localeCompare: Postgres orders uuids byte-wise,
// which for lowercase hex is exactly this.
function cmpText(a, b) {
  const x = a == null ? '' : String(a)
  const y = b == null ? '' : String(b)
  return x < y ? -1 : x > y ? 1 : 0
}
// The bundle order every backend returns (the S3a contract): lists and edits
// by created_at then id; items by position then id.
const byCreated = (a, b) => cmpText(a.created_at, b.created_at) || cmpText(a.id, b.id)
const byPosition = (a, b) => ((Number(a.position) || 0) - (Number(b.position) || 0)) || cmpText(a.id, b.id)
// "Title · v3" (D14) — shotListModel.js's formatShotListLabel, restated.
const versionedLabel = (row) => `${row.title || 'Untitled'} · v${Number(row.version) || 1}`
const withoutUndefined = (row) => Object.fromEntries(Object.entries(row || {}).filter(([, v]) => v !== undefined))
// Timestamps are compared as instants: a row read back may carry the same
// moment spelled differently (Z vs +00:00).
function sameInstant(a, b) {
  if ((a ?? null) === (b ?? null)) return true
  if (a == null || b == null) return false
  const x = Date.parse(a)
  return !Number.isNaN(x) && x === Date.parse(b)
}
/**
 * 0084's fn_shot_list_archive_guard, for an UPDATE of a stored list or edit:
 * archived_at / archived_by move only through archive_*(), and an archived
 * row is frozen. A key the body leaves out is unchanged (an upsert of a
 * partial row), so only a key that is present can differ.
 */
function guardArchived(body, stored, { archiveOnly, frozen }) {
  if (('archived_at' in body && !sameInstant(body.archived_at, stored.archived_at))
    || ('archived_by' in body && (body.archived_by ?? null) !== (stored.archived_by ?? null))) {
    throw forbidden(archiveOnly)
  }
  if (stored.archived_at) throw conflict(frozen)
}
// `noun` carries its article ("A shot list", "An edit"): the contract's texts
// are "An edit needs a title.", never "A edit ...".
function validateVersioned(row, noun) {
  if (typeof row.title !== 'string' || !row.title.trim()) throw invalid(`${noun} needs a title.`)
  if (!Number.isInteger(row.version) || row.version < 1) {
    throw invalid(`${noun}'s version must be a whole number of at least 1.`)
  }
}

// `browser` (BC3): answer the bins as the cloud does in a browser — the
// capability object above with `resolveFiles` false, and no `online` on any
// clip row (the provider marks them from the capability object).
export function createRabbitFixturesAdapter(store, { userId, workspaceId, appRole = 'admin' }, { browser = false, connection = null } = {}) {
  const by = userId
  const binsCaps = browser ? FIXTURES_BROWSER_BINS_CAPABILITIES : FIXTURES_BINS_CAPABILITIES
  // A clip row as this backend hands it out: answered for (online) where the
  // dataset answers, bare where a browser's cloud would not know.
  const withOnline = (row) => { if (!browser) return { ...row, online: true }; const { online: _o, ...bare } = row; return bare }
  const stampBy = (row) => ({ ...row, updated_by: by, last_updated_by: by, last_updated_at: now() })
  const projectOf = (id) => findById(store.projects, id)

  // ── Build 6 (0150, 0151): who may write a project's rows ───────────────────
  // The database's three questions, asked of the store's seats and the
  // caller's company role as its functions ask them (an unknown project is no
  // personal space there either):
  //   centralRule — can_write_project: on a personal space its owner only;
  //     otherwise a company admin or manager, or a manager or member seat. A
  //     project with no team is closed to a company user (0151).
  //   itemsRule — can_write_production_items: the central rule, or a reviewer
  //     seat (a personal space answers as the central rule). Only the INSERT
  //     and UPDATE rules of assets, scenes, shots, levels and experiences ask
  //     it, and the own-task arm below.
  //   ownTask — tasks_update's and task_links' own-task arm: a task whose
  //     assignee is the caller, under the items rule.
  // Everything else a project holds (deleting, the Trash, moving to another
  // project, a task's creation, items and dependencies, phases, key dates,
  // files, folders, the project row) asks the central rule, and its team
  // can_manage_project_roster. A refusal is the database's words with its code;
  // a DELETE a rule hides reaches no row and says nothing, as the cloud
  // adapter's `.delete().eq('id', …)` says nothing; an UPDATE it hides is
  // refused, as the cloud adapter's `.select().single()` refuses an answer of
  // no row (in PostgREST's words there; the rule's here).
  const seatOn = (projectId) => store.projectMembers.find(m => m.project_id === projectId && m.user_id === userId)?.project_role ?? null
  const centralRule = (projectId) => {
    const owner = projectOf(projectId)?.personal_owner_id
    if (owner) return owner === userId
    return appRole === 'admin' || appRole === 'manager' || ['manager', 'member'].includes(seatOn(projectId))
  }
  const itemsRule = (projectId) => centralRule(projectId)
    || (!projectOf(projectId)?.personal_owner_id && seatOn(projectId) === 'reviewer')
  const ownTask = (task) => !!task && task.assignee_id === userId && itemsRule(task.project_id)
  const taskLinkRule = (taskId) => { const t = findById(store.tasks, taskId); return centralRule(t?.project_id) || ownTask(t) }
  const rosterRule = (projectId) => !projectOf(projectId)?.personal_owner_id
    && (appRole === 'admin' || appRole === 'manager' || seatOn(projectId) === 'manager')
  const ruleError = (code, message) => { const err = new Error(`[supabase] ${message}`); err.code = code; return err }
  // Postgres' words; `using`: an upsert whose stored row its rule hides (ON CONFLICT DO UPDATE's check).
  const rlsRefused = (table, using = false) => ruleError('42501',
    `new row violates row-level security policy ${using ? '(USING expression) ' : ''}for table "${table}"`)
  // fn_move_and_trash_guard's two sentences (0151 §3b, 42501), and fn_trash_authz's one (0014; 0092), which
  // soft_delete_row and restore_soft_deleted raise with no ERRCODE: P0001, a plain RAISE's.
  const MOVED_ONLY = 'Only the managers and members of both projects can move this to another project.'
  const TRASHED_ONLY = 'Only the managers and members of this project can put it in the Trash or bring it back.'
  const TRASH_AUTHZ = 'not allowed to soft-delete or restore this row'
  const trashAuthz = (projectId) => { if (!centralRule(projectId)) throw ruleError('P0001', TRASH_AUTHZ) }
  // Each table's write rules (0150 §9; 0151): `insert` (INSERT's check), `using` (UPDATE's, on the stored row)
  // and `check` (UPDATE's, on the new row).
  const central = (r) => centralRule(r.project_id)
  const items = (r) => itemsRule(r.project_id)
  const WRITE_RULES = {
    central: { insert: central, using: central, check: central },
    items: { insert: items, using: items, check: items },
    // An asset the items rule changes stays out of the Trash (assets_update's check).
    assets: { insert: items, using: items, check: (r) => central(r) || (items(r) && !r.deleted_at) },
    // A task is created by the central rule only; the own-task arm keeps it the caller's and out of the Trash.
    tasks: {
      insert: central,
      using: (r) => central(r) || ownTask(r),
      check: (r) => central(r) || (r.assignee_id === userId && !r.deleted_at && items(r)),
    },
  }
  const ASSIGNABLE = ['assets', 'scenes', 'shots', 'levels', 'experiences']
  /**
   * One INSERT (no stored row) or UPDATE of a project's row, in the database's order: the INSERT rule on the row
   * an INSERT would add (an upsert's too, before its ON CONFLICT), the stored row's rule (an upsert's ON CONFLICT
   * names it), fn_move_and_trash_guard on the six tables it guards, the new row's rule, then (the five kinds) the
   * assignee's key and guard, AFTER both (0150 §2, §3; 0151 §3c), and only for an assignee set or changed, as the
   * key reads it: a member of the row's company (23503), active (23514).
   */
  function guardWrite(table, rules, stored, next, { upsert = false } = {}) {
    if ((!stored || upsert) && !rules.insert(next)) throw rlsRefused(table)
    if (stored) {
      if (!rules.using(stored)) throw rlsRefused(table, upsert)
      if ([...ASSIGNABLE, 'tasks'].includes(table)) {
        if (next.project_id !== stored.project_id && !(centralRule(stored.project_id) && centralRule(next.project_id))) {
          throw ruleError('42501', MOVED_ONLY)
        }
        if ((table === 'assets' || table === 'tasks') && !sameInstant(next.deleted_at, stored.deleted_at) && !centralRule(stored.project_id)) {
          throw ruleError('42501', TRASHED_ONLY)
        }
      }
      if (!rules.check(next)) throw rlsRefused(table)
    }
    const assignee = next.assignee_id ?? null
    if (!ASSIGNABLE.includes(table) || assignee === null || assignee === '' || (stored && assignee === (stored.assignee_id ?? null))) return
    const member = store.members.find(m => m.user_id === assignee && (m.workspace_id ?? workspaceId) === (next.workspace_id ?? workspaceId))
    if (!member) throw ruleError('23503', `insert or update on table "${table}" violates foreign key constraint "${table}_assignee_member_fkey"`)
    if (member.is_active === false) throw ruleError('23514', 'That person is no longer in this company.')
  }
  // The cloud's two writes of a row: an upsert (`.upsert(row)`: a new id inserts, a stored one is ON CONFLICT DO
  // UPDATE) and a patch (patchRow's `.update(fields).eq('id', id)`). A patch of no row is the store's to answer.
  const guardUpsert = (table, list, row, rules = WRITE_RULES.central) => {
    const stored = row?.id != null ? findById(list, row.id) : null
    guardWrite(table, rules, stored, stored ? { ...stored, ...row } : row, { upsert: true })
  }
  const guardPatch = (table, list, id, fields, rules = WRITE_RULES.central) => {
    const stored = findById(list, id)
    if (stored) guardWrite(table, rules, stored, { ...stored, ...fields })
  }
  // A scene, shot, level or experience (its table is its list's name in the store).
  const upsertItemRow = (table, row) => {
    guardUpsert(table, store[table], row, WRITE_RULES.items)
    return clone(upsert(store[table], row))
  }

  // S4b: the money gate, as can_access_project_money answers it (0037): a
  // workspace admin, or the project's manager. A reader who does not pass it
  // gets no money-gated row — an invoice (is_financial) or a Legal file — from
  // any file read, exactly as the cloud's RLS hides them (0038, 0088). The
  // default reviewer passes (Mara: admin and manager); `?fixtures=member`
  // does not.
  // S4d (0092): the LEGAL gate, as can_access_project_legal answers it — the
  // money gate OR a workspace manager (the project's own workspace; the
  // fixtures have one). A Legal row (isLegalRow: Legal and not an invoice —
  // files_legal_not_financial_chk) is readable past EITHER gate; an invoice
  // only past the money gate. `?fixtures=manager` is Mara as a workspace
  // manager holding a member seat: she sees the Legal file and not the
  // invoice, as the cloud's RLS answers her (0092).
  const passesMoneyGate = (projectId) => appRole === 'admin'
    || store.projectMembers.some(m => m.project_id === projectId && m.user_id === userId && m.project_role === 'manager')
  const passesLegalGate = (projectId) => passesMoneyGate(projectId) || appRole === 'manager'
  const isMoneyFile = (f) => !!f?.is_financial || isLegalFile(f)
  const isLegalRow = (f) => isLegalFile(f) && !f?.is_financial
  // MO1 (0111): moth_can_read_target's project arm. The personal arm has no admin leg.
  const mothProjectVisible = (p) => !!p && !p.deleted_at
    && (!p.is_private || p.created_by === userId || appRole === 'admin')
    && (!p.personal_owner_id || p.personal_owner_id === userId)
  const readableFiles = (rows) => rows.filter(f => !isMoneyFile(f) || passesMoneyGate(f.project_id) || (isLegalRow(f) && passesLegalGate(f.project_id)))

  // MO2 (0122, 0123): Moth's gates over the dataset, as _moth_target_eligible answers them.
  const MOTH_ITEM_TABLES = { phase: 'phases', asset: 'assets', task: 'tasks', scene: 'scenes', shot: 'shots', level: 'levels', experience: 'experiences' }
  const MOTH_TAG_WORDS = ['production', 'creative', 'reference', 'assets', 'code', 'shots', 'documentation']
  // A phase or task set aside by its bid version is not live, as 0122's reads leave it out.
  const mothRowLive = (kind, r) => !r.deleted_at && !((kind === 'phase' || kind === 'task') && r.set_aside_at)
  const mothItemRows = (projectId) => Object.entries(MOTH_ITEM_TABLES).flatMap(([kind, table]) =>
    (store[table] || []).filter(r => r.project_id === projectId && mothRowLive(kind, r)).map(row => ({ kind, row })))
  const mothItemLive = (kind, id, projectId) => {
    const table = MOTH_ITEM_TABLES[kind]
    return !!table && (store[table] || []).some(r => r.id === id && r.project_id === projectId && mothRowLive(kind, r))
  }
  const mothShownFiles = (projectId) => {
    const folders = store.folders.filter(f => f.project_id === projectId)
    const receipts = new Set(store.expenses.filter(e => e.project_id === projectId).flatMap(e => e.file_ids || []))
    return live(store.files.filter(f => f.project_id === projectId))
      .filter(f => !isMoneyFile(f) && !isMoneyKey(f.storage_path) && !receipts.has(f.id) && !moneyFolderChainLocked(f.folder_id, folders))
  }
  const mothTargetProject = (kind, id) => {
    if (kind === 'project') return projectOf(id) ? id : null
    if (kind === 'folder') return store.folders.find(f => f.id === id)?.project_id ?? null
    if (kind === 'file') return store.files.find(f => f.id === id)?.project_id ?? null
    const table = MOTH_ITEM_TABLES[kind]
    return table ? (store[table] || []).find(r => r.id === id)?.project_id ?? null : null
  }
  const mothTargetVisible = (kind, id) => {
    const pid = mothTargetProject(kind, id)
    if (!pid || !mothProjectVisible(projectOf(pid))) return false
    if (kind === 'project') return true
    // MO4 (0131): a folder in the trash is no target.
    if (kind === 'folder') return !store.folders.find(f => f.id === id)?.deleted_at && !moneyFolderChainLocked(id, store.folders.filter(f => f.project_id === pid))
    if (kind === 'file') return mothShownFiles(pid).some(f => f.id === id)
    return mothItemLive(kind, id, pid)
  }
  // 0151 (build 6): can_write_project lost its no-team line, so a project with
  // no team is the admins' and company managers' alone (centralRule, above).
  const mothProjectWritable = (p) => !!p && mothProjectVisible(p) && centralRule(p.id)
  const mothViewVisible = (v) => v.workspace_id === workspaceId
    && (v.scope_kind === 'project' ? mothProjectVisible(projectOf(v.project_id)) : v.owner_id === userId)
  const mothViewWritable = (v) => (v.scope_kind === 'project' ? mothProjectWritable(projectOf(v.project_id)) : v.owner_id === userId)
  const MOTH_ID_SHAPE = /[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/i
  const mothViewShapeProblem = (v) => {
    const okScope = (v.scope_kind === 'project' && v.project_id) || (v.scope_kind === 'aggregate' && !v.project_id)
    if (!okScope) throw tvError('42501', 'new row violates row-level security policy for table "moth_views"')
    if (typeof v.name !== 'string' || v.name !== v.name.trim() || v.name.length < 1 || v.name.length > 80 || /[\u0000-\u001f\u007f]/.test(v.name)) {
      throw tvError('23514', 'new row for relation "moth_views" violates check constraint "moth_views_name_chk"')
    }
    const text = JSON.stringify(v.config ?? {})
    if (!v.config || typeof v.config !== 'object' || Array.isArray(v.config) || text.length > 32768) {
      throw tvError('23514', 'new row for relation "moth_views" violates check constraint "moth_views_config_chk"')
    }
    if (MOTH_ID_SHAPE.test(text)) throw tvError('23514', 'new row for relation "moth_views" violates check constraint "moth_views_config_no_ids_chk"')
  }
  // moth_prefs(): what is stored, trusted for nothing: the last view only while it is a quick start or a view
  // this person sees, an opened folder only while Moth shows it to them, eight at most.
  const mothPrefsRead = () => {
    const cur = store.mothPrefs[workspaceId]
    if (!cur || typeof cur !== 'object') return {}
    const out = {}
    const lv = cur.last_view
    if (lv === 'q:tags' || lv === 'q:folders' || store.mothViews.some(v => v.id === lv && mothViewVisible(v))) out.last_view = lv
    if (typeof cur.first_visit_done === 'boolean') out.first_visit_done = cur.first_visit_done
    if (cur.appearance && typeof cur.appearance === 'object') {
      const a = cur.appearance
      out.appearance = {}
      if (typeof a.glow === 'string' && /^#[0-9a-f]{6}$/.test(a.glow)) out.appearance.glow = a.glow
      if (['contents', 'recency'].includes(a.size_by)) out.appearance.size_by = a.size_by
      if (['kind', 'file_type', 'tag', 'editor'].includes(a.colour_by)) out.appearance.colour_by = a.colour_by
      if (['auto', 'full', 'light'].includes(a.light)) out.appearance.light = a.light
    }
    if (Array.isArray(cur.recent)) {
      out.recent = cur.recent.filter(r => r && (r.k === 'folder' || r.k === 'project') && mothTargetVisible(r.k, r.id))
        .slice(0, 8).map(r => ({ k: r.k, id: r.id }))
    }
    return out
  }

  // MO3 (0125 to 0127): notes' tiers and trash, typed tags and relationships, as the cloud keeps them. One person
  // reads here (Mara, in the role `appRole` gives her), so no one else's personal note, tag or assignment is shown:
  // the seeded shared note is Theo's, and no one else's personal tags are seeded. A live admin is the admin role, as
  // is_live_workspace_admin reads the membership row.
  const liveAdmin = () => appRole === 'admin'
  const noteTier = (n) => n?.tier || 'personal'
  // A note in the trash is in no plain read (round A): its owner and live admins find it in the trash list.
  const noteSeen = (n) => !!n && n.workspace_id === workspaceId && !n.deleted_at
    && (n.owner_id === userId || noteTier(n) !== 'personal')
  // The owner changes their own, the company's standard aside; a live admin, any note that is not personal.
  const noteMayHandle = (n) => !!n && n.workspace_id === workspaceId
    && ((n.owner_id === userId && noteTier(n) !== 'company_standard') || (noteTier(n) !== 'personal' && liveAdmin()))
  const noteMayChange = (n) => noteSeen(n) && noteMayHandle(n)
  const noteGate = (id) => {
    const n = store.notes.find(x => x.id === id && x.workspace_id === workspaceId)
    return !!n && !n.deleted_at && (noteTier(n) !== 'personal' || n.owner_id === userId)
  }
  const noteListRow = (n) => {
    const { ydoc_state: _y, deleted_by: _d, ...rest } = n
    return { ...rest, tier: noteTier(n), deleted_at: n.deleted_at ?? null }
  }
  const mothTagSeen = (t) => !!t && t.workspace_id === workspaceId && (t.tier === 'company' || t.owner_id === userId)
  const mothTagMayChange = (t) => mothTagSeen(t) && (t.tier === 'company' ? liveAdmin() : t.owner_id === userId)
  const mtagGate = (id) => { const t = store.mothTags.find(x => x.id === id); return mothTagSeen(t) && !t.canonical_id }
  const mothTagNorm = (s) => String(s ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()
  const mothCut = (rows) => Object.defineProperty(rows, 'truncated', { value: true, enumerable: false })
  const MOTH_TAG_SHAPES = ['circle', 'square', 'diamond', 'triangle', 'hexagon', 'star']
  const MOTH_TAG_COLOURS = ['mist', 'amber', 'rose', 'violet', 'sky', 'teal', 'lime', 'sand']
  const MOTH_LINK_KINDS = ['project', 'folder', 'file', 'phase', 'asset', 'task', 'scene', 'shot', 'level', 'experience', 'note']
  const mothWords = (s, max) => typeof s === 'string' && s === s.trim() && s.length >= 1 && s.length <= max
    && !/[\u0000-\u001f\u007f]/.test(s)
  // Moth's gate for the kinds 0125 to 0127 add, and its writer's (moth_can_write_target).
  const mothSees = (kind, id) => (kind === 'note' ? noteGate(id) : kind === 'mtag' ? mtagGate(id) : mothTargetVisible(kind, id))
  const mothMayChange = (kind, id) => {
    if (kind === 'note') { const n = store.notes.find(x => x.id === id); return !!n && !n.deleted_at && noteMayChange(n) }
    if (!MOTH_LINK_KINDS.includes(kind) || !mothTargetVisible(kind, id)) return false
    return mothProjectWritable(projectOf(mothTargetProject(kind, id)))
  }
  const mothNameOf = (kind, id) => {
    if (kind === 'note') return store.notes.find(n => n.id === id)?.title ?? ''
    if (kind === 'project') return projectOf(id)?.title ?? ''
    if (kind === 'folder') { const f = store.folders.find(x => x.id === id); return f ? (f.label || f.slug || '') : '' }
    if (kind === 'file') return store.files.find(f => f.id === id)?.name ?? ''
    const row = (store[MOTH_ITEM_TABLES[kind]] || []).find(r => r.id === id)
    return (kind === 'task' ? row?.title : row?.name) ?? ''
  }
  // The text a typed link lives in (0127 §3): nine kinds' description, and five kinds' notes too, as the triggers read
  // it. The fake cloud runs the triggers when a read asks: each field's links whose key has left the words go, and a
  // key the writer reserved becomes a link of the first field that holds it, the reservation spent.
  const MOTH_TEXT_FIELDS = {
    project: ['description'], phase: ['description'], asset: ['description'], file: ['description'],
    task: ['description', 'notes'], scene: ['description', 'notes'], shot: ['description', 'notes'],
    level: ['description', 'notes'], experience: ['description', 'notes'],
  }
  const mothTextRows = (kind) => (kind === 'project' ? store.projects : kind === 'file' ? store.files : store[MOTH_ITEM_TABLES[kind]] || [])
  // The session review: as moth_mentions_apply does, a reservation the writer made in the last day and no field has
  // used becomes this field's and is kept, so its key links here again whenever its words come back (an undo, a cut
  // and paste within the field). A key that is another field's, or no one's, links nothing here.
  const mothReservedToday = (m) => Date.now() - Date.parse(m.created_at) < 86400000
  const mothMentionsApply = (kind, id, field, keys) => {
    store.mothRelationships = store.mothRelationships.filter(r => !(r.origin === 'inline' && r.source_type === kind
      && r.source_id === id && r.field === field && !keys.includes(r.mention_key)))
    for (const m of store.mothMentionReservations) {
      if (keys.includes(m.mention_key) && m.used_kind == null && m.created_by === userId && mothReservedToday(m)) {
        Object.assign(m, { used_kind: kind, used_id: id, used_field: field, used_at: now() })
      }
    }
    for (const key of keys) {
      const res = store.mothMentionReservations.find(m => m.mention_key === key && m.used_kind === kind && m.used_id === id && m.used_field === field)
      if (!res) continue
      if ((res.dest_type === kind && res.dest_id === id) || !mothSees(res.dest_type, res.dest_id)) continue
      if (store.mothRelationships.some(r => r.origin === 'inline' && r.source_type === kind && r.source_id === id
        && r.field === field && r.mention_key === key)) continue
      store.mothRelationships.push({
        id: crypto.randomUUID(), workspace_id: workspaceId, source_type: kind, source_id: id,
        dest_type: res.dest_type, dest_id: res.dest_id, label: null, origin: 'inline', field, mention_key: key,
        created_by: userId, created_at: now(),
      })
    }
  }
  const mothMentionsCatchUp = () => {
    for (const [kind, fields] of Object.entries(MOTH_TEXT_FIELDS)) {
      for (const row of mothTextRows(kind)) {
        for (const field of fields) {
          const keys = mentionKeys(row[field])
          const had = store.mothRelationships.some(r => r.origin === 'inline' && r.source_type === kind && r.source_id === row.id && r.field === field)
          if (keys.length || had) mothMentionsApply(kind, row.id, field, keys)
        }
      }
    }
  }
  const mothLinkRow = (r) => ({ id: r.id, source_kind: r.source_type, source_id: r.source_id, target_kind: r.dest_type,
    target_id: r.dest_id, label: r.label, origin: r.origin, field: r.field })
  const mothTagTypeRow = ({ workspace_id: _w, ...t }) => t
  const mothTagRow = ({ workspace_id: _w, norm: _n, ...t }) => t
  // The session review: a change the cloud makes to no row (a policy hid it, or it is gone) is refused in these words,
  // with 42501, as the cloud adapter says it (supabaseAdapter.js, mothNothingChanged): never a quiet null.
  const MOTH_TAG_UNCHANGED = 'That tag is not one you can change now, or it is no longer there.'
  const MOTH_TAG_NOT_DELETED = 'That tag is not one you can delete, or it is gone already.'
  const MOTH_TYPE_UNCHANGED = 'That type is not one you can change now, or it is no longer there.'
  const MOTH_TYPE_NOT_DELETED = 'That type is not one you can delete, or it is gone already.'
  const MOTH_LINK_UNCHANGED = 'That link is not one you can change: only a link drawn by hand takes a label, from someone who may change where it starts.'
  // fn_moth_tags_gone: a tag removed or retired takes its open nomination with it, as a withdrawal.
  const mothTagNominationsGone = (tagId) => {
    for (const x of store.mothTagNominations) if (x.tag_id === tagId && x.status === 'open') x.status = 'withdrawn'
  }

  // rabbit_private.moth_tag_fold: the assignments move (one the other tag already has, for the same owner, goes),
  // each keeping its tier and owner; a place of the folded dot becomes the other's where that view and owner have
  // none; and the folded tag, with anything folded into it before, stands for the other.
  const foldMothTag = (intoId, fromId) => {
    store.mothTagAssignments = store.mothTagAssignments.filter(a => !(a.tag_id === fromId && store.mothTagAssignments.some(b =>
      b.tag_id === intoId && b.target_type === a.target_type && b.target_id === a.target_id && b.owner_id === a.owner_id)))
    for (const a of store.mothTagAssignments) if (a.tag_id === fromId) a.tag_id = intoId
    for (const pl of store.mothPositions.filter(x => x.target_type === 'mtag' && x.target_id === fromId)) {
      const taken = store.mothPositions.some(q => q.view_id === pl.view_id && q.target_type === 'mtag' && q.target_id === intoId && q.owner_id === pl.owner_id)
      if (!taken) store.mothPositions.push({ ...pl, target_id: intoId, is_focus: false })
    }
    store.mothPositions = store.mothPositions.filter(x => !(x.target_type === 'mtag' && x.target_id === fromId))
    for (const tg of store.mothTags) if (tg.id === fromId || tg.canonical_id === fromId) tg.canonical_id = intoId
  }

  // 0090 (S5b): the set-aside stamp is written only by setAsideRows — never
  // by an ordinary write (the store MERGES, so a stale copy re-sent with
  // `set_aside_at: null` would bring a row back unasked) — and trashing a row
  // clears it: a trashed row is never also set aside (0090's guard).
  const unstamped = (row) => {
    if (!row || typeof row !== 'object' || !('set_aside_at' in row)) return row
    const { set_aside_at: _dropped, ...rest } = row
    return rest
  }
  const trash = (list, id) => {
    const row = softDelete(list, id, by)
    delete row.set_aside_at
    return row
  }

  // ── A task's items (FX2, migration 0096; VW1m, 0097): the fake cloud runs
  // the database's rules. An item names a row of its task's own project (the
  // composite keys: 23503), a task names an item once (the unique key: the
  // stored row is answered, as ON CONFLICT DO NOTHING then a read), a
  // trashed task's items are hidden and refused (the task hop: 42501), and
  // each task's asset_id / scene_id / shot_id is the OLDER APPS' COPY, its
  // first item of that kind in the stored order (0097 §4) — levels and
  // experiences have no column on the cloud. VW1m (2026-10-16, her batch 12
  // and 13 rulings): no item counts for more than another; an older app's
  // write of one column ADDS that item and never moves or replaces one (0097
  // §3); a task whose asset is in the trash stays (0097 §2: the screens hide
  // the item while it is there and show it again on restore, her Q-N4).
  const ITEM_ROWS = { asset: 'assets', scene: 'scenes', shot: 'shots', level: 'levels', experience: 'experiences' }
  const COLUMN_FIELDS = COLUMN_KINDS.map(k => KIND_FIELD[k])
  const itemError = (code, message) => { const err = new Error(`[supabase] ${message}`); err.code = code; return err }
  const liveTaskOf = (id) => { const t = findById(store.tasks, id); return t && !t.deleted_at ? t : null }
  const entityIn = (kind, id, projectId) => !!(store[ITEM_ROWS[kind]] || [])
    .find(r => r.id === id && r.project_id === projectId)
  const makeItem = (task) => (base) => ({
    id: newId(), project_id: task.project_id, workspace_id: workspaceId,
    created_at: now(), created_by: by, updated_at: now(), updated_by: by, ...base,
  })
  // `insert`: one row (planLegacyFieldWrite's) or a list (seedItemsFor's).
  function applyItemPlan(plan) {
    if (plan.remove.length) {
      const gone = new Set(plan.remove.map(i => i.id))
      store.taskItems = store.taskItems.filter(i => !gone.has(i.id))
    }
    for (const row of [].concat(plan.insert || [])) store.taskItems.push(row)
  }
  // 0097 §3 and §5 for a task row just written. Each of the three columns
  // the write CHANGED is an older app's write of one item (this app sends
  // none): ADD-ONLY against the value the column held (planLegacyFieldWrite:
  // a new value is added at the end of its kind, a cleared column removes
  // only the item it named, nothing moves). A NEW task's set columns become
  // its items (§5, 0096 §7c: templates, older apps). Another project's row
  // is refused before anything changes (the composite key). Then the written
  // kinds' columns read the copy again: an older app that writes asset B
  // over a task holding A reads A back, and the task holds A and B.
  function itemsAfterTaskWrite(before, after) {
    const task = findById(store.tasks, after.id)
    if (!task) return
    // The statement is refused whole, as the database rolls it back.
    const undo = () => {
      if (before) { for (const k of Object.keys(task)) delete task[k]; Object.assign(task, before) }
      else store.tasks = store.tasks.filter(t => t.id !== task.id)
    }
    // Build 6 (0150): task_items' rules ask the central rule. A write that came
    // through tasks_update's own-task arm (a reviewer's own task) has the
    // trigger's insert refused and its delete reach no row: the task keeps its
    // items, and each column reads its copy again.
    const itemsWritable = centralRule(task.project_id)
    const written = []
    for (const kind of COLUMN_KINDS) {
      const f = KIND_FIELD[kind]
      const was = before ? (before[f] ?? null) : null
      const is = task[f] == null || task[f] === '' ? null : task[f]
      if (before && String(was) === String(is)) continue
      if (!before && is == null) continue
      if (!itemsWritable && is != null
        && !store.taskItems.some(i => i.task_id === task.id && i.entity_type === kind && String(i.entity_id) === String(is))) {
        undo()
        throw rlsRefused('task_items')
      }
      if (is != null && !entityIn(kind, is, task.project_id)) {
        undo()
        throw itemError('23503', `insert or update on table "task_items" violates foreign key constraint "task_items_${kind}_fk"`)
      }
      written.push([kind, was, is])
    }
    for (const [kind, was, is] of written) {
      if (!itemsWritable) continue
      applyItemPlan(before
        ? planLegacyFieldWrite(store.taskItems, task.id, kind, is, was, makeItem(task))
        : { remove: [], insert: seedItemsFor(task, store.taskItems, makeItem(task), [KIND_FIELD[kind]]) })
    }
    if (written.length) syncTaskItemColumns(store, [task.id], written.map(([kind]) => kind))
  }
  // A load reconciles as the database's keys and 0096's backfill would have
  // it, and NEVER reorders (VW1m, 2026-10-16): an item whose task or whose
  // row is not in the store, or is another project's, and the second copy
  // of one (task, kind, entity), go (the cloud's CASCADEs, composite keys and
  // unique key); a column naming a same-project row its task has no item for
  // (a test or a variant that writes a task's columns straight into the
  // store) becomes an item, as the backfill made them (seedItemsFor); then
  // every column reads the copy. An item whose row is in the TRASH stays:
  // the screens hide it, and it shows again on restore (her Q-N4).
  function reconcileTaskItems(projectId) {
    const tasksHere = new Map(store.tasks.filter(t => t.project_id === projectId).map(t => [t.id, t]))
    const keep = new Set()
    const seen = new Set()
    for (const i of store.taskItems.filter(x => x.project_id === projectId).sort(compareItems)) {
      const key = `${i.task_id}|${i.entity_type}|${i.entity_id}`
      if (!tasksHere.has(i.task_id) || !isItemKind(i.entity_type) || !entityIn(i.entity_type, i.entity_id, projectId) || seen.has(key)) continue
      seen.add(key)
      keep.add(i.id)
    }
    store.taskItems = store.taskItems.filter(i => i.project_id !== projectId || keep.has(i.id))
    for (const t of tasksHere.values()) {
      const seeds = seedItemsFor(t, store.taskItems, makeItem(t), COLUMN_FIELDS)
        .filter(i => entityIn(i.entity_type, i.entity_id, projectId))
      applyItemPlan({ remove: [], insert: seeds })
    }
    syncTaskItemColumns(store, [...tasksHere.keys()])
  }
  // A hard delete's CASCADE: the row's items leave every task, and each task
  // that had one reads its copy again (0097 §3, §4: the next item in the
  // stored order, or none).
  function sweepTaskItemsOf(kind, id) {
    const touched = store.taskItems.filter(i => i.entity_type === kind && i.entity_id === id).map(i => i.task_id)
    if (!touched.length) return
    store.taskItems = store.taskItems.filter(i => !(i.entity_type === kind && i.entity_id === id))
    syncTaskItemColumns(store, touched, [kind])
  }

  // ── Folders (shared by the folder methods and entity creation) ─────────────
  function folderByPath(projectId, path) {
    return store.folders.find(f => f.project_id === projectId && f.path === path) || null
  }
  function materialiseFolder(projectId, planned) {
    const existing = folderByPath(projectId, planned.path)
    if (existing) return existing
    // folders_insert asks the central rule (build 6: a reviewer's new asset is saved without its folder).
    if (!centralRule(projectId)) throw rlsRefused('folders')
    const parent = planned.parentPath == null ? null : folderByPath(projectId, planned.parentPath)
    const row = {
      id: newId(), project_id: projectId, workspace_id: workspaceId,
      parent_id: parent ? parent.id : null,
      kind: planned.kind, entity_type: planned.entityType,
      asset_id: null, scene_id: null, shot_id: null, level_id: null, experience_id: null,
      slug: planned.slug, label: planned.label, path: planned.path,
      sort_order: store.folders.filter(f => f.project_id === projectId).length,
      created_at: now(), created_by: by, updated_at: now(), updated_by: by,
    }
    for (const col of Object.values(ENTITY_FK_COLUMN)) if (planned[col]) row[col] = planned[col]
    store.folders.push(row)
    return row
  }

  // ── Takes: one primary per shot, contiguous positions ──────────────────────
  function normaliseTakes(shotId) {
    const rows = store.shotTakes.filter(t => t.shot_id === shotId).sort((a, b) => a.position - b.position)
    if (rows.length && !rows.some(t => t.role === PRIMARY)) rows[0].role = PRIMARY
    let seenPrimary = false
    rows.forEach((t, i) => {
      if (t.role === PRIMARY) { if (seenPrimary) t.role = 'alt'; seenPrimary = true }
      t.position = i
    })
  }
  function takesAnswer(affectedShotIds, extra = {}) {
    const fileIds = new Set(store.binFiles.map(f => f.id))
    const shotIds = new Set(store.shots.map(s => s.id))
    const liveTakes = store.shotTakes.filter(t => fileIds.has(t.bin_file_id) && shotIds.has(t.shot_id))
    const orphanTakes = store.shotTakes.filter(t => !fileIds.has(t.bin_file_id) || !shotIds.has(t.shot_id))
    return { affectedShotIds: [...new Set(affectedShotIds)], shotTakes: clone(liveTakes), orphanTakes: clone(orphanTakes), ...extra }
  }
  const binFilesWithOnline = () => store.binFiles.map(withOnline)

  // ── Shot lists (0084) ──────────────────────────────────────────────────────
  // A trashed project hides its lists in the cloud (the SELECT hop to a LIVE
  // project), so every shot-list write treats it as absent.
  const liveProject = (id) => { const p = id ? projectOf(id) : null; return p && !p.deleted_at ? p : null }
  const listIn = (projectId, listId) => store.shotLists.find(l => l.id === listId && l.project_id === projectId) || null

  /**
   * Rule 8: deleting a scene or a shot takes its items out of EVERY list and
   * unlinks the tasks that pointed at it — what the cloud's FKs do (items
   * ON DELETE CASCADE, tasks SET NULL). Edits keep their items (D17: a deleted
   * shot shows as "Missing shot"), and assets.scene_ids / shot_ids are NOT
   * swept (arrays are not FKs; the cloud leaves them too).
   *
   * EVERY list includes ARCHIVED ones, on purpose: in the cloud this is the
   * FK's CASCADE (D3: one shared scene / shot row), which reaches every list.
   * Since round 2 an archived list's membership is writable anyway (R2-1),
   * so the undo of this delete can put the items back (listForItems below).
   */
  function sweepShotListLinks(column, id) {
    store.shotListItems = store.shotListItems.filter(i => i[column] !== id)
    for (const t of store.tasks) if (t[column] === id) { t[column] = null; t.updated_at = now() }
  }

  /**
   * The list a membership write names, or the 404. An ARCHIVED list is
   * returned like any other: replace, upsert, reorder and delete of its items
   * are allowed (review round 2, R2-1, reverting round 1's addendum B). The
   * freeze made "delete a scene, Ctrl+Z" drop the scene from every archived
   * list for good — the CASCADE took it out and the undo could not put it
   * back — and it guarded little, since under D8 the same writers may rewrite
   * the ACTIVE list. 0084's shot_list_items policies no longer freeze it
   * either. The PROVIDER still refuses the UI verbs on an archived list
   * (requireEditableShotList); undo and restore paths write through here.
   */
  function listForItems(projectId, listId) {
    const list = liveProject(projectId) ? listIn(projectId, listId) : null
    if (!list) throw missing('shot list not found')
    return list
  }

  /**
   * Validate a membership payload for one list and plan the rows it writes —
   * the part replace_shot_list_items() and upsert_shot_list_items() share
   * (0084 §10d / §10e). Nothing is written here, so any refusal leaves the
   * store as it was (all-or-nothing). A missing position is the item's index
   * (COALESCE(position, ord - 1)). An id that belongs to ANOTHER list's item
   * is dropped from the plan — not written, not returned — which is the
   * database's ON CONFLICT (id) DO UPDATE ... WHERE same list; the item is
   * still validated first, in the Local Server's order.
   */
  function planItemWrites(projectId, listId, items) {
    if (!Array.isArray(items)) throw invalid(ITEM.notArray)
    const sceneIds = new Set(store.scenes.filter(s => s.project_id === projectId).map(s => s.id))
    const shotIds = new Set(store.shots.filter(s => s.project_id === projectId).map(s => s.id))
    const elsewhere = new Set(store.shotListItems.filter(r => r.shot_list_id !== listId).map(r => r.id))
    const seenIds = new Set()
    const planned = []
    items.forEach((it, i) => {
      if (!isPlainObject(it)) throw invalid(ITEM.shape)
      const scene_id = present(it.scene_id) ? String(it.scene_id) : null
      const shot_id = present(it.shot_id) ? String(it.shot_id) : null
      if ((scene_id === null) === (shot_id === null)) throw invalid(ITEM.shape)
      if (scene_id ? !sceneIds.has(scene_id) : !shotIds.has(shot_id)) throw invalid(ITEM.foreign)
      const position = it.position != null ? it.position : i
      if (!Number.isInteger(position) || position < 0) throw invalid(ITEM.position)
      const id = present(it.id) ? String(it.id) : null
      if (id && elsewhere.has(id)) return
      if (id) {
        // Not in the contract's list: the database answers two rows with one
        // id with "ON CONFLICT DO UPDATE command cannot affect row a second
        // time", so it is refused here by name rather than keeping the last.
        if (seenIds.has(id)) throw invalid(ITEM.idTwice)
        seenIds.add(id)
      }
      planned.push({ id, scene_id, shot_id, position })
    })
    return planned
  }

  /** 0084's two partial unique indexes: a list holds each scene and each shot once. */
  function assertEachOnce(rows) {
    const seen = new Set()
    for (const r of rows) {
      const key = r.scene_id ? `scene:${r.scene_id}` : `shot:${r.shot_id}`
      if (seen.has(key)) throw conflict(ITEM.once)
      seen.add(key)
    }
  }

  /**
   * Planned rows to stored rows. An id of THIS list keeps its row (created_at
   * kept, updated_at bumped as fn_audit_touch bumps it on the ON CONFLICT
   * update); an unknown id is inserted with that id; no id mints one.
   */
  function materialiseItems(list, planned) {
    const at = now()
    const own = new Map(store.shotListItems.filter(r => r.shot_list_id === list.id).map(r => [r.id, r]))
    return planned.map(({ id, ...fields }) => {
      const kept = id ? own.get(id) : null
      return kept
        ? { ...kept, ...fields, updated_at: at, updated_by: by }
        : {
          id: id || newId(), shot_list_id: list.id, project_id: list.project_id,
          workspace_id: list.workspace_id ?? workspaceId, ...fields,
          created_at: at, created_by: by, updated_at: at, updated_by: by,
        }
    })
  }

  /**
   * archive_shot_list() / archive_edit(): archived=true keeps an existing
   * archived_at / archived_by (idempotent) or stamps now and the caller;
   * false clears both. A call that changes nothing writes nothing and hands
   * the row back unchanged (0084 §10b's "no-op").
   */
  function setArchived(list, row, on) {
    const archived_at = on ? (row.archived_at ?? now()) : null
    const archived_by = on ? (row.archived_by ?? by) : null
    if (archived_at === (row.archived_at ?? null) && archived_by === (row.archived_by ?? null)) return row
    return patch(list, row.id, { archived_at, archived_by, updated_by: by })
  }

  // ── Custom table views and groupings (VW1c, migration 0098) ────────────────
  // The fake cloud keeps 0098's rules and answers as the cloud ADAPTER does
  // (adapters/index.js's typedef): its statuses, its codes (the SQLSTATEs it
  // keeps on err.code) and its words. A write meets the database's checks in
  // the database's order — a type it cannot read, then the BEFORE triggers
  // (the cap, the pin, the grouping's ids' check), then the policy, then the
  // NOT NULLs and the CHECKs (Postgres tests those by name), then the keys.
  //
  // WHO MAY WRITE: the fixtures model no roles for these writes (they sign in
  // as Mara, a workspace admin and the project's manager — see the shot lists'
  // note below; build 6's rules, guardWrite above, cover the project's rows,
  // not its views), so can_write_project is taken as true here and a conditional
  // write is never 'filtered'. A project that is gone or in the trash is out
  // of the policy's reach, as on the cloud (the policies' hop to a live
  // project): its views and groupings are not visible, and a write is refused.
  const tvError = (code, message) => { const err = new Error(message); err.code = code; return err }
  const viewsIn = (projectId) => (liveProject(projectId) ? store.tableViews.filter(v => v.project_id === projectId) : [])
  const groupingsIn = (projectId) => (liveProject(projectId) ? store.itemGroupings.filter(g => g.project_id === projectId) : [])
  const visibleView = (id) => { const v = findById(store.tableViews, id); return v && liveProject(v.project_id) ? v : null }
  // `position` is an INTEGER column: a value it cannot read is refused before
  // anything else (22P02), as PostgREST hands it to Postgres.
  function positionUnreadable(position) {
    return position !== undefined && !Number.isInteger(position)
      ? tvError('22P02', `[supabase] invalid input syntax for type integer: "${position}"`)
      : null
  }
  // The NOT NULLs, then the CHECKs by name: config, name, position, table_key.
  function viewRowRefusal(row) {
    for (const col of ['name', 'config']) {
      if (row[col] == null) return tvError('23502', `[supabase] null value in column "${col}" of relation "table_views" violates not-null constraint`)
    }
    const problem = viewConfigProblem(row.config) || viewNameProblem(row.name)
      || (row.position < 0 ? TABLE_VIEWS_SENTENCES.position : null)
      || (isTableKey(row.table_key) ? null : TABLE_VIEWS_SENTENCES.tableKey)
    return problem ? tvError('23514', problem) : null
  }
  // A conditional write that wrote nothing: the row read once, as the cloud
  // adapter reads it (no row: deleted; another revision or name: changed).
  // The third answer, 'filtered', needs a policy that refuses Mara: never here.
  function tableViewMiss(row, opts) {
    if (!row) return { status: 'deleted' }
    const otherRevision = opts?.expectRevision != null && String(row.revision) !== String(opts.expectRevision)
    const otherName = opts?.expectName != null && row.name !== opts.expectName
    return { status: otherRevision || otherName ? 'changed' : 'filtered', row: clone(row) }
  }
  // 0098 §5's sweep, for a row deleted for good: its id leaves every grouping
  // of its kind in its project; a grouping left empty, or naming another's
  // set, goes (the model's planForgetItem, in the cloud loop's id order); one
  // that shrinks is stamped as fn_audit_touch stamps an UPDATE (now, and the
  // person whose delete it was). An asset in the TRASH is not deleted, and
  // changes nothing (her Q-N4).
  function sweepGroupingsOf(kind, id, projectId) {
    const here = store.itemGroupings.filter(g => g.project_id === projectId)
    const { remove: gone, update } = planForgetItem(here, kind, id)
    if (!gone.length && !update.length) return
    const out = new Set(gone)
    const shrunk = new Map(update.map(u => [u.id, u.entity_ids]))
    const at = now()
    store.itemGroupings = store.itemGroupings.filter(g => !out.has(g.id))
      .map(g => (shrunk.has(g.id) ? { ...g, entity_ids: shrunk.get(g.id), updated_at: at, updated_by: by } : g))
  }

  const adapter = {
    mode: 'fixtures',

    async status() {
      return { online: true, lastSyncAt: new Date(), error: null }
    },

    // FX11: the connection dot's question, answered in memory — there is no
    // database and no storage to ask. `connection` is store.connectionFixtureMode
    // (`?connection=files-down|offline`); the default answers both parts.
    async connectionProbe() {
      return { database: connection !== 'offline', files: connection === null }
    },

    // ── Projects ─────────────────────────────────────────────────────────────
    async listProjects() {
      return clone(live(store.projects).filter(p => !p.personal_owner_id))
    },
    // MO1 (0110): the cloud's four, as its RLS and RPCs answer them.
    async supportsPersonalSpaces() { return true },
    async listPersonalSpaces() {
      return clone(live(store.projects)
        .filter(p => p.personal_owner_id && (appRole === 'admin' || p.personal_owner_id === userId))
        .map(({ id, title, personal_owner_id, folder_slug, updated_at }) => ({ id, title, personal_owner_id, folder_slug, updated_at })))
    },
    async ensurePersonalSpace() {
      const mine = store.projects.find(p => p.personal_owner_id === userId)
      if (mine) return mine.id
      const row = upsert(store.projects, stampBy({
        workspace_id: workspaceId, title: 'Personal space', is_private: true, status: 'active',
        personal_owner_id: userId, folder_slug: `Personal_${String(userId).replace(/-/g, '')}`, created_by: userId,
      }))
      store.projectMembers.push({ project_id: row.id, user_id: userId, workspace_id: workspaceId, project_role: 'manager' })
      return row.id
    },
    async recordPersonalSpaceOpened(projectId) {
      const space = projectOf(projectId)
      if (appRole !== 'admin' || !space?.personal_owner_id || space.personal_owner_id === userId) {
        const err = new Error('only an admin opening another person\'s personal space is recorded')
        err.code = '42501'
        throw err
      }
      store.personalSpaceOpens.push({ project_id: projectId, owner_user_id: space.personal_owner_id, actor_user_id: userId, at: now() })
    },
    // MO1 (0111): Moth's three reads, as the cloud's answer them: the same rows
    // for every role, no money, no Legal, no one else's personal space.
    async listMothIslands() {
      const seatOf = (id) => store.projectMembers.find(m => m.project_id === id && m.user_id === userId)
      const staffed = (id) => store.projectMembers.some(m => m.project_id === id)
      const mine = (p) => p.personal_owner_id === userId
      return clone(live(store.projects).filter(mothProjectVisible)
        .sort((a, b) => Number(mine(b)) - Number(mine(a)) || String(a.title).localeCompare(String(b.title)) || String(a.id).localeCompare(String(b.id)))
        .map(p => ({
          id: p.id,
          title: p.title,
          is_personal: !!p.personal_owner_id,
          is_mine: mine(p),
          is_private: !!p.is_private,
          my_project_role: seatOf(p.id)?.project_role ?? null,
          is_staffed: staffed(p.id),
          can_write: centralRule(p.id), // 0151: no no-team opening
          updated_at: p.updated_at,
        })))
    },
    // Where the open project is on the office server, for its banner: `?storage=network` gives it a folder.
    async mothIslandFolder(projectId) {
      const project = projectOf(projectId)
      return { id: projectId, folder_root: project?.folder_root ?? null, personal_owner_id: project?.personal_owner_id ?? null }
    },
    async listMothFolders(projectId) {
      if (!mothProjectVisible(projectOf(projectId))) return []
      const rows = store.folders.filter(f => f.project_id === projectId)
      return clone(rows.filter(f => !f.deleted_at && !moneyFolderChainLocked(f.id, rows)).sort((a, b) => a.path.localeCompare(b.path)))
    },
    async listMothFiles(projectId, after = null, limit = 500) {
      if (!mothProjectVisible(projectOf(projectId))) return []
      const folders = store.folders.filter(f => f.project_id === projectId)
      const receipts = new Set(store.expenses.filter(e => e.project_id === projectId).flatMap(e => e.file_ids || []))
      return clone(live(store.files.filter(f => f.project_id === projectId))
        .filter(f => !isMoneyFile(f) && !isMoneyKey(f.storage_path) && !receipts.has(f.id) && !moneyFolderChainLocked(f.folder_id, folders))
        .filter(f => after == null || String(f.id) > String(after))
        .sort((a, b) => String(a.id).localeCompare(String(b.id)))
        .slice(0, Math.min(Math.max(Number(limit) || 500, 1), 1000))
        .map(({ is_financial: _flag, created_by: _by, ...row }) => row))
    },
    // MO2 (0122): a project's items and the relationships the dataset stores, as moth_project_items and
    // moth_project_links answer them: live rows of a project Moth shows, both ends of every line checked.
    async listMothItems(projectId) {
      if (!mothProjectVisible(projectOf(projectId))) return { items: [], truncated: false }
      return { truncated: false, items: clone(mothItemRows(projectId).map(({ kind, row }) => ({
        kind,
        id: row.id,
        name: String((kind === 'task' ? row.title : row.name) ?? '').slice(0, 300),
        parent_kind: kind === 'phase' && row.parent_phase_id && mothItemLive('phase', row.parent_phase_id, projectId) ? 'phase'
          : kind === 'shot' && row.scene_id && mothItemLive('scene', row.scene_id, projectId) ? 'scene' : null,
        parent_id: kind === 'phase' && row.parent_phase_id && mothItemLive('phase', row.parent_phase_id, projectId) ? row.parent_phase_id
          : kind === 'shot' && row.scene_id && mothItemLive('scene', row.scene_id, projectId) ? row.scene_id : null,
        updated_at: row.updated_at ?? null,
      })).sort((a, b) => a.kind.localeCompare(b.kind) || String(a.id).localeCompare(String(b.id)))) }
    },
    async listMothLinks(projectId) {
      if (!mothProjectVisible(projectOf(projectId))) return { links: [], truncated: false }
      const out = new Map()
      const add = (sk, sid, tk, tid, lk) => {
        if (!tid || !mothItemLive(tk, tid, projectId)) return
        const key = `${sk}|${sid}|${tk}|${tid}`
        const was = out.get(key)
        if (!was || lk < was.link) out.set(key, { source_kind: sk, source_id: sid, target_kind: tk, target_id: tid, link: lk })
      }
      for (const ti of store.taskItems.filter(x => x.project_id === projectId)) {
        if (mothItemLive('task', ti.task_id, projectId)) add('task', ti.task_id, ti.entity_type, ti.entity_id, 'task_item')
      }
      for (const tk of live(store.tasks.filter(x => x.project_id === projectId))) {
        add('task', tk.id, 'asset', tk.asset_id, 'task_asset')
        add('task', tk.id, 'scene', tk.scene_id, 'task_scene')
        add('task', tk.id, 'shot', tk.shot_id, 'task_shot')
        add('task', tk.id, 'phase', tk.phase_id, 'task_phase')
      }
      for (const a of live(store.assets.filter(x => x.project_id === projectId))) {
        add('asset', a.id, 'phase', a.phase_id, 'asset_phase')
        for (const id of a.scene_ids || []) add('asset', a.id, 'scene', id, 'asset_scene')
        for (const id of a.shot_ids || []) add('asset', a.id, 'shot', id, 'asset_shot')
        for (const id of a.level_ids || []) add('asset', a.id, 'level', id, 'asset_level')
        for (const id of a.experience_ids || []) add('asset', a.id, 'experience', id, 'asset_experience')
      }
      const folders = store.folders.filter(x => x.project_id === projectId)
      for (const fo of folders.filter(x => x.kind === 'entity' && !moneyFolderChainLocked(x.id, folders))) {
        const col = { asset: 'asset_id', scene: 'scene_id', shot: 'shot_id', level: 'level_id', experience: 'experience_id' }[fo.entity_type]
        if (col) add('folder', fo.id, fo.entity_type, fo[col], 'folder_item')
      }
      return { truncated: false, links: clone([...out.values()].sort((a, b) => [a.source_kind, a.source_id, a.target_kind, a.target_id].join('|').localeCompare([b.source_kind, b.source_id, b.target_kind, b.target_id].join('|')))) }
    },
    async listMothFileFacts(projectId, after = null, limit = 1000) {
      if (!mothProjectVisible(projectOf(projectId))) return []
      const item = (kind, id) => (id && mothItemLive(kind, id, projectId) ? id : null)
      return clone(mothShownFiles(projectId)
        .filter(f => after == null || String(f.id) > String(after))
        .sort((a, b) => String(a.id).localeCompare(String(b.id)))
        .slice(0, Math.min(Math.max(Number(limit) || 1000, 1), 1000))
        .map(f => ({
          file_id: f.id, editor_id: f.updated_by ?? f.created_by ?? null,
          phase_id: item('phase', f.phase_id), asset_id: item('asset', f.asset_id), task_id: item('task', f.task_id),
          scene_id: item('scene', f.scene_id), shot_id: item('shot', f.shot_id), level_id: item('level', f.level_id),
          experience_id: item('experience', f.experience_id),
        })))
    },

    // MO2 (0123): saved views, their places and the person's Moth settings, as the cloud keeps them.
    async listMothViews() {
      return clone(store.mothViews.filter(mothViewVisible).sort((a, b) => a.position - b.position || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)))
    },
    async createMothView({ scopeKind, projectId = null, name, config = {}, position = 0 }) {
      mothViewShapeProblem({ scope_kind: scopeKind, project_id: scopeKind === 'project' ? projectId : null, name, config })
      if (!Number.isInteger(position) || position < 0) throw tvError('23514', 'new row for relation "moth_views" violates check constraint "moth_views_position_chk"')
      const row = {
        id: crypto.randomUUID(),
        workspace_id: workspaceId,
        scope_kind: scopeKind,
        project_id: scopeKind === 'project' ? projectId : null,
        owner_id: scopeKind === 'aggregate' ? userId : null,
        name,
        position,
        revision: 1,
        config: clone(config),
        created_at: now(),
        updated_at: now(),
        updated_by: userId,
      }
      if (!mothViewWritable(row)) throw tvError('42501', 'new row violates row-level security policy for table "moth_views"')
      const count = store.mothViews.filter(v => (row.scope_kind === 'project' ? v.project_id === row.project_id : v.owner_id === userId && v.scope_kind === 'aggregate')).length
      if (count >= 200) throw tvError('54000', 'At most 200 saved views here.')
      store.mothViews.push(row)
      return clone(row)
    },
    async updateMothView(id, { name, config, position } = {}, revision = null) {
      const row = store.mothViews.find(v => v.id === id)
      if (!row || !mothViewVisible(row) || !mothViewWritable(row)) return null
      if (revision != null && row.revision !== revision) return null
      const next = { ...row, ...(name !== undefined ? { name } : {}), ...(config !== undefined ? { config: clone(config) } : {}),
        ...(position !== undefined ? { position } : {}) }
      mothViewShapeProblem(next)
      if (config !== undefined && JSON.stringify(config) !== JSON.stringify(row.config)) next.revision = row.revision + 1
      next.updated_at = now()
      next.updated_by = userId
      Object.assign(row, next)
      return clone(row)
    },
    async deleteMothView(id) {
      const row = store.mothViews.find(v => v.id === id)
      if (!row || !mothViewVisible(row) || !mothViewWritable(row)) return { removed: false }
      store.mothViews = store.mothViews.filter(v => v.id !== id)
      store.mothPositions = store.mothPositions.filter(p => p.view_id !== id)
      return { removed: true }
    },
    async listMothPositions(viewId) {
      const view = store.mothViews.find(v => v.id === viewId)
      if (!view || !mothViewVisible(view)) return []
      return clone(store.mothPositions
        .filter(p => p.view_id === viewId && (p.owner_id == null || p.owner_id === userId)
          && (p.target_type === 'tag' || mothSees(p.target_type, p.target_id)))
        .map(({ view_id: _v, owner_id: owner, ...p }) => ({ ...p, mine: owner != null })))
    },
    async putMothPositions(viewId, places) {
      // As the cloud's adapter: a list longer than the server's 1,000 goes a thousand at a time.
      if (Array.isArray(places) && places.length > 1000) {
        let n = 0
        for (let i = 0; i < places.length; i += 1000) n += await this.putMothPositions(viewId, places.slice(i, i + 1000))
        return n
      }
      const view = store.mothViews.find(v => v.id === viewId)
      if (!Array.isArray(places) || places.length > 1000) throw tvError('22023', 'Places come as a list of at most 1,000.')
      if (!view || !mothViewVisible(view)) throw tvError('23503', 'insert or update on table "moth_layout_positions" violates foreign key constraint "moth_layout_positions_view_fk"')
      const personal = !!projectOf(view.project_id)?.personal_owner_id
      const owner = view.scope_kind === 'aggregate' || personal ? userId : null
      if (owner == null && !mothViewWritable(view)) throw tvError('42501', 'Only those who may change this project may move its shared places.')
      for (const p of places) {
        const bad = !p || typeof p.t !== 'string' || !Number.isFinite(p.x) || !Number.isFinite(p.y)
          || (p.t === 'tag' ? typeof p.tag !== 'string' || 'id' in p : !/^[0-9a-f-]{36}$/i.test(String(p.id ?? '')) || 'tag' in p)
          || ['pinned', 'open', 'focus'].some(k => k in p && typeof p[k] !== 'boolean')
        if (bad) throw tvError('22023', 'A place is not of the right shape.')
        if (Math.abs(p.x) > 1e7 || Math.abs(p.y) > 1e7) throw tvError('23514', 'new row for relation "moth_layout_positions" violates check constraint "moth_layout_positions_xy_chk"')
        if (p.t === 'tag' ? !MOTH_TAG_WORDS.includes(p.tag) : !mothSees(p.t, p.id)) {
          throw tvError(p.t === 'tag' ? '23514' : '23503', p.t === 'tag'
            ? 'new row for relation "moth_layout_positions" violates check constraint "moth_layout_positions_tag_chk"'
            : `insert or update on table "moth_layout_positions" violates foreign key constraint "moth_layout_positions_${p.t}_ref_fk"`)
        }
        // 0126: a note and a typed tag belong to no project, so a project's view keeps their places too.
        if (view.scope_kind === 'project' && !['tag', 'note', 'mtag'].includes(p.t) && mothTargetProject(p.t, p.id) !== view.project_id) {
          throw tvError('23514', 'A project\'s view keeps the places of that project\'s things only.')
        }
      }
      // 0124 (MO2-10), as the server: a target named twice is one place, the last naming it, folded first; only then
      // is a focus counted, and the old one cleared.
      const seen = new Set()
      const folded = []
      for (const p of [...places].reverse()) {
        const key = `${p.t}|${String(p.id ?? '').toLowerCase()}|${p.tag ?? ''}`
        if (seen.has(key)) continue
        seen.add(key)
        folded.push(p)
      }
      if (folded.filter(p => p.focus === true).length > 1) throw tvError('22023', 'A view has one focus at most.')
      if (folded.some(p => p.focus === true)) {
        for (const r of store.mothPositions) if (r.view_id === viewId && r.owner_id === owner) r.is_focus = false
      }
      let written = 0
      for (const p of folded) {
        const was = store.mothPositions.find(r => r.view_id === viewId && r.owner_id === owner && r.target_type === p.t
          && (r.target_id ?? null) === (p.id ?? null) && (r.target_tag ?? null) === (p.tag ?? null))
        const row = was || { view_id: viewId, target_type: p.t, target_id: p.id ?? null, target_tag: p.tag ?? null, owner_id: owner }
        Object.assign(row, { x: p.x, y: p.y, pinned: !!p.pinned, is_open: !!p.open, is_focus: !!p.focus })
        if (!was) store.mothPositions.push(row)
        written++
      }
      return written
    },
    async clearMothPositions(viewId) {
      const view = store.mothViews.find(v => v.id === viewId)
      if (!view || !mothViewVisible(view)) throw tvError('23503', 'insert or update on table "moth_layout_positions" violates foreign key constraint "moth_layout_positions_view_fk"')
      const personal = !!projectOf(view.project_id)?.personal_owner_id
      const owner = view.scope_kind === 'aggregate' || personal ? userId : null
      if (owner == null && !mothViewWritable(view)) throw tvError('42501', 'Only those who may change this project may clear its shared places.')
      const before = store.mothPositions.length
      store.mothPositions = store.mothPositions.filter(r => !(r.view_id === viewId && r.owner_id === owner))
      return before - store.mothPositions.length
    },
    async getMothPrefs() {
      return clone(mothPrefsRead())
    },
    async setMothPrefs(patch) {
      const keys = ['last_view', 'first_visit_done', 'appearance', 'recent']
      if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).some(k => !keys.includes(k))) {
        throw tvError('22023', 'Moth has no setting of that name.')
      }
      const cur = store.mothPrefs[workspaceId] || {}
      store.mothPrefs[workspaceId] = {
        ...cur,
        ...patch,
        appearance: { ...(cur.appearance || {}), ...(patch.appearance || {}) },
        at: Date.now(),
      }
      return clone(mothPrefsRead())
    },
    // MO3 (0125 to 0127): Moth's notes, typed tags, nominations and relationships, as the cloud answers them.
    // Round 2: a list cut at its bound says so as the cloud's does, `truncated` out of sight on the array, set on the
    // copy handed out (structuredClone leaves a hidden property behind). A full 5,000 notes is the cloud's sign of one.
    async listMothNotes() {
      const rows = clone(store.notes.filter(n => noteSeen(n) && !n.deleted_at && noteGate(n.id))
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id))
        .slice(0, 5000)
        .map(n => ({ id: n.id, title: String(n.title ?? '').slice(0, 300), tier: noteTier(n), is_mine: n.owner_id === userId, updated_at: n.updated_at })))
      return rows.length >= 5000 ? mothCut(rows) : rows
    },
    async syncNoteMentions(noteId, version, keys) {
      if (!mothMayChange('note', noteId)) throw tvError('42501', 'That note is not one you can change.')
      if (!Number.isInteger(version) || !Array.isArray(keys) || keys.length > 2000 || keys.some(k => !isMentionKey(k))) {
        throw tvError('22023', 'A note\'s links come with the version they were read from, as a list of at most 2,000 keys.')
      }
      if (store.notes.find(n => n.id === noteId)?.version !== version) return false
      mothMentionsApply('note', noteId, 'body', [...new Set(keys)])
      return true
    },
    async listMothTagTypes() {
      return clone(store.mothTagTypes.filter(mothTagSeen).map(mothTagTypeRow).sort((a, b) => a.name.localeCompare(b.name)))
    },
    async createMothTagType({ tier, name, shape = 'circle', colour = 'mist' }) {
      const row = { id: crypto.randomUUID(), workspace_id: workspaceId, tier, owner_id: tier === 'personal' ? userId : null,
        name, shape, colour, retired_at: null, updated_at: now() }
      if (!['company', 'personal'].includes(tier) || !mothTagMayChange(row)) throw tvError('42501', 'new row violates row-level security policy for table "moth_tag_types"')
      if (!mothWords(name, 60)) throw tvError('23514', 'new row for relation "moth_tag_types" violates check constraint "moth_tag_types_name_chk"')
      if (!MOTH_TAG_SHAPES.includes(shape)) throw tvError('23514', 'new row for relation "moth_tag_types" violates check constraint "moth_tag_types_shape_chk"')
      if (!MOTH_TAG_COLOURS.includes(colour)) throw tvError('23514', 'new row for relation "moth_tag_types" violates check constraint "moth_tag_types_colour_chk"')
      if (store.mothTagTypes.some(t => t.tier === tier && t.owner_id === row.owner_id && !t.retired_at && mothTagNorm(t.name) === mothTagNorm(name))) {
        throw tvError('23505', 'duplicate key value violates unique constraint "moth_tag_types_name_uq"')
      }
      store.mothTagTypes.push(row)
      return clone(mothTagTypeRow(row))
    },
    async updateMothTagType(id, { name, shape, colour, retired } = {}) {
      const row = store.mothTagTypes.find(t => t.id === id)
      if (!mothTagMayChange(row)) throw tvError('42501', MOTH_TYPE_UNCHANGED)
      if (name !== undefined && !mothWords(name, 60)) throw tvError('23514', 'new row for relation "moth_tag_types" violates check constraint "moth_tag_types_name_chk"')
      if (shape !== undefined && !MOTH_TAG_SHAPES.includes(shape)) throw tvError('23514', 'new row for relation "moth_tag_types" violates check constraint "moth_tag_types_shape_chk"')
      if (colour !== undefined && !MOTH_TAG_COLOURS.includes(colour)) throw tvError('23514', 'new row for relation "moth_tag_types" violates check constraint "moth_tag_types_colour_chk"')
      // Round 2: 0126's moth_tag_types_norm_key holds on a rename and a bring-back too, among the live types alone.
      const nextName = name ?? row.name
      const nextLive = retired === undefined ? !row.retired_at : !retired
      if (nextLive && store.mothTagTypes.some(t => t.id !== id && t.workspace_id === row.workspace_id && t.tier === row.tier
        && t.owner_id === row.owner_id && !t.retired_at && mothTagNorm(t.name) === mothTagNorm(nextName))) {
        throw tvError('23505', 'duplicate key value violates unique constraint "moth_tag_types_name_uq"')
      }
      Object.assign(row, name !== undefined ? { name } : {}, shape !== undefined ? { shape } : {}, colour !== undefined ? { colour } : {},
        retired !== undefined ? { retired_at: retired ? now() : null } : {}, { updated_at: now() })
      return clone(mothTagTypeRow(row))
    },
    async deleteMothTagType(id) {
      const row = store.mothTagTypes.find(t => t.id === id)
      if (!row || row.tier !== 'personal' || row.owner_id !== userId) throw tvError('42501', MOTH_TYPE_NOT_DELETED)
      if (store.mothTags.some(t => t.type_id === id)) throw tvError('23503', 'update or delete on table "moth_tag_types" violates foreign key constraint "moth_tags_type_fk" on table "moth_tags"')
      store.mothTagTypes = store.mothTagTypes.filter(t => t.id !== id)
      return { removed: true }
    },
    async listMothTags() {
      return clone(store.mothTags.filter(mothTagSeen).map(mothTagRow).sort((a, b) => a.label.localeCompare(b.label)))
    },
    async createMothTag({ typeId, tier, label }) {
      const type = store.mothTagTypes.find(t => t.id === typeId)
      const row = { id: crypto.randomUUID(), workspace_id: workspaceId, type_id: typeId, tier, owner_id: tier === 'personal' ? userId : null,
        label, canonical_id: null, retired_at: null, revision: 1, updated_at: now() }
      if (!['company', 'personal'].includes(tier) || !mothTagMayChange(row)) throw tvError('42501', 'new row violates row-level security policy for table "moth_tags"')
      if (!mothWords(label, 80)) throw tvError('23514', 'new row for relation "moth_tags" violates check constraint "moth_tags_label_chk"')
      // A company tag takes a company type; a personal one, a company type or its owner's own; live either way.
      if (!mothTagSeen(type) || type.retired_at || (tier === 'company' && type.tier !== 'company')) {
        throw tvError('23503', 'insert or update on table "moth_tags" violates foreign key constraint "moth_tags_type_fk"')
      }
      if (store.mothTags.some(t => t.type_id === typeId && t.tier === tier && t.owner_id === row.owner_id && !t.retired_at && !t.canonical_id
        && mothTagNorm(t.label) === mothTagNorm(label))) {
        throw tvError('23505', 'duplicate key value violates unique constraint "moth_tags_label_uq"')
      }
      store.mothTags.push(row)
      return clone(mothTagRow(row))
    },
    async updateMothTag(id, { label, typeId, retired } = {}) {
      const row = store.mothTags.find(t => t.id === id)
      if (!mothTagMayChange(row)) throw tvError('42501', MOTH_TAG_UNCHANGED)
      if (label !== undefined && !mothWords(label, 80)) throw tvError('23514', 'new row for relation "moth_tags" violates check constraint "moth_tags_label_chk"')
      // fn_moth_tags_pin asks only when the type changes: a tag of a type since retired keeps its name and may be renamed.
      if (typeId !== undefined && typeId !== row.type_id) {
        const type = store.mothTagTypes.find(t => t.id === typeId)
        if (!mothTagSeen(type) || type.retired_at || (row.tier === 'company' && type.tier !== 'company')) {
          throw tvError('23503', 'insert or update on table "moth_tags" violates foreign key constraint "moth_tags_type_fk"')
        }
      }
      // Round 2: 0126's moth_tags_norm_key holds on a rename, a type's change and a bring-back too, among the live,
      // unfolded tags alone.
      const nextLabel = label ?? row.label
      const nextType = typeId ?? row.type_id
      const nextLive = !row.canonical_id && (retired === undefined ? !row.retired_at : !retired)
      if (nextLive && store.mothTags.some(t => t.id !== id && t.workspace_id === row.workspace_id && t.type_id === nextType
        && t.tier === row.tier && t.owner_id === row.owner_id && !t.retired_at && !t.canonical_id
        && mothTagNorm(t.label) === mothTagNorm(nextLabel))) {
        throw tvError('23505', 'duplicate key value violates unique constraint "moth_tags_label_uq"')
      }
      // fn_moth_tags_gone: a tag retired takes its open nomination with it, as a withdrawal.
      if (retired && !row.retired_at) mothTagNominationsGone(row.id)
      // fn_moth_tags_pin counts a revision when the words or the type change, not a retire or a bring-back.
      const revised = nextLabel !== row.label || nextType !== row.type_id
      Object.assign(row, label !== undefined ? { label } : {}, typeId !== undefined ? { type_id: typeId } : {},
        retired !== undefined ? { retired_at: retired ? now() : null } : {}, { revision: revised ? row.revision + 1 : row.revision, updated_at: now() })
      return clone(mothTagRow(row))
    },
    async deleteMothTag(id) {
      const row = store.mothTags.find(t => t.id === id)
      if (!row || row.tier !== 'personal' || row.owner_id !== userId) throw tvError('42501', MOTH_TAG_NOT_DELETED)
      mothTagNominationsGone(row.id)
      store.mothTags = store.mothTags.filter(t => t.id !== id)
      store.mothTagAssignments = store.mothTagAssignments.filter(a => a.tag_id !== id)
      store.mothPositions = store.mothPositions.filter(p => !(p.target_type === 'mtag' && p.target_id === id))
      return { removed: true }
    },
    async listMothTagAssignments({ targetKind = null, targetId = null } = {}) {
      const seen = store.mothTagAssignments
        .filter(a => (a.tier === 'company' || a.owner_id === userId) && mothSees(a.target_type, a.target_id)
          && store.mothTags.some(t => t.id === a.tag_id)
          && (!targetKind || !targetId || (a.target_type === targetKind && a.target_id === targetId)))
      const rows = clone(seen
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
        .slice(0, 20000)
        .map(({ workspace_id: _w, ...a }) => a))
      return seen.length > 20000 ? mothCut(rows) : rows
    },
    async assignMothTag({ tagId, tier, targetKind, targetId }) {
      const owner = tier === 'personal' ? userId : null
      const allowed = (tier === 'company' && mothMayChange(targetKind, targetId)) || (tier === 'personal' && mothSees(targetKind, targetId))
      if (!allowed) throw tvError('42501', 'new row violates row-level security policy for table "moth_tag_assignments"')
      const tag = store.mothTags.find(t => t.id === tagId)
      if (!mothTagSeen(tag) || tag.canonical_id || tag.retired_at || (tag.tier !== 'company' && !(tier === 'personal' && tag.owner_id === owner))) {
        throw tvError('23503', 'insert or update on table "moth_tag_assignments" violates foreign key constraint "moth_tag_assignments_tag_fk"')
      }
      if (store.mothTagAssignments.some(a => a.tag_id === tagId && a.target_type === targetKind && a.target_id === targetId && a.owner_id === owner)) {
        throw tvError('23505', 'duplicate key value violates unique constraint "moth_tag_assignments_uq"')
      }
      const row = { id: crypto.randomUUID(), workspace_id: workspaceId, tag_id: tagId, tier, owner_id: owner,
        target_type: targetKind, target_id: targetId, created_at: now() }
      store.mothTagAssignments.push(row)
      const { workspace_id: _w, ...out } = row
      return clone(out)
    },
    async unassignMothTag(id) {
      const a = store.mothTagAssignments.find(x => x.id === id)
      const may = !!a && ((a.tier === 'company' && mothMayChange(a.target_type, a.target_id)) || (a.tier === 'personal' && a.owner_id === userId))
      if (!may) return { removed: false }
      store.mothTagAssignments = store.mothTagAssignments.filter(x => x.id !== id)
      return { removed: true }
    },
    async listMothTagNominations() {
      return clone(store.mothTagNominations.filter(n => n.proposer_id === userId || liveAdmin())
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map(({ workspace_id: _w, ...n }) => n))
    },
    async nominateMothTag(tagId, note = null) {
      const tag = store.mothTags.find(t => t.id === tagId && t.tier === 'personal' && t.owner_id === userId && !t.canonical_id && !t.retired_at)
      const type = tag && store.mothTagTypes.find(t => t.id === tag.type_id)
      // 0126's words for each refusal (the session review), not a quiet answer where the server says no.
      if (!tag || !type) throw tvError('42501', 'That tag is not one you can put forward.')
      if (note != null && String(note).length > 1000) throw tvError('22023', 'A note to the admins is 1,000 characters at most.')
      if (store.mothTagNominations.some(n => n.tag_id === tagId && n.status === 'open')) throw tvError('23505', 'That tag is put forward already.')
      const row = { id: crypto.randomUUID(), workspace_id: workspaceId, proposer_id: userId, tag_id: tagId, label: tag.label,
        type_name: type.name, note: note == null ? null : String(note).trim() || null, status: 'open', review_note: null,
        decided_by: null, decided_at: null, result_tag_id: null, created_at: now() }
      store.mothTagNominations.push(row)
      return row.id
    },
    async withdrawMothTagNomination(nominationId) {
      const n = store.mothTagNominations.find(x => x.id === nominationId && x.proposer_id === userId && x.status === 'open')
      if (!n) throw tvError('42501', 'That is not an open nomination of yours.')
      n.status = 'withdrawn'
      return true
    },
    async decideMothTagNomination(nominationId, approve, note = null) {
      if (!liveAdmin()) throw tvError('42501', 'Only a workspace admin decides what becomes a company tag.')
      if (typeof approve !== 'boolean' || (note != null && String(note).length > 1000)) {
        throw tvError('22023', 'A decision is a yes or a no, with a note of 1,000 characters at most.')
      }
      const n = store.mothTagNominations.find(x => x.id === nominationId && x.status === 'open')
      if (!n) throw tvError('42501', 'That nomination is not open.')
      const reviewNote = note == null ? null : String(note).trim() || null
      if (!approve) {
        Object.assign(n, { status: 'rejected', review_note: reviewNote, decided_by: userId, decided_at: now() })
        return null
      }
      const typeNorm = mothTagNorm(n.type_name)
      const labelNorm = mothTagNorm(n.label)
      let type = store.mothTagTypes.find(t => t.tier === 'company' && !t.retired_at && mothTagNorm(t.name) === typeNorm)
      // A new company type takes the plain shape and colour: the proposer put forward a word and its type's name,
      // not their own look for it.
      if (!type) {
        type = { id: crypto.randomUUID(), workspace_id: workspaceId, tier: 'company', owner_id: null, name: n.type_name,
          shape: 'circle', colour: 'mist', retired_at: null, updated_at: now() }
        store.mothTagTypes.push(type)
      }
      let into = store.mothTags.find(t => t.tier === 'company' && t.type_id === type.id && !t.retired_at && !t.canonical_id && mothTagNorm(t.label) === labelNorm)
      if (!into) {
        into = { id: crypto.randomUUID(), workspace_id: workspaceId, type_id: type.id, tier: 'company', owner_id: null, label: n.label,
          canonical_id: null, retired_at: null, revision: 1, updated_at: now() }
        store.mothTags.push(into)
      }
      // Every exact match folds in: its owner's use of it moves to the company's tag, and stays theirs alone. A tag its
      // owner has retired is left as it is.
      for (const t of store.mothTags) {
        const tType = store.mothTagTypes.find(x => x.id === t.type_id)
        if (t.tier === 'personal' && !t.canonical_id && !t.retired_at && mothTagNorm(t.label) === labelNorm && mothTagNorm(tType?.name) === typeNorm) foldMothTag(into.id, t.id)
      }
      // This nomination is approved into it, and so is any other open one whose tag has just been folded.
      const folded = new Set(store.mothTags.filter(t => t.canonical_id === into.id).map(t => t.id))
      for (const x of store.mothTagNominations) {
        if (x.status === 'open' && (x.id === n.id || folded.has(x.tag_id))) {
          Object.assign(x, { status: 'approved', result_tag_id: into.id, decided_by: userId, decided_at: now(), review_note: x.id === n.id ? reviewNote : x.review_note })
        }
      }
      return into.id
    },
    async mergeMothTags(fromId, intoId) {
      if (!liveAdmin()) throw tvError('42501', 'Only a workspace admin merges company tags.')
      const from = store.mothTags.find(t => t.id === fromId && t.tier === 'company' && !t.canonical_id)
      const into = store.mothTags.find(t => t.id === intoId && t.tier === 'company' && !t.canonical_id && !t.retired_at)
      if (!from || !into || from.id === into.id) throw tvError('22023', 'Two different company tags of this company merge, into one still in use.')
      foldMothTag(into.id, from.id)
      for (const x of store.mothTagNominations) if (x.result_tag_id === from.id) x.result_tag_id = into.id
      return into.id
    },
    async listMothRelationships() {
      mothMentionsCatchUp()
      const links = store.mothRelationships.filter(r => mothSees(r.source_type, r.source_id) && mothSees(r.dest_type, r.dest_id))
        .sort((a, b) => a.id.localeCompare(b.id))
      return clone({ links: links.slice(0, 60000).map(mothLinkRow), truncated: links.length > 60000 })
    },
    async createMothRelationship({ sourceKind, sourceId, targetKind, targetId, label = null }) {
      if (!MOTH_LINK_KINDS.includes(sourceKind) || !MOTH_LINK_KINDS.includes(targetKind) || !mothMayChange(sourceKind, sourceId)) {
        throw tvError('42501', 'new row violates row-level security policy for table "moth_relationships"')
      }
      if (!mothSees(targetKind, targetId)) {
        throw tvError('23503', `insert or update on table "moth_relationships" violates foreign key constraint "moth_relationships_dest_${targetKind}_fk"`)
      }
      if (label != null && !mothWords(label, 80)) throw tvError('23514', 'new row for relation "moth_relationships" violates check constraint "moth_relationships_label_chk"')
      if (sourceKind === targetKind && sourceId === targetId) throw tvError('23514', 'new row for relation "moth_relationships" violates check constraint "moth_relationships_not_self_chk"')
      if (store.mothRelationships.some(r => r.origin === 'manual' && r.source_type === sourceKind && r.source_id === sourceId
        && r.dest_type === targetKind && r.dest_id === targetId)) {
        throw tvError('23505', 'duplicate key value violates unique constraint "moth_relationships_manual_uq"')
      }
      const row = { id: crypto.randomUUID(), workspace_id: workspaceId, source_type: sourceKind, source_id: sourceId,
        dest_type: targetKind, dest_id: targetId, label: label ?? null, origin: 'manual', field: null, mention_key: null,
        created_by: userId, created_at: now() }
      store.mothRelationships.push(row)
      const { workspace_id: _w, mention_key: _k, created_by: _c, ...out } = row
      return clone(out)
    },
    async updateMothRelationshipLabel(id, label) {
      const r = store.mothRelationships.find(x => x.id === id)
      // moth_relationships_update takes a drawn link only: a typed one is named by its words.
      if (!r || r.origin !== 'manual' || !mothSees(r.source_type, r.source_id) || !mothSees(r.dest_type, r.dest_id)
        || !mothMayChange(r.source_type, r.source_id)) throw tvError('42501', MOTH_LINK_UNCHANGED)
      if (label != null && !mothWords(label, 80)) throw tvError('23514', 'new row for relation "moth_relationships" violates check constraint "moth_relationships_label_chk"')
      r.label = label ?? null
      const { workspace_id: _w, mention_key: _k, created_by: _c, ...out } = r
      return clone(out)
    },
    async deleteMothRelationship(id) {
      const r = store.mothRelationships.find(x => x.id === id)
      if (!r || r.origin !== 'manual' || !mothSees(r.dest_type, r.dest_id) || !mothMayChange(r.source_type, r.source_id)) return { removed: false }
      store.mothRelationships = store.mothRelationships.filter(x => x.id !== id)
      return { removed: true }
    },
    async listMothItemRelationships(kind, id) {
      if (!mothSees(kind, id)) return { out: [], in: [] }
      mothMentionsCatchUp()
      const named = (k, tid) => ({ name: String(mothNameOf(k, tid) ?? '').slice(0, 200), project_id: k === 'note' ? null : mothTargetProject(k, tid) })
      const byTime = (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)
      const out = store.mothRelationships.filter(r => r.source_type === kind && r.source_id === id).sort(byTime).slice(0, 500)
        .filter(r => mothSees(r.dest_type, r.dest_id))
        .map(r => ({ id: r.id, kind: r.dest_type, target_id: r.dest_id, ...named(r.dest_type, r.dest_id), label: r.label,
          origin: r.origin, field: r.field, key: r.mention_key }))
      const inn = store.mothRelationships.filter(r => r.dest_type === kind && r.dest_id === id).sort(byTime).slice(0, 500)
        .filter(r => mothSees(r.source_type, r.source_id))
        .map(r => ({ id: r.id, kind: r.source_type, target_id: r.source_id, ...named(r.source_type, r.source_id), label: r.label,
          origin: r.origin, field: r.field }))
      return clone({ out, in: inn })
    },
    async reserveMothMention(kind, id) {
      if (!MOTH_LINK_KINDS.includes(kind) || !mothSees(kind, id)) throw tvError('42501', 'That is not something you can link to.')
      // Keys never used go after their day; every key made in the last day counts toward the 500, used or not.
      store.mothMentionReservations = store.mothMentionReservations.filter(m => m.used_kind != null || mothReservedToday(m))
      if (store.mothMentionReservations.filter(m => m.created_by === userId && mothReservedToday(m)).length >= 500) {
        throw tvError('54000', 'Many links are waiting to be saved; save what you are writing first.')
      }
      const key = crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      store.mothMentionReservations.push({ mention_key: key, workspace_id: workspaceId, created_by: userId, dest_type: kind, dest_id: id, created_at: now(),
        used_kind: null, used_id: null, used_field: null, used_at: null })
      return key
    },
    async listMothMentionCandidates(query, limit = 20) {
      const q = String(query ?? '').trim().toLowerCase()
      const lim = Math.min(Math.max(Number(limit) || 20, 1), 50)
      if (q.length > 120) return []
      const pool = [
        ...store.notes.filter(n => !n.deleted_at).map(n => ['note', n]),
        ...store.projects.filter(p => !p.deleted_at).map(p => ['project', p]),
        ...store.files.filter(f => !f.deleted_at).map(f => ['file', f]),
        ...store.folders.map(f => ['folder', f]),
        ...Object.entries(MOTH_ITEM_TABLES).flatMap(([k, table]) => (store[table] || []).filter(r => mothRowLive(k, r)).map(r => [k, r])),
      ]
      const rank = (name) => (name === q ? 0 : name.startsWith(q) ? 1 : 2)
      return clone(pool
        .map(([kind, row]) => ({ kind, row, name: String(mothNameOf(kind, row.id) ?? '') }))
        .filter(c => c.name.toLowerCase().includes(q) && mothSees(c.kind, c.row.id))
        .sort((a, b) => rank(a.name.toLowerCase()) - rank(b.name.toLowerCase()) || String(b.row.updated_at ?? '').localeCompare(String(a.row.updated_at ?? '')))
        .slice(0, lim)
        .map(c => ({ kind: c.kind, id: c.row.id, name: c.name.slice(0, 200), project_id: c.kind === 'note' ? null : mothTargetProject(c.kind, c.row.id) })))
    },
    // 0119's two readers, over a small history the dataset carries (fixtures/data: none yet), so the scrub reads
    // "recorded since" a month back and every earlier time "not recorded".
    async fetchMothHistory() {
      return clone(store.mothHistory || [])
    },
    async fetchMothHistoryWindow() {
      const since = new Date(Date.now() - 30 * 86400000).toISOString()
      return ['projects', 'folders', 'files', 'phases', 'assets', 'tasks', 'scenes', 'shots', 'levels', 'experiences', 'task_items',
        'notes', 'moth_tags', 'moth_tag_assignments', 'moth_relationships']
        .map(entity_type => ({ entity_type, project_id: null, recording_since: since }))
    },

    // MO4 (0130 to 0133): boards, a sticky's turn and words, a folder's trash and moves, and the board channels
    // (an in-process bus, so two fixture people on one store hear each other).
    // A placed file's address is the one fileUrl gives its row (read when it is asked for, so the board answers as
    // the file manager does).
    ...createBoardsFixtures(store, {
      userId, workspaceId, projectOf, mothTargetVisible, mothMayChange, mothProjectWritable, mothProjectVisible, isMoneyFile,
      fileUrl: (row, opts) => adapter.fileUrl(row, opts),
    }),

    async loadProject(projectId) {
      const project = projectOf(projectId)
      if (!project || project.deleted_at) throw notFound(projectId)
      reconcileTaskItems(projectId)
      const inProject = (list) => list.filter(r => r.project_id === projectId)
      const assetIds = new Set(inProject(store.assets).map(a => a.id))
      const taskIds = new Set(inProject(store.tasks).map(t => t.id))
      // 0090 (S5b): the set-aside rows split out exactly as the real loaders
      // split them (setAside.js), so the fake cloud hides what they hide.
      return clone(splitSetAside({
        project,
        phases: live(inProject(store.phases)).sort((a, b) => a.sort_order - b.sort_order),
        assets: live(inProject(store.assets)).sort((a, b) => a.sort_order - b.sort_order),
        tasks: live(inProject(store.tasks)),
        dependencies: store.dependencies.filter(d => !d.deleted_at),
        taskLinks: store.taskLinks.filter(l => taskIds.has(l.task_id)),
        files: readableFiles(live(inProject(store.files))),
        assetVersions: store.assetVersions.filter(v => assetIds.has(v.asset_id)),
        comments: live(store.comments),
        ingestionRuns: inProject(store.ingestionRuns),
        // 0037's money gate, as the cloud answers it: someone it refuses reads
        // zero bid versions (suite 91 proves it of the cloud; S5).
        budgetVersions: passesMoneyGate(projectId) ? inProject(store.budgetVersions) : [],
        expenses: inProject(store.expenses),
        scenes: inProject(store.scenes).sort((a, b) => a.sort_order - b.sort_order),
        shots: inProject(store.shots).sort((a, b) => a.sort_order - b.sort_order),
        levels: inProject(store.levels),
        experiences: inProject(store.experiences),
        // MO4 (0131): a folder in the trash is out of the table's reads.
        folders: inProject(store.folders).filter(f => !f.deleted_at).sort((a, b) => a.path.localeCompare(b.path)),
        teamAssignments: inProject(store.projectMembers).map(m => ({
          project_id: m.project_id, member_id: m.user_id, project_role: m.project_role, project_title: m.project_title || '',
        })),
        managedFiles: [],
        projectTeam: [],
        // Trashed key dates stay out of the bundle, as both real adapters keep
        // them (0067's milestones_select; localServerAdapter's filter).
        milestones: live(inProject(store.milestones)).sort(byMilestoneDate),
        bins: inProject(store.bins),
        binFiles: binFilesWithOnline().filter(f => f.project_id === projectId),
        binRoots: inProject(store.binRoots),
        shotTakes: inProject(store.shotTakes),
        // BC1 (0091): the company's footage locations, every project of it.
        binLocations: clone(store.binLocations),
        // 0084 (S3a): the three bundle keys every adapter returns, in the
        // contract's order.
        shotLists: inProject(store.shotLists).sort(byCreated),
        shotListItems: inProject(store.shotListItems).sort(byPosition),
        edits: inProject(store.edits).sort(byCreated),
        // FX2 (0096): a task's items, a trashed task's hidden (the task hop).
        taskItems: inProject(store.taskItems).filter(i => liveTaskOf(i.task_id)),
        // VW1c (0098): the saved views and groupings, in the cloud's order
        // (table_key, position, created_at, id; table_key, kind, created_at,
        // id). None is seeded (Q20).
        tableViews: viewsIn(projectId).sort(compareViewRows),
        itemGroupings: groupingsIn(projectId).sort(compareGroupingRows),
      }))
    },
    async createProject(payload) {
      const row = upsert(store.projects, stampBy({ workspace_id: workspaceId, status: 'draft', created_by: by, ...payload, id: payload.id || newId() }))
      return clone(row)
    },
    async updateProject(id, fields) {
      // Rule 7 (0084 §7b, trg_projects_active_shot_list_guard): the active
      // list moves only through setActiveShotList (D8: a project manager or a
      // workspace admin). Only a CHANGE is refused — a client that sends the
      // whole row back with the pointer unchanged passes — and so is clearing
      // a pointer to a list that no longer exists (the FK's own SET NULL).
      const stored = projectOf(id)
      // Build 6: projects_update asks the central rule first (its USING).
      if (stored && !centralRule(id)) throw rlsRefused('projects')
      if (stored && fields && fields.active_shot_list_id !== undefined) {
        const next = fields.active_shot_list_id || null
        const prev = stored.active_shot_list_id || null
        const clearsDangling = next === null && prev !== null && !store.shotLists.some(l => l.id === prev)
        if (next !== prev && !clearsDangling) throw forbidden(ACTIVE_LIST_ONLY)
      }
      // 0089 (S5): the OPEN bid version. A change is refused for anyone not
      // past the money gate (trg_projects_open_budget_version_guard); a
      // non-null pointer must name one of THIS project's versions (the
      // same-project FK). Unchanged passes; so does clearing a pointer whose
      // version is gone (the FK's own SET NULL).
      if (stored && fields && fields.open_budget_version_id !== undefined) {
        const next = fields.open_budget_version_id || null
        const prev = stored.open_budget_version_id || null
        const clearsDangling = next === null && prev !== null && !store.budgetVersions.some(v => v.id === prev)
        if (next !== prev && !clearsDangling) {
          if (!passesMoneyGate(id)) throw forbidden(OPEN_VERSION_ONLY)
          if (next !== null && !store.budgetVersions.some(v => v.id === next && v.project_id === id)) throw invalid(VERSION_NOT_HERE)
        }
      }
      // 0090 (S5b, S5-01): the budget's nine settings change only past the
      // money gate (trg_projects_budget_settings_guard). Unchanged passes (a
      // number compared as a number); so does the lock FK's own SET NULL.
      if (stored && fields && !passesMoneyGate(id)) {
        const same = (k) => {
          const a = stored[k] ?? null
          const b = fields[k] ?? null
          return (typeof a === 'number' || typeof b === 'number') && a !== null && b !== null ? Number(a) === Number(b) : a === b
        }
        for (const k of BUDGET_SETTINGS) {
          if (fields[k] === undefined || same(k)) continue
          const clearsDangling = k === 'budget_active_version_id' && fields[k] == null && stored[k] != null && !store.budgetVersions.some(v => v.id === stored[k])
          if (!clearsDangling) throw forbidden(BUDGET_SETTINGS_ONLY)
        }
      }
      return clone(patch(store.projects, id, stampBy(fields)))
    },
    // Build 6: soft_delete_row and restore_soft_deleted ask fn_trash_authz first (the central rule, below).
    async deleteProject(id) { trashAuthz(id); softDelete(store.projects, id, by) },
    async restoreProject(id) { trashAuthz(id); return restore(store.projects, id) },

    // ── Phases / assets / tasks ──────────────────────────────────────────────
    // Build 6 (0150, 0151): each write asks its table's rules (guardWrite,
    // above), the Trash fn_trash_authz.
    async listPhases(projectId) { return clone(live(store.phases.filter(p => p.project_id === projectId))) },
    async upsertPhase(phase) {
      const row = { workspace_id: workspaceId, ...unstamped(phase) }
      guardUpsert('phases', store.phases, row)
      return clone(upsert(store.phases, row))
    },
    async patchPhase(id, fields) { guardPatch('phases', store.phases, id, unstamped(fields)); return clone(patch(store.phases, id, unstamped(fields))) },
    async deletePhase(id) { trashAuthz(findById(store.phases, id)?.project_id); trash(store.phases, id) },
    async restorePhase(id) { trashAuthz(findById(store.phases, id)?.project_id); return restore(store.phases, id) },

    async listAssets(projectId) { return clone(live(store.assets.filter(a => a.project_id === projectId))) },
    async upsertAsset(asset) {
      const row = stampBy({ workspace_id: workspaceId, created_by: by, ...asset })
      guardUpsert('assets', store.assets, row, WRITE_RULES.assets)
      return clone(upsert(store.assets, row))
    },
    async patchAsset(id, fields) { guardPatch('assets', store.assets, id, fields, WRITE_RULES.assets); return clone(patch(store.assets, id, stampBy(fields))) },
    async deleteAsset(id) { trashAuthz(findById(store.assets, id)?.project_id); softDelete(store.assets, id, by) },
    async restoreAsset(id) { trashAuthz(findById(store.assets, id)?.project_id); return restore(store.assets, id) },

    async listTasks(projectId) { return clone(live(store.tasks.filter(t => t.project_id === projectId))) },
    async upsertTask(task) {
      const prior = task?.id ? findById(store.tasks, task.id) : null
      const before = prior ? { ...prior } : null
      const body = stampBy({ workspace_id: workspaceId, created_by: by, ...unstamped(task) })
      guardUpsert('tasks', store.tasks, body, WRITE_RULES.tasks)
      const row = upsert(store.tasks, body)
      itemsAfterTaskWrite(before, row)
      return clone(findById(store.tasks, row.id))
    },
    async patchTask(id, fields) {
      const prior = findById(store.tasks, id)
      const before = prior ? { ...prior } : null
      guardPatch('tasks', store.tasks, id, unstamped(fields), WRITE_RULES.tasks)
      const row = patch(store.tasks, id, stampBy(unstamped(fields)))
      if (row) itemsAfterTaskWrite(before, row)
      return clone(row ? findById(store.tasks, id) : row)
    },
    async deleteTask(id) { trashAuthz(findById(store.tasks, id)?.project_id); trash(store.tasks, id) },
    async restoreTask(id) { trashAuthz(findById(store.tasks, id)?.project_id); return restore(store.tasks, id) },

    // ── Dependencies and links ───────────────────────────────────────────────
    // Build 6: a dependency is its predecessor's project's, under the central
    // rule (task_deps' and phase_deps' rules); a task's links its task's,
    // under the central rule or the own-task arm (0150's task_links rules).
    async upsertDependency(dep) {
      const kind = dep?.kind === 'phase' ? 'phase' : 'task'
      const table = kind === 'phase' ? 'phase_dependencies' : 'task_dependencies'
      const projectOfDep = (d) => findById(d?.kind === 'phase' ? store.phases : store.tasks, d?.predecessor_id)?.project_id
      const stored = dep?.id != null ? findById(store.dependencies, dep.id) : null
      if (!centralRule(projectOfDep({ ...stored, ...dep, kind }))) throw rlsRefused(table)
      if (stored && !centralRule(projectOfDep(stored))) throw rlsRefused(table, true)
      return clone(upsert(store.dependencies, { type: 'FS', lag_days: 0, created_by: by, ...dep, kind }))
    },
    async deleteDependency(id) {
      const d = findById(store.dependencies, id)
      if (d && !centralRule(findById(d.kind === 'phase' ? store.phases : store.tasks, d.predecessor_id)?.project_id)) return
      remove(store.dependencies, id)
    },
    async upsertTaskLink(link) {
      const stored = link?.id != null ? findById(store.taskLinks, link.id) : null
      if (!taskLinkRule({ ...stored, ...link }.task_id)) throw rlsRefused('task_links')
      if (stored && !taskLinkRule(stored.task_id)) throw rlsRefused('task_links', true)
      return clone(upsert(store.taskLinks, link))
    },
    async deleteTaskLink(id) {
      const l = findById(store.taskLinks, id)
      if (l && !taskLinkRule(l.task_id)) return
      remove(store.taskLinks, id)
    },

    // ── A task's items (FX2, migration 0096) ─────────────────────────────────
    taskItemsAvailable() { return true },
    async listTaskItems(projectId) {
      return clone(store.taskItems.filter(i => i.project_id === projectId && liveTaskOf(i.task_id)))
    },
    async addTaskItem(item) {
      const problem = itemShapeProblem(item)
      if (problem) throw itemError('23514', problem)
      const task = liveTaskOf(item.task_id)
      // Build 6: task_items_insert asks the central rule too, so a reviewer's own task keeps its items.
      // Refused in the cloud adapter's words (its taskItemsWriteError), the code kept.
      if (!task || task.project_id !== item.project_id || !centralRule(task.project_id)) {
        throw tvError('42501', TASK_ITEMS_GATE)
      }
      if (!entityIn(item.entity_type, item.entity_id, task.project_id)) {
        throw itemError('23503', `insert or update on table "task_items" violates foreign key constraint "task_items_${item.entity_type}_fk"`)
      }
      const stored = store.taskItems.find(i => i.task_id === task.id && i.entity_type === item.entity_type && i.entity_id === item.entity_id)
      if (stored) return clone(stored)
      const row = makeItem(task)({
        ...(item.id ? { id: item.id } : {}),
        task_id: task.id, entity_type: item.entity_type, entity_id: item.entity_id,
        position: item.position ?? 0,
        ...(item.created_at ? { created_at: item.created_at } : {}),
      })
      store.taskItems.push(row)
      syncTaskItemColumns(store, [task.id], [row.entity_type])
      return clone(row)
    },
    async deleteTaskItem(id) {
      const row = findById(store.taskItems, id)
      if (!row || !liveTaskOf(row.task_id) || !centralRule(row.project_id)) return
      store.taskItems = store.taskItems.filter(i => i.id !== id)
      syncTaskItemColumns(store, [row.task_id], [row.entity_type])
    },
    // VW1m (2026-10-16): no reorder, as the cloud adapter has none (her
    // Q-N1: the task window sorts; it has no Move buttons).

    // ── Custom table views and groupings (VW1c, migration 0098) ──────────────
    // The cloud's verbs and answers, in memory (see the note above
    // tvError). The fake cloud has 0098: available, and a load never fails
    // to read them.
    tableViewsAvailable() { return true },
    tableViewsLoadError() { return null },
    // VW1e (0099; code review round 1, R1-9): the fake cloud has 0099, so an
    // asset's levels and experiences are kept.
    assetLevelLinksAvailable() { return true },
    // 0150 (build 6): the fake cloud keeps "assigned to" on the five kinds.
    assigneesAvailable() { return true },
    async listTableViews(projectId) {
      return clone(viewsIn(projectId).sort(compareViewRows))
    },
    // An INSERT: the revision from the one counter, the stamps and the
    // creator are the backend's (0098's pin), whatever the row carries.
    async addTableView(row) {
      const body = isPlainObject(row) ? row : {}
      const projectId = body.project_id
      const tableKey = body.table_key
      const unreadable = positionUnreadable(body.position)
      if (unreadable) throw unreadable
      // trg_table_views_cap: at most 200 views of a table in a project.
      if (viewsIn(projectId).filter(v => v.table_key === tableKey).length >= VIEWS_PER_TABLE_MAX) {
        throw tvError('54000', viewsCapWords(tableKey))
      }
      if (!liveProject(projectId)) throw tvError('42501', TABLE_VIEWS_SENTENCES.gate)
      const draft = {
        project_id: projectId, table_key: tableKey, name: body.name,
        position: body.position === undefined ? 0 : body.position,
        config: body.config === undefined ? {} : body.config,
      }
      const refused = viewRowRefusal(draft)
      if (refused) throw refused
      if (body.id != null && findById(store.tableViews, body.id)) {
        throw tvError('23505', '[supabase] duplicate key value violates unique constraint "table_views_pkey"')
      }
      store.tableViewRevision += 1
      const at = now()
      // The row as the cloud's select answers it, key for key.
      const stored = {
        id: body.id != null ? body.id : newId(), project_id: projectId, table_key: tableKey, name: draft.name,
        position: draft.position, revision: store.tableViewRevision, revised_by: by, config: clone(draft.config),
        created_at: at, created_by: by, updated_at: at, updated_by: by,
      }
      store.tableViews.push(stored)
      return clone(stored)
    },
    // The SAVE: written only where the view still has the revision (or, for
    // a rename's undo, the name) expected; a change of config takes a new
    // revision, a rename or a move never (0098 §4b, compared as jsonb is:
    // key order ignored).
    async updateTableView(id, patch, opts = {}) {
      const set = {}
      for (const k of ['name', 'position', 'config']) if (patch && patch[k] !== undefined) set[k] = patch[k]
      if (Object.keys(set).length === 0) throw tvError('invalid', TABLE_VIEWS_SENTENCES.nothingToChange)
      const unreadable = positionUnreadable(set.position)
      if (unreadable) throw unreadable
      const row = visibleView(id)
      const holds = row
        && (opts?.expectRevision == null || String(row.revision) === String(opts.expectRevision))
        && (opts?.expectName == null || row.name === opts.expectName)
      if (!holds) return tableViewMiss(row, opts)
      const next = { ...row, ...set }
      const refused = viewRowRefusal(next)
      if (refused) throw refused
      if (!configsEqual(next.config, row.config)) {
        store.tableViewRevision += 1
        next.revision = store.tableViewRevision
        next.revised_by = by
      }
      next.config = clone(next.config)
      next.updated_at = now()
      next.updated_by = by
      store.tableViews = store.tableViews.map(v => (v.id === id ? next : v))
      return { status: 'saved', row: clone(next) }
    },
    async deleteTableView(id, opts = {}) {
      const row = visibleView(id)
      if (!row || (opts?.expectRevision != null && String(row.revision) !== String(opts.expectRevision))) {
        return tableViewMiss(row, { expectRevision: opts?.expectRevision })
      }
      store.tableViews = store.tableViews.filter(v => v.id !== id)
      return { status: 'removed' }
    },
    // reorder_table_views (0098 §8) by the model's planReorderViews: the
    // named views first, the rest after in their order, positions dense from
    // 0; its refusals are the function's 22023, in its words. A reorder never
    // makes a new revision. Answers the rows it moved.
    async reorderTableViews(projectId, tableKey, ids) {
      if (!isTableKey(tableKey)) {
        throw tvError('22023', `[supabase] reorder_table_views: ${tableKey} is not a table with views (tasks, assets, scenes, shots, levels, experiences)`)
      }
      if (ids == null) return []
      let changes
      try {
        changes = planReorderViews(viewsIn(projectId), tableKey, ids)
      } catch (err) {
        if (err?.code !== 'table_view_invalid') throw err
        throw tvError('22023', `[supabase] reorder_table_views: ${err.message}`)
      }
      const at = now()
      const moved = []
      for (const { id, position } of changes) {
        const v = findById(store.tableViews, id)
        if (!v) continue
        v.position = position
        v.updated_at = at
        v.updated_by = by
        moved.push(clone(v))
      }
      return moved
    },
    async listItemGroupings(projectId) {
      return clone(groupingsIn(projectId).sort(compareGroupingRows))
    },
    // An INSERT. 0098's order: the cap; the pin (the set sorted, each id
    // once); the ids' check as the caller sees the project — each a LIVE row
    // of its kind in it, so an asset in the trash is refused (23503); the
    // policy; the CHECKs by name (the set, then the pair). A set already
    // stored for that table and kind answers the stored row, as the cloud
    // adapter answers its unique key's 23505; an id taken by another set is
    // the primary key's 23505.
    async addItemGrouping(row) {
      const body = isPlainObject(row) ? row : {}
      const projectId = body.project_id
      const tableKey = body.table_key
      const kind = body.kind
      if (groupingsIn(projectId).filter(g => g.table_key === tableKey).length >= GROUPINGS_PER_TABLE_MAX) {
        throw tvError('54000', groupingsCapWords(tableKey))
      }
      const raw = Array.isArray(body.entity_ids) ? body.entity_ids : null
      const readable = raw && raw.length > 0 && raw.every(x => typeof x === 'string' && x !== '')
      const ids = readable ? normalizeEntityIds(raw) : raw
      if (readable && ITEM_ROWS[kind]) {
        const live = new Set((store[ITEM_ROWS[kind]] || [])
          .filter(r => r.project_id === projectId && !r.deleted_at && liveProject(projectId)).map(r => r.id))
        const notFound = ids.filter(x => !live.has(x)).length
        if (notFound) throw tvError('23503', groupingIdsCheckWords(kind, notFound, ids.length))
      }
      if (!liveProject(projectId)) throw tvError('42501', TABLE_VIEWS_SENTENCES.groupingGate)
      if (raw == null || tableKey == null || kind == null) {
        const col = raw == null ? 'entity_ids' : tableKey == null ? 'table_key' : 'kind'
        throw tvError('23502', `[supabase] null value in column "${col}" of relation "item_groupings" violates not-null constraint`)
      }
      const idsProblem = groupingProblem({ table_key: 'tasks', kind: 'asset', entity_ids: raw })
      if (idsProblem) throw tvError('23514', idsProblem)
      const pairProblem = groupingProblem({ table_key: tableKey, kind, entity_ids: ids })
      if (pairProblem) throw tvError('23514', pairProblem)
      const stored = findGroupingBySet(groupingsIn(projectId), tableKey, kind, ids)
      if (stored) return clone(stored)
      if (body.id != null && findById(store.itemGroupings, body.id)) {
        throw tvError('23505', '[supabase] duplicate key value violates unique constraint "item_groupings_pkey"')
      }
      const at = now()
      const created = {
        id: body.id != null ? body.id : newId(), project_id: projectId, table_key: tableKey, kind,
        entity_ids: ids, created_at: at, created_by: by, updated_at: at, updated_by: by,
      }
      store.itemGroupings.push(created)
      return clone(created)
    },
    // Review round 1 (R1-3): the cloud's answer; no roles here, so nothing
    // removed means gone (or out of sight in a trashed project).
    async removeItemGrouping(id, _projectId) {
      const g = findById(store.itemGroupings, id)
      if (!g || !liveProject(g.project_id)) return { removed: false, status: 'deleted' }
      store.itemGroupings = store.itemGroupings.filter(x => x.id !== id)
      return { removed: true }
    },
    // The last used view of each table (Q4), in memory for the session.
    async getTableViewLast() {
      return { available: true, map: clone(store.tableViewLast) }
    },
    // set_table_view_last (0098 §9): one key merged with the backend's clock,
    // the 300 newest kept (the model's mergeTableViewLast); its refusals the
    // function's 22023, in its words.
    async setTableViewLast(key, view) {
      if (tableViewLastKeyProblem(key)) {
        throw tvError('22023', `[supabase] set_table_view_last: ${key} is not a project id and a table (tasks, assets, scenes, shots, levels, experiences)`)
      }
      if (!isViewIdOrAll(view)) throw tvError('22023', `[supabase] set_table_view_last: ${view} is not a view id or "all"`)
      store.tableViewLast = mergeTableViewLast(store.tableViewLast, key, view, Date.now())
      return clone(store.tableViewLast)
    },

    // ── Files ────────────────────────────────────────────────────────────────
    async uploadFile() { throw devWriteRefused('Uploading a file') },
    async planFileMove() { throw devWriteRefused('Moving a file') },
    async moveFiles() { throw devWriteRefused('Moving a file') },
    async moveFilesInProject() { throw devWriteRefused('Moving a file') },
    async moveFilesBetweenProjects() { throw devWriteRefused('Moving a file') },
    async planUndoFileMove() { throw devWriteRefused('Undoing a move') },
    async undoFileMove() { throw devWriteRefused('Undoing a move') },
    async copyBodyForMove() { throw devWriteRefused('Moving a file') },
    async listLeaverFiles() { return [] },
    async planLeaverMove() { throw devWriteRefused('Moving a file') },
    async moveLeaverFiles() { throw devWriteRefused('Moving a file') },
    async removeMoveCopy() {},
    async getAccessToken() { return null },
    async trashFiles() { throw devWriteRefused('Deleting a file') },
    async restoreFiles() { throw devWriteRefused('Restoring a file') },
    // Only what `?storage=network` put there: the fixtures' other rows have no way into a trash.
    async listTrashedFiles({ projectIds = [] } = {}) {
      return clone(store.files
        .filter(f => f.deleted_at && f.storage_provider === 'network_share' && projectIds.includes(f.project_id))
        .map(f => ({
          id: f.id, project_id: f.project_id, folder_id: f.folder_id, name: f.name, mime_type: f.mime_type, size_bytes: f.size_bytes,
          kind: null, deleted_at: f.deleted_at, purges_at: new Date(Date.parse(f.deleted_at) + 30 * 86400000).toISOString(),
          can_restore: true, needs_desktop: true,
        })))
    },
    async refreshNetworkShare() { throw devWriteRefused('Checking the office server') },
    async getNetworkShareCheck(projectId) { return clone(store.networkShareChecks?.[projectId] ?? null) },
    async settleNetworkShareOps() { throw devWriteRefused('Finishing an office-server move') },
    async networkSharePending() { return [] },
    async networkShareStaleMoves() { return clone(store.networkShareStale ?? []) },
    async networkShareRecordAdded() { throw devWriteRefused('Adding a file') },
    async listFiles(projectId) { return clone(readableFiles(live(store.files.filter(f => f.project_id === projectId)))) },
    // There are no file bodies. A download is refused loudly (a data URI handed
    // to the anchor FileManager clicks would be a silent no-op — review round 1),
    // and fileUrl answers null, which the provider documents as "this backend
    // cannot mint a playable URL": the viewer says "preview unavailable", no toast.
    async downloadFile() { throw devWriteRefused('Downloading a file') },
    async downloadUrl() { throw devWriteRefused('Downloading a file') },
    // P1: the one s3 arm — a row in a company's own bucket (the level's
    // blockout, data/files.js) answers its generated picture, as a fake
    // bucket would answer storage-read-urls' signed URL, so the tester shows
    // the s3 preview path. Every other row: null, as before.
    async fileUrl(file) {
      if (file?.storage_provider !== 's3' || !file.thumbnail_url) return null
      return store.thumbnails.get(file.thumbnail_url) ?? null
    },
    async thumbnailUrls(paths) {
      const out = new Map()
      for (const p of paths || []) { const u = store.thumbnails.get(p); if (u) out.set(p, u) }
      return out
    },
    async updateFile(id, fields) {
      // S4a (0085): the fake cloud refuses what the real CHECK refuses. A
      // value that is not a list never reaches a CHECK (Postgres cannot read
      // it as text[]); otherwise S4b's Legal CHECKs sort first (0088).
      if (fields && 'tags' in fields && !Array.isArray(fields.tags)) {
        throw new Error(`[fixtures] ${fileTagsRefusal(fields.tags)}`)
      }
      // Build 6: files_update asks the central rule, before any CHECK.
      guardPatch('files', store.files, id, fields || {})
      const before = findById(store.files, id)
      if (before) {
        // Refused as the CHECK would, and SAID as the cloud adapter says it
        // (fileTags.legalRefusalSentence — review round 1, R1-BEH-08).
        const refused = legalRefusal(before, { ...before, ...(fields || {}) })
        if (refused) throw new Error(`[fixtures] ${legalRefusalSentence(refused, fields)}`)
      }
      if (fields && 'tags' in fields) {
        const refused = fileTagsRefusal(fields.tags)
        if (refused) throw new Error(`[fixtures] ${refused}`)
      }
      return clone(patch(store.files, id, stampBy(fields)))
    },
    // S4a: the fake cloud has migration 0085.
    async supportsFileTags() { return true },
    // S4b: …and 0088 — the LEGAL folder is locked here. (Uploads are refused
    // in the fixtures, Legal or not: there are no bodies.)
    async supportsLegalFiles() { return true },
    async deleteFile(id) {
      trashAuthz(findById(store.files, id)?.project_id)
      softDelete(store.files, id, by)
      store.fileEvents.push({ id: newId(), file_id: id, project_id: findById(store.files, id)?.project_id ?? null, event: 'trashed', actor_id: by, actor_name: 'You', detail: {}, created_at: now() })
    },
    async restoreFile(id) {
      trashAuthz(findById(store.files, id)?.project_id)
      const ok = restore(store.files, id)
      if (ok) store.fileEvents.push({ id: newId(), file_id: id, project_id: findById(store.files, id)?.project_id ?? null, event: 'restored', actor_id: by, actor_name: 'You', detail: {}, created_at: now() })
      return ok
    },
    async listFileEvents(fileId) {
      // S4b: a money file's history is the money gate's, like its row (0074,
      // 0088's certificate arm for Legal). S4d (0092, Audrey's Legal 1): a
      // Legal file's history — its deletion record included — is the Legal
      // audience's, an invoice's the money audience's; a member or reviewer
      // reads neither. (The fake cloud never carried ruling 22's purged
      // exception; it now matches the real one.)
      const f = findById(store.files, fileId)
      if (f && isMoneyFile(f) && !passesMoneyGate(f.project_id) && !(isLegalRow(f) && passesLegalGate(f.project_id))) return []
      return clone(store.fileEvents.filter(e => e.file_id === fileId).sort((a, b) => b.created_at.localeCompare(a.created_at)))
    },
    // GW1 (0093): one clip's viewings from outside the office, as the cloud
    // answers a LIVE workspace admin (and nobody else: file_events_select).
    // The rows are the gateway fixture's (gatewayFixtures.js seeds them into
    // the store), so Settings' table and the inspector's line agree.
    async remoteViewsOfClip(binFileId) {
      if (appRole !== 'admin') return { count: 0, unverified: 0, last: null }
      const rows = (store.gatewayViewings || []).filter(v => v.file_id === binFileId)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
      const unverified = rows.filter(v => v.details?.unverified_mint === true).length
      const last = rows[0] ? { actor_label: rows[0].actor_label, created_at: rows[0].created_at, unverified_mint: rows[0].details?.unverified_mint === true } : null
      return { count: rows.length, unverified, last }
    },
    // S4a (E13): the cloud's log_file_downloaded, as an event the activity
    // drawer can show. No bytes exist here, so nothing calls it today (the
    // fixtures mint no preview URL); it is the contract, kept whole.
    async logFileDownloaded(file) {
      if (!file?.id) return false
      store.fileEvents.push({ id: newId(), file_id: file.id, project_id: findById(store.files, file.id)?.project_id ?? null, event: 'downloaded', actor_id: by, actor_name: 'You', detail: {}, created_at: now() })
      return true
    },

    // ── Versions, comments, history ─────────────────────────────────────────
    async upsertAssetVersion(version) { return clone(upsert(store.assetVersions, version)) },
    async listAssetVersions(assetId) { return clone(store.assetVersions.filter(v => v.asset_id === assetId)) },
    async createComment(comment) {
      const author = store.members.find(m => m.user_id === by)
      return clone(upsert(store.comments, { author_name: author?.display_name ?? 'You', author_user_id: by, ...comment }))
    },
    async listComments(entityType, entityId) {
      return clone(live(store.comments.filter(c => c.entity_type === entityType && c.entity_id === entityId)))
    },
    async deleteComment(id) { softDelete(store.comments, id, by) },
    async restoreComment(id) { return restore(store.comments, id) },
    async listEditHistory(entityType, entityId) {
      return clone(store.editHistory.filter(h => h.entity_type === entityType && h.entity_id === entityId))
    },

    // ── Roster ───────────────────────────────────────────────────────────────
    // Build 6: the team is can_manage_project_roster's (0110), which no seat
    // but a manager's passes; a removal it hides reaches no row.
    async listProjectMembers(projectId) { return clone(store.projectMembers.filter(m => m.project_id === projectId)) },
    async upsertProjectMember({ project_id, user_id, project_role }) {
      const i = store.projectMembers.findIndex(m => m.project_id === project_id && m.user_id === user_id)
      if (!rosterRule(project_id)) throw rlsRefused('project_members')
      const member = store.members.find(m => m.user_id === user_id)
      if (i === -1) {
        const row = { project_id, user_id, workspace_id: workspaceId, project_role, project_title: member?.title ?? '', created_at: now(), created_by: by, updated_at: now(), updated_by: by }
        store.projectMembers.push(row)
        return clone(row)
      }
      store.projectMembers[i] = { ...store.projectMembers[i], project_role, updated_at: now(), updated_by: by }
      return clone(store.projectMembers[i])
    },
    async removeProjectMember(projectId, userId) {
      if (!rosterRule(projectId)) return
      store.projectMembers = store.projectMembers.filter(m => !(m.project_id === projectId && m.user_id === userId))
    },
    async updateProjectMemberTitle(projectId, userId, projectTitle) {
      const i = store.projectMembers.findIndex(m => m.project_id === projectId && m.user_id === userId)
      if (i === -1) throw notFound(userId)
      if (!rosterRule(projectId)) throw rlsRefused('project_members')
      store.projectMembers[i] = { ...store.projectMembers[i], project_title: projectTitle, updated_at: now(), updated_by: by }
      return clone(store.projectMembers[i])
    },

    // ── Dashboard ────────────────────────────────────────────────────────────
    // VW1m (2026-10-16): as the cloud's — the project embed and every item,
    // `items: [{ kind, id, name }]` (kinds in ITEM_KINDS order, each in the
    // display order, an asset in the trash left out as RLS leaves it out),
    // and no asset embed: that rode the older apps' copy, the first asset.
    // Review round 2 (R2-5): an asset's item carries its `phase_id`, as the
    // cloud's (the Dashboard's Phase grouping reads it).
    async listMyTasks() {
      const mine = live(store.tasks).filter(t => !isSetAside(t))
        .filter(t => t.assignee_id === by || t.reviewer_id === by)
      const ids = new Set(mine.map(t => t.id))
      const assets = live(store.assets)
      const lookup = buildItemLookup({
        items: store.taskItems.filter(i => ids.has(i.task_id)),
        assets, scenes: store.scenes, shots: store.shots,
        levels: store.levels, experiences: store.experiences,
      })
      const assetPhase = new Map(assets.map(a => [String(a.id), a.phase_id ?? null]))
      return clone(mine.map(t => {
        const p = projectOf(t.project_id)
        return {
          ...t,
          project: p ? { id: p.id, title: p.title, status: p.status } : null,
          items: ITEM_KINDS.flatMap(kind => lookup.idsOf(t, kind).map(id => (kind === 'asset'
            ? { kind, id, name: lookup.nameOf(kind, id), phase_id: assetPhase.get(String(id)) ?? null }
            : { kind, id, name: lookup.nameOf(kind, id) }))),
        }
      }))
    },
    async listPhasesByProjects(projectIds) {
      const ids = new Set(projectIds || [])
      return clone(live(store.phases.filter(p => ids.has(p.project_id))).filter(p => !isSetAside(p)))
    },
    async listProjectMembersByProjects(projectIds) {
      const ids = new Set(projectIds || [])
      return clone(store.projectMembers.filter(m => ids.has(m.project_id)))
    },
    // 0150 (build 6): projects_without_team(), as the cloud answers it: a live
    // admin gets the company's live projects that are not personal spaces and
    // hold no seat; anyone else is refused (42501).
    async listProjectsWithoutTeam() {
      if (appRole !== 'admin') {
        throw Object.assign(new Error('[supabase] Only an admin of this company can list its projects with no team.'), { code: '42501' })
      }
      const seated = new Set(store.projectMembers.map(m => m.project_id))
      return clone(live(store.projects)
        .filter(p => !p.personal_owner_id && !seated.has(p.id))
        .map(p => ({ id: p.id, title: p.title, status: p.status ?? null, is_private: !!p.is_private, created_at: p.created_at ?? null }))
        .sort((a, b) => String(a.title).localeCompare(String(b.title)) || a.id.localeCompare(b.id)))
    },

    // ── Notes ────────────────────────────────────────────────────────────────
    // 0125 (MO3): 'mine' (one's own of every tier), 'shared' (the company's shared and standard notes) or 'trash'
    // (what the caller may bring back), through the notes' read policy.
    async listNotes({ scope = 'mine' } = {}) {
      if (scope === 'trash') {
        return clone(store.notes.filter(n => !!n.deleted_at && noteMayHandle(n))
          .sort((a, b) => b.deleted_at.localeCompare(a.deleted_at) || a.id.localeCompare(b.id)).slice(0, 500)
          .map(n => ({ id: n.id, title: String(n.title ?? '').slice(0, 300), subject: n.subject ?? null, tier: noteTier(n),
            is_mine: n.owner_id === userId, body_preview: n.body_preview ?? '', deleted_at: n.deleted_at, updated_at: n.updated_at })))
      }
      return clone(store.notes
        .filter(n => noteSeen(n) && (scope === 'shared' ? noteTier(n) !== 'personal' : n.owner_id === userId))
        .map(noteListRow)
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at)))
    },
    async getNote(id) { const n = findById(store.notes, id); return noteSeen(n) ? clone({ ...n, tier: noteTier(n), deleted_at: n.deleted_at ?? null }) : null },
    async createNote(fields = {}) {
      const { tier = 'personal', deleted_at: _d, deleted_by: _b, owner_id: _o, version: _v, ...rest } = fields || {}
      if (!['personal', 'shared', 'company_standard'].includes(tier)) throw tvError('23514', 'new row for relation "notes" violates check constraint "notes_tier_chk"')
      if (tier === 'company_standard' && !liveAdmin()) throw tvError('42501', 'Only a workspace admin makes a note the company standard.')
      return clone(upsert(store.notes, { workspace_id: workspaceId, owner_id: by, title: '', subject: null, note_date: null, ydoc_state: null, body_preview: '', version: 0, created_by: by, ...rest, tier, deleted_at: null, deleted_by: null, updated_by: by }))
    },
    async patchNote(id, fields) {
      const { ydoc_state, version, tier, deleted_at, deleted_by, owner_id, ...safe } = fields || {}
      const n = findById(store.notes, id)
      if (!noteMayChange(n)) throw notFound(id)
      return clone(patch(store.notes, id, { ...safe, updated_by: by }))
    },
    async notesHaveTiers() { return true },
    // 0125: personal and shared are the owner's to choose; the company standard a live admin's to set or clear.
    async setNoteTier(id, tier) {
      const n = findById(store.notes, id)
      if (!noteMayChange(n)) throw notFound(id)
      if (!['personal', 'shared', 'company_standard'].includes(tier)) throw tvError('23514', 'new row for relation "notes" violates check constraint "notes_tier_chk"')
      if (tier !== noteTier(n)) {
        if ([tier, noteTier(n)].includes('company_standard')) {
          if (!liveAdmin()) throw tvError('42501', 'Only a workspace admin makes a note the company standard, or takes it back.')
        } else if (n.owner_id !== userId) {
          throw tvError('42501', 'Only its owner shares a note, or makes it private again.')
        }
        // An admin may not make someone else's note personal, which would make it no longer theirs to see.
        if (tier === 'personal' && n.owner_id !== userId) throw tvError('42501', 'new row violates row-level security policy for table "notes"')
      }
      return clone(patch(store.notes, id, { tier, updated_by: by }))
    },
    async restoreNote(id) {
      const n = findById(store.notes, id)
      if (!noteMayHandle(n)) {
        throw tvError('42501', 'That note is not one you can bring back.')
      }
      if (!n.deleted_at) return false
      n.deleted_at = null
      n.deleted_by = null
      return true
    },
    async saveNoteDoc(id, { ydocState, bodyPreview, expectedVersion }) {
      const n = findById(store.notes, id)
      if (!n) throw notFound(id)
      if (!noteMayChange(n) || n.deleted_at || n.version !== expectedVersion) return null
      return clone(patch(store.notes, id, { ydoc_state: ydocState, body_preview: bodyPreview ?? n.body_preview, version: n.version + 1, updated_by: by }))
    },
    // 0125: to the trash for 30 days, with its way back; true when it went.
    async deleteNote(id) {
      const n = findById(store.notes, id)
      if (!noteMayHandle(n)) {
        throw tvError('42501', 'That note is not one you can put in the trash.')
      }
      if (n.deleted_at) return false
      n.deleted_at = now()
      n.deleted_by = userId
      return true
    },
    async listNoteSubjects() {
      return clone([...store.noteSubjects].sort((a, b) => (a.position - b.position) || a.label.localeCompare(b.label)))
    },
    async createNoteSubject({ label, position = 0 }) {
      return clone(upsert(store.noteSubjects, { workspace_id: workspaceId, owner_id: by, label, position, created_by: by, updated_by: by }))
    },
    async patchNoteSubject(id, fields) { return clone(patch(store.noteSubjects, id, fields)) },
    async retagNoteSubject(oldLabel, newLabel) {
      const ids = []
      // As the cloud: the owner's own, the company standard and the trash left as they are (fn_notes_guard, the read policy).
      for (const n of store.notes) {
        if (n.owner_id === userId && n.subject === oldLabel && noteTier(n) !== 'company_standard' && !n.deleted_at) {
          n.subject = newLabel; n.updated_at = now(); ids.push(n.id)
        }
      }
      return ids
    },
    async deleteNoteSubject(id) { remove(store.noteSubjects, id) },

    // ── Ingestion ────────────────────────────────────────────────────────────
    async createIngestionRun(run) { return clone(upsert(store.ingestionRuns, { workspace_id: workspaceId, created_by: by, ...run })) },
    async updateIngestionRun(runId, fields) { return clone(patch(store.ingestionRuns, runId, fields)) },
    async listIngestionChunks(runId) { return clone(store.ingestionChunks.filter(c => c.run_id === runId)) },
    async upsertIngestionChunk(chunk) { return clone(upsert(store.ingestionChunks, chunk)) },
    async updateChunk(chunk) { patch(store.ingestionChunks, chunk.id, chunk) },

    // ── Rate cards ───────────────────────────────────────────────────────────
    async listRateCards(wsId) { return clone(live(store.rateCards.filter(c => c.workspace_id === wsId))) },
    async upsertRateCard(card) { return clone(upsert(store.rateCards, { workspace_id: workspaceId, is_default: false, ...card })) },
    async deleteRateCard(id) { softDelete(store.rateCards, id, by) },
    async restoreRateCard(id) { return restore(store.rateCards, id) },
    async listRateCardEntries(rateCardId) { return clone(store.rateCardEntries.filter(e => e.rate_card_id === rateCardId)) },
    async upsertRateCardEntry(entry) { return clone(upsert(store.rateCardEntries, { currency: 'USD', ...entry })) },
    async deleteRateCardEntry(id) { remove(store.rateCardEntries, id) },

    // ── Task templates ───────────────────────────────────────────────────────
    async listTaskTemplates(wsId) {
      return clone(store.taskTemplates.filter(t => t.workspace_id === wsId).sort((a, b) => a.name.localeCompare(b.name)))
    },
    async listProjectTaskTemplates(projectId) {
      return clone(store.taskTemplates.filter(t => !t.project_id || t.project_id === projectId).sort((a, b) => a.name.localeCompare(b.name)))
    },
    async upsertTaskTemplate(template) { return clone(upsert(store.taskTemplates, { workspace_id: workspaceId, created_by: by, ...template, updated_by: by })) },
    async updateTaskTemplate(id, fields) { return clone(patch(store.taskTemplates, id, { ...fields, updated_by: by })) },
    async deleteTaskTemplate(id) { remove(store.taskTemplates, id) },

    // ── Team (the cloud mapping of the workspace directory) ──────────────────
    async listTeamMembers() {
      return clone(store.members.filter(m => m.is_active !== false).map(m => ({
        id: m.user_id, user_id: m.user_id,
        name: m.display_name || m.username || '(unnamed)',
        username: m.username, title: m.title || '', department: m.department || '',
        avatar_url: m.avatar_url || null, email: m.email || null, app_role: m.app_role,
        employment_type: 'fulltime',
      })))
    },

    // ── Budget ───────────────────────────────────────────────────────────────
    async listBudgetLines(projectId) { return clone(store.budgetLines.filter(l => l.project_id === projectId).sort((a, b) => a.sort_order - b.sort_order)) },
    async upsertBudgetLine(line) { return clone(upsert(store.budgetLines, { workspace_id: workspaceId, created_by: by, ...line, updated_by: by })) },
    async updateBudgetLine(id, _projectId, fields) { return clone(patch(store.budgetLines, id, { ...fields, updated_by: by })) },
    async deleteBudgetLine(id) { remove(store.budgetLines, id) },
    async listBudgetActuals(projectId) { return clone(store.budgetActuals.filter(a => a.project_id === projectId)) },
    async upsertBudgetActual(actual) { return clone(upsert(store.budgetActuals, { workspace_id: workspaceId, created_by: by, ...actual, updated_by: by })) },
    async updateBudgetActual(id, _projectId, fields) { return clone(patch(store.budgetActuals, id, { ...fields, updated_by: by })) },
    async deleteBudgetActual(id) { remove(store.budgetActuals, id) },
    async listBudgetVersions(projectId) { return clone(store.budgetVersions.filter(v => v.project_id === projectId)) },
    async upsertBudgetVersion(version) {
      if (version?.is_active) for (const v of store.budgetVersions) if (v.project_id === version.project_id) v.is_active = false
      return clone(upsert(store.budgetVersions, { workspace_id: workspaceId, created_by: by, ...version, updated_by: by }))
    },
    // Post-overhaul S5: the cloud's UPDATE of only the named columns, under
    // the money gate (an UPDATE it refuses returns no row: the 42501 here).
    async patchBudgetVersion(projectId, id, fields) {
      const row = store.budgetVersions.find(v => v.id === id && v.project_id === projectId)
      if (!row || !passesMoneyGate(projectId)) throw forbidden('you cannot change this bid version')
      const { id: _i, project_id: _p, workspace_id: _w, created_at: _c, created_by: _cb, ...rest } = fields || {}
      return clone(patch(store.budgetVersions, id, { ...rest, updated_by: by, updated_at: now() }))
    },
    // 0089 §4, select_budget_version: one write, every other version cleared;
    // null clears them all (F13).
    async selectBudgetVersion(projectId, versionId) {
      if (!passesMoneyGate(projectId)) throw forbidden(SELECTED_BID_ONLY)
      const target = versionId || null
      if (target && !store.budgetVersions.some(v => v.id === target && v.project_id === projectId)) throw missing(VERSION_NOT_HERE)
      for (const v of store.budgetVersions) {
        if (v.project_id !== projectId) continue
        const want = v.id === target
        if (!!v.is_active !== want) { v.is_active = want; v.updated_at = now(); v.updated_by = by }
      }
      return target
    },
    // 0090 §3, set_aside_schedule_rows: the named tasks, phases and key dates
    // of one project set aside (on) or brought back, in one write. Trashed
    // rows, rows of another project and rows already in the asked state are
    // untouched (an earlier stamp is kept). Past the money gate only.
    async setAsideRows(projectId, { on, tasks = [], phases = [], milestones = [] } = {}) {
      if (!passesMoneyGate(projectId)) throw forbidden(SET_ASIDE_ONLY)
      const at = on ? now() : null
      const counts = { tasks: 0, phases: 0, milestones: 0 }
      for (const [kind, list, ids] of [['tasks', store.tasks, tasks], ['phases', store.phases, phases], ['milestones', store.milestones, milestones]]) {
        const want = new Set((ids || []).map(String))
        for (const r of list) {
          if (r.project_id !== projectId || !want.has(String(r.id)) || r.deleted_at) continue
          if (on ? r.set_aside_at : !r.set_aside_at) continue
          if (on) r.set_aside_at = at
          else delete r.set_aside_at
          counts[kind] += 1
        }
      }
      return { set_aside_at: at, ...counts }
    },
    // The FKs' ON DELETE SET NULL: the project's locked (0037) and open
    // (0089) pointers to the deleted version are cleared with it.
    async deleteBudgetVersion(id) {
      const row = store.budgetVersions.find(v => v.id === id)
      remove(store.budgetVersions, id)
      const project = row ? projectOf(row.project_id) : null
      if (project) {
        if (project.budget_active_version_id === id) project.budget_active_version_id = null
        if (project.open_budget_version_id === id) project.open_budget_version_id = null
      }
    },
    async listExpenses(projectId) { return clone(store.expenses.filter(e => e.project_id === projectId)) },
    async upsertExpense(expense) { return clone(upsert(store.expenses, { workspace_id: workspaceId, created_by: by, asset_ids: [], phase_ids: [], task_ids: [], file_ids: [], ...expense, updated_by: by })) },
    async updateExpense(id, _projectId, fields) { return clone(patch(store.expenses, id, { ...fields, updated_by: by })) },
    async deleteExpense(id) { remove(store.expenses, id) },
    async listProjectRateOverrides(projectId) { return clone(store.rateOverrides.filter(o => o.project_id === projectId)) },
    async upsertProjectRateOverride(override) { return clone(upsert(store.rateOverrides, { workspace_id: workspaceId, created_by: by, ...override, updated_by: by })) },
    async deleteProjectRateOverride(id) { remove(store.rateOverrides, id) },

    // ── Scenes, shots, levels, experiences ───────────────────────────────────
    // Build 6 (0150, 0151): created and changed under the items rule (a
    // reviewer seat's too), deleted under the central rule only: a delete it
    // hides reaches no row (the cloud's DELETE answers nothing either).
    async listScenes(projectId) { return clone(store.scenes.filter(s => s.project_id === projectId)) },
    async upsertScene(scene) { return upsertItemRow('scenes', { workspace_id: workspaceId, created_by: by, ...scene, updated_by: by }) },
    // Hard deletes, as in the cloud; rule 8's sweep runs with each (above).
    //
    // A scene takes its SHOTS with it (review round 1, addendum C). In the
    // cloud 0040's shots.scene_id is ON DELETE CASCADE, so every shot of the
    // scene goes in the same statement and each shot's own FK actions follow:
    // its items leave every list, archived ones included, and its tasks lose
    // their shot_id. Keeping the shots here (as the fixtures did until R1)
    // left a shot with a dangling scene_id still listed in other lists, a
    // state the cloud cannot hold — and a walkthrough on the fixtures could
    // never show the stale item a cloud list write would then trip over.
    // VW1c (0098): each row deleted for good also leaves the groupings that
    // name it (sweepGroupingsOf, the twin of fn_item_groupings_forget, which
    // fires for the scene and for each shot its CASCADE takes).
    async deleteScene(id, _projectId) {
      const scene = findById(store.scenes, id)
      if (scene && !centralRule(scene.project_id)) return
      // Review round 1 (R1-2): the shots in id order (code unit), so two
      // groupings that shrink to one set keep the same survivor here, on the
      // desktop and on screen (the cloud's cascade order is its own; the live
      // channel brings its answer).
      const shots = store.shots.filter(s => s.scene_id === id)
        .sort((a, b) => (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0))
      remove(store.scenes, id)
      sweepShotListLinks('scene_id', id)
      sweepTaskItemsOf('scene', id)
      if (scene) sweepGroupingsOf('scene', id, scene.project_id)
      for (const shot of shots) {
        remove(store.shots, shot.id)
        sweepShotListLinks('shot_id', shot.id)
        sweepTaskItemsOf('shot', shot.id)
        sweepGroupingsOf('shot', shot.id, shot.project_id)
      }
    },
    async listShots(projectId) { return clone(store.shots.filter(s => s.project_id === projectId)) },
    async upsertShot(shot) { return upsertItemRow('shots', { workspace_id: workspaceId, created_by: by, ...shot, updated_by: by }) },
    // BC2: a shot's takes go with it, as 0091's shot_takes_shot_fk CASCADE
    // takes them on the cloud (the provider's undo puts them back).
    async deleteShot(id, _projectId) {
      const shot = findById(store.shots, id)
      if (shot && !centralRule(shot.project_id)) return
      remove(store.shots, id); sweepShotListLinks('shot_id', id); sweepTaskItemsOf('shot', id); store.shotTakes = store.shotTakes.filter(t => t.shot_id !== id)
      if (shot) sweepGroupingsOf('shot', id, shot.project_id)
    },
    async listLevels(projectId) { return clone(store.levels.filter(s => s.project_id === projectId)) },
    async upsertLevel(level) { return upsertItemRow('levels', { workspace_id: workspaceId, created_by: by, ...level, updated_by: by }) },
    async deleteLevel(id) {
      const level = findById(store.levels, id)
      if (level && !centralRule(level.project_id)) return
      remove(store.levels, id); sweepTaskItemsOf('level', id)
      if (level) sweepGroupingsOf('level', id, level.project_id)
    },
    async listExperiences(projectId) { return clone(store.experiences.filter(s => s.project_id === projectId)) },
    async upsertExperience(exp) { return upsertItemRow('experiences', { workspace_id: workspaceId, created_by: by, ...exp, updated_by: by }) },
    async deleteExperience(id) {
      const experience = findById(store.experiences, id)
      if (experience && !centralRule(experience.project_id)) return
      remove(store.experiences, id); sweepTaskItemsOf('experience', id)
      if (experience) sweepGroupingsOf('experience', id, experience.project_id)
    },

    // ── Shot lists, items, edits (0084; the S3a contract's nine methods plus
    //    round 1's two membership deltas and round 2's reorder) ──────────────
    // Same names, signatures, rules and refusal texts as the Supabase and
    // Local Server adapters. There is no delete of a list or an edit: they
    // are archived, never deleted (D4/D18). No role check here — the fixtures
    // sign in as Mara, a workspace admin, who may do everything D8 allows
    // (build 6's rules, guardWrite above, are not asked of shot lists yet).
    //
    // Where one input breaks several rules, the refusal is the one the
    // database reaches first: on an UPDATE the guard trigger (moves, the
    // chain position, archive columns, a frozen archived row), then the CHECK
    // constraints (title, version, snapshot / items shape, own parent), then
    // the unique keys in their creation order ((title, version), then an
    // edit's one child and one root), then the foreign keys (list and parent
    // in this project). A membership write answers "not found" before it
    // looks at the payload; an archived list is no refusal there (R2-1).
    async listShotLists(projectId) {
      return clone(store.shotLists.filter(l => l.project_id === projectId).sort(byCreated))
    },

    async upsertShotList(list) {
      const body = clone(withoutUndefined(list))
      if (!body.project_id) throw invalid('A shot list needs a project.')
      const project = liveProject(body.project_id)
      if (!project) throw notFound(body.project_id)
      const stored = body.id ? findById(store.shotLists, body.id) : null
      if (stored) {
        if (stored.project_id !== body.project_id) throw forbidden('a shot_lists row cannot move to another project')
        guardArchived(body, stored, { archiveOnly: LIST_ARCHIVE_ONLY, frozen: LIST_FROZEN })
      } else if (body.archived_at || body.archived_by) {
        throw forbidden(LIST_ARCHIVE_ONLY)
      }
      const row = stored
        ? { ...stored, ...body }
        : { version: 1, summary: null, snapshot: {}, archived_at: null, archived_by: null, ...body }
      validateVersioned(row, 'A shot list')
      if ('snapshot' in body && !isPlainObject(body.snapshot)) throw invalid("A shot list's snapshot must be an object.")
      // Stored TRIMMED (review round 1, addendum D; 0084's guard does
      // NEW.title := btrim(NEW.title)), so "Main" and "Main " are one title
      // and the (title, version) key compares what is actually stored.
      row.title = row.title.trim()
      const clash = store.shotLists.find(l => l.project_id === row.project_id && l.id !== row.id
        && String(l.title || '').trim() === row.title && Number(l.version) === row.version)
      if (clash) throw conflict(`There is already a shot list called "${versionedLabel(clash)}".`)
      return clone(upsert(store.shotLists, stored
        ? { ...row, updated_by: by }
        : { ...row, workspace_id: project.workspace_id ?? workspaceId, created_by: by, updated_by: by }))
    },

    /**
     * Post-overhaul S3b: change ONLY the named columns of a stored list — the
     * cloud's UPDATE, the Local Server's partial POST. Every rule of the
     * upsert above applies (it is the upsert, given the stored row's id and
     * project), but a list this project does not hold is not found here,
     * never a new one; the row's identity comes from the arguments.
     */
    async patchShotList(projectId, listId, patch) {
      if (!listIn(projectId, listId)) throw missing('shot list not found')
      const { id: _id, project_id: _project, workspace_id: _workspace, ...cols } = patch || {}
      return adapter.upsertShotList({ ...cols, id: listId, project_id: projectId })
    },

    async listShotListItems(projectId) {
      return clone(store.shotListItems.filter(i => i.project_id === projectId).sort(byPosition))
    },

    /**
     * Replace ONE list's whole membership (replace_shot_list_items(), 0084
     * §10d) — tooling and bulk restores only; the provider writes deltas
     * (below), because a whole set from one client's stale view deletes a
     * collaborator's newer items (review round 1, addendum A). Everything is
     * validated before anything is written (planItemWrites). Items of this
     * list that are not named are deleted. An archived list is written like
     * any other (R2-1: a bulk restore must reach it).
     */
    async replaceShotListItems(projectId, listId, items) {
      const list = listForItems(projectId, listId)
      const planned = planItemWrites(projectId, listId, items)
      assertEachOnce(planned)
      const next = materialiseItems(list, planned)
      store.shotListItems = [...store.shotListItems.filter(r => r.shot_list_id !== listId), ...next]
      return clone([...next].sort(byPosition))
    },

    /**
     * The membership DELTA write (upsert_shot_list_items(), 0084 §10e; review
     * round 1, addendum A): insert the given rows and update the given rows of
     * THIS list, and touch nothing else — no unnamed item is ever deleted, so
     * an add from a stale view cannot remove what a collaborator added since.
     * An unknown id IS inserted, which is why a reorder does not come through
     * here (repositionShotListItems below, R2-2). An id of another list is
     * skipped. Validation is the
     * replace's, and the list AFTER the write must still hold each scene and
     * shot once: the unnamed rows are counted with the written ones (a row
     * re-sent with its own scene is not a duplicate of itself). Returns the
     * rows written, in the order given (the RPC's RETURNING); skipped ones
     * are absent.
     */
    async upsertShotListItems(projectId, listId, items) {
      const list = listForItems(projectId, listId)
      const planned = planItemWrites(projectId, listId, items)
      const named = new Set(planned.map(p => p.id).filter(Boolean))
      assertEachOnce([
        ...store.shotListItems.filter(r => r.shot_list_id === listId && !named.has(r.id)),
        ...planned,
      ])
      const written = materialiseItems(list, planned)
      const writtenIds = new Set(written.map(r => r.id))
      store.shotListItems = [...store.shotListItems.filter(r => !writtenIds.has(r.id)), ...written]
      return clone(written)
    },

    /**
     * The REORDER write (upsert_shot_list_items(p_list, p_items,
     * p_positions_only => true), 0084 §10e; review round 2, R2-2): set
     * `position` on rows that EXIST in THIS list and change nothing else.
     * Why not the upsert: planReorderList re-numbers the whole group from this
     * client's cached view, so the rows it sends can include an item a
     * collaborator has removed since — and an upsert re-inserted it, silently
     * undoing their removal (r2 sql2#1, provider2#2, parity2#0; the same for
     * a reorder's undo and redo). So an id that is unknown, or belongs to
     * another list, is SKIPPED, never inserted. scene_id / shot_id in the
     * payload are ignored (the provider sends whole rows).
     *
     * Validated before anything is written, in payload order, with the Local
     * Server's and the cloud adapter's words and order (electron/
     * rabbitShotLists.cjs planRepositions; the cloud adapter checks the same
     * before its request, because the SQL's positions-only arm is silent): the
     * 404, the array, then per item its id, its position — REQUIRED here,
     * unlike the upsert's "missing = its index": a move with no destination
     * is a malformed request — and an id named twice, skipped or not (the
     * SQL's UPDATE ... FROM would apply one of the two unpredictably). An
     * archived list is moved like any other (R2-1). Each row written gets
     * updated_at / updated_by, as fn_audit_touch stamps every UPDATE, even
     * one that leaves the position as it was. Returns the rows updated, in
     * the order given; skipped ids are absent.
     */
    async repositionShotListItems(projectId, listId, items) {
      const list = listForItems(projectId, listId)
      if (!Array.isArray(items)) throw invalid(ITEM.notArray)
      const own = new Map(store.shotListItems.filter(r => r.shot_list_id === list.id).map(r => [r.id, r]))
      const seen = new Set()
      const moves = new Map()
      for (const it of items) {
        if (!isPlainObject(it) || !present(it.id)) throw invalid(ITEM.repositionId)
        if (!Number.isInteger(it.position) || it.position < 0) throw invalid(ITEM.position)
        const id = String(it.id)
        if (seen.has(id)) throw invalid(ITEM.idTwice)
        seen.add(id)
        if (own.has(id)) moves.set(id, it.position)
      }
      const at = now()
      const updated = [...moves].map(([id, position]) => ({ ...own.get(id), position, updated_at: at, updated_by: by }))
      const byId = new Map(updated.map(r => [r.id, r]))
      store.shotListItems = store.shotListItems.map(r => byId.get(r.id) || r)
      return clone(updated)
    },

    /**
     * Remove exactly the named items of THIS list (the cloud's plain DELETE
     * ... WHERE shot_list_id = list AND id IN (...); review round 1, addendum
     * A). An id that is not one of this list's items — unknown, or another
     * list's — is ignored, never an error. Returns { deleted: [ids actually
     * deleted] }, in the order given, each once.
     */
    async deleteShotListItems(projectId, listId, itemIds) {
      listForItems(projectId, listId)
      if (!Array.isArray(itemIds)) throw invalid(ITEM.idsNotArray)
      const own = new Set(store.shotListItems.filter(r => r.shot_list_id === listId).map(r => r.id))
      const deleted = [...new Set(itemIds.filter(present).map(String))].filter(id => own.has(id))
      const gone = new Set(deleted)
      store.shotListItems = store.shotListItems.filter(r => !gone.has(r.id))
      return { deleted }
    },

    async listEdits(projectId) {
      return clone(store.edits.filter(e => e.project_id === projectId).sort(byCreated))
    },

    // FX4 review round 1 (R1-03): `{ expectSavedAt }` (a string, or null for
    // none) is refused with 409 / code `edit_saved_since` when the stored
    // edit carries another Save — as the Local Server's route and the cloud's
    // conditional update do.
    async upsertEdit(edit, opts) {
      const body = clone(withoutUndefined(edit))
      if (!body.project_id) throw invalid('An edit needs a project.')
      const project = liveProject(body.project_id)
      if (!project) throw notFound(body.project_id)
      const stored = body.id ? findById(store.edits, body.id) : null
      if (stored && opts && Object.prototype.hasOwnProperty.call(opts, 'expectSavedAt')) {
        const have = stored.snapshot && typeof stored.snapshot.saved_at === 'string' ? stored.snapshot.saved_at : null
        if (have !== (opts.expectSavedAt ?? null)) throw refusal(409, EDIT_SAVED_SINCE, EDIT_SAVED_SINCE_MESSAGE)
      }
      if (stored) {
        if (stored.project_id !== body.project_id) throw forbidden('a edits row cannot move to another project')
        if ('shot_list_id' in body && body.shot_list_id !== stored.shot_list_id) {
          throw forbidden('an edit cannot move to another shot list')
        }
        // D6 (review round 1, addendum E; 0084 §7a): an edit's place in its
        // chain is fixed when it is made — its parent already exists then —
        // which is what makes a cycle impossible. Only a CHANGE is refused:
        // the whole row re-sent with its own parent passes.
        if ('parent_edit_id' in body && (body.parent_edit_id || null) !== (stored.parent_edit_id || null)) {
          throw forbidden(CHAIN_FIXED)
        }
        guardArchived(body, stored, { archiveOnly: EDIT_ARCHIVE_ONLY, frozen: EDIT_FROZEN })
      } else if (body.archived_at || body.archived_by) {
        throw forbidden(EDIT_ARCHIVE_ONLY)
      }
      const row = stored
        ? { ...stored, ...body }
        : { version: 1, summary: null, parent_edit_id: null, items: [], snapshot: null, archived_at: null, archived_by: null, ...body }
      validateVersioned(row, 'An edit')
      if (!Array.isArray(row.items)) throw invalid("An edit's items must be a list.")
      if (row.snapshot != null && !isPlainObject(row.snapshot)) throw invalid("An edit's snapshot must be an object.")
      const badParent = "an edit's parent must be another edit of the same shot list"
      if (row.parent_edit_id && row.parent_edit_id === row.id) throw invalid(badParent) // edits_not_own_parent_chk
      row.title = row.title.trim() // stored trimmed (addendum D), as for lists
      const clash = store.edits.find(e => e.project_id === row.project_id && e.shot_list_id === row.shot_list_id
        && e.id !== row.id && String(e.title || '').trim() === row.title && Number(e.version) === row.version)
      if (clash) throw conflict(`This shot list already has an edit called "${versionedLabel(clash)}".`)
      // D6, one linear chain per list (addendum E; 0084 §5's two partial
      // unique indexes, archived edits included): no edit has two children,
      // and a list has one root. A new edit continues from the LATEST one.
      // The child index is not per list, exactly as in 0084.
      const parentId = row.parent_edit_id || null
      if (parentId && store.edits.some(e => e.id !== row.id && e.parent_edit_id === parentId)) {
        throw conflict(CHAIN_ONE_CHILD)
      }
      if (!parentId && store.edits.some(e => e.id !== row.id && e.shot_list_id === row.shot_list_id && !e.parent_edit_id)) {
        throw conflict(CHAIN_ONE_ROOT)
      }
      if (!row.shot_list_id || !listIn(row.project_id, row.shot_list_id)) {
        throw invalid('an edit belongs to a shot list of this project')
      }
      if (row.parent_edit_id) {
        // edits_parent_same_list_fk: the parent is an edit of the SAME list (D6's one linear chain).
        const parent = findById(store.edits, row.parent_edit_id)
        if (!parent || parent.shot_list_id !== row.shot_list_id) throw invalid(badParent)
      }
      return clone(upsert(store.edits, stored
        ? { ...row, updated_by: by }
        : { ...row, workspace_id: project.workspace_id ?? workspaceId, created_by: by, updated_by: by }))
    },

    /** set_active_shot_list(): null clears (no active list = every scene and shot, D10). */
    async setActiveShotList(projectId, listId) {
      if (!liveProject(projectId)) throw missing('project not found')
      const next = listId || null
      if (next) {
        const list = listIn(projectId, next)
        if (!list) throw missing('shot list not found in this project')
        if (list.archived_at) throw conflict('an archived shot list cannot be made active — restore it first')
      }
      patch(store.projects, projectId, stampBy({ active_shot_list_id: next }))
      return next
    },

    async archiveShotList(projectId, listId, archived = true) {
      const project = liveProject(projectId)
      const list = project ? listIn(projectId, listId) : null
      if (!list) throw missing('shot list not found')
      const on = archived == null ? true : Boolean(archived) // COALESCE(p_archived, true)
      if (on && project.active_shot_list_id === listId) {
        throw conflict('the active shot list cannot be archived — make another list active first')
      }
      return clone(setArchived(store.shotLists, list, on))
    },

    async archiveEdit(projectId, editId, archived = true) {
      const edit = liveProject(projectId) ? store.edits.find(e => e.id === editId && e.project_id === projectId) : null
      if (!edit) throw missing('edit not found')
      const on = archived == null ? true : Boolean(archived)
      return clone(setArchived(store.edits, edit, on))
    },

    // ── Folders and the project mirror ───────────────────────────────────────
    async listFolders(projectId) {
      return clone(store.folders.filter(f => f.project_id === projectId && !f.deleted_at).sort((a, b) => a.path.localeCompare(b.path)))
    },
    async ensureProjectFolders(projectId, project) {
      for (const planned of planProjectFolders(project || projectOf(projectId))) materialiseFolder(projectId, planned)
      return adapter.listFolders(projectId)
    },
    // S4c: a shot's folder nests in its scene's (the scene found in the
    // store, the scene's folder ensured first); an existing folder keeps
    // its parent — the cloud adapter's rule, so the fake cloud re-files a
    // project exactly as the real one does.
    async ensureEntityFolder(projectId, project, entityType, entity) {
      const scene = entityType === 'shot' && entity?.scene_id ? (store.scenes.find(s => s.id === entity.scene_id) || null) : null
      const planned = planEntityFolder(project || projectOf(projectId), entityType, entity, scene)
      if (!planned) return null
      const fk = ENTITY_FK_COLUMN[entityType]
      const mine = store.folders.find(f => f.project_id === projectId && f[fk] && f[fk] === entity?.id)
      if (mine) {
        const parent = mine.parent_id ? store.folders.find(f => f.id === mine.parent_id) : null
        const keptPath = parent ? `${parent.path ? parent.path + '/' : ''}${planned.folder.slug}` : planned.folder.path
        if (mine.path !== keptPath) {
          // Build 6: folders_update asks the central rule (the cloud's `.single()` refuses the row it hides).
          if (!centralRule(projectId)) throw rlsRefused('folders')
          mine.slug = planned.folder.slug; mine.path = keptPath; mine.label = planned.folder.label; mine.updated_at = now()
        }
        return clone(mine)
      }
      materialiseFolder(projectId, planned.category)
      if (planned.parent) {
        const sceneRow = await adapter.ensureEntityFolder(projectId, project, 'scene', scene)
        if (sceneRow && sceneRow.path !== planned.folder.parentPath) {
          planned.folder.parentPath = sceneRow.path
          planned.folder.path = `${sceneRow.path}/${planned.folder.slug}`
        }
      }
      return clone(materialiseFolder(projectId, planned.folder))
    },

    // S4c: the one-time re-filing, in memory — the cloud adapter's shape and
    // order (the scene's folder, the files' keys, then the folder row; the
    // empty SHOTS category last), on the fixtures' own key shape
    // (…/projects/<pid>/<folder path>/<name>). Nothing is deleted; a second
    // run finds nothing to move.
    async refileShotFolders(projectId, project, opts = {}) {
      const progress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {}
      const folders = store.folders.filter(f => f.project_id === projectId)
      const pending = pendingShotRefiling({ folders, shots: store.shots, scenes: store.scenes })
      // Build 6: folders_update and files_update ask the central rule; the
      // cloud leaves each shot where it is, named with its reason.
      if (!centralRule(projectId)) {
        const reason = rlsRefused('folders').message
        return { moved: [], left: pending.map(p => ({ shotId: p.shot.id, name: p.folder.slug, from: p.folder.path, reason })), removedShotsCategory: false }
      }
      const moved = []
      for (const p of pending) {
        progress({ shot: p.shot, name: p.folder.slug, done: moved.length, total: pending.length })
        const sceneFolder = await adapter.ensureEntityFolder(projectId, project || projectOf(projectId), 'scene', p.scene)
        const toPath = `${sceneFolder.path}/${p.folder.slug}`
        const fromMark = `/projects/${projectId}/${p.folder.path}/`
        const toMark = `/projects/${projectId}/${toPath}/`
        let n = 0
        for (const f of store.files) {
          if (f.project_id !== projectId) continue
          const mine = (f.shot_id && String(f.shot_id) === String(p.shot.id)) || (f.folder_id && f.folder_id === p.folder.id)
          if (!mine) continue
          if (typeof f.storage_path === 'string' && f.storage_path.includes(fromMark)) {
            f.storage_path = f.storage_path.replace(fromMark, toMark)
            n += 1
          }
          if (typeof f.thumbnail_url === 'string' && f.thumbnail_url.includes(fromMark)) {
            const before = f.thumbnail_url
            f.thumbnail_url = before.replace(fromMark, toMark)
            // The generated picture follows its key, as the bucket's object does.
            if (store.thumbnails.has(before)) { store.thumbnails.set(f.thumbnail_url, store.thumbnails.get(before)); store.thumbnails.delete(before) }
          }
        }
        const row = store.folders.find(f => f.id === p.folder.id)
        row.parent_id = sceneFolder.id
        row.path = toPath
        row.updated_at = now()
        moved.push({ shotId: p.shot.id, name: p.folder.slug, from: p.folder.path, to: toPath, files: n })
      }
      let removedShotsCategory = false
      const after = store.folders.filter(f => f.project_id === projectId)
      const category = shotsCategoryRow(after)
      if (category && shotsCategoryEmpty(after)) { remove(store.folders, category.id); removedShotsCategory = true }
      return { moved, left: [], removedShotsCategory }
    },
    async writeProjectManifest(projectId, manifest) { store.manifests[projectId] = clone(manifest); return { ok: true } },
    async writeProjectRates(projectId, mirror) { store.ratesMirror[projectId] = clone(mirror); return { ok: true } },
    // MO4 (0130): a folder that is or holds a board goes to the trash, never by a delete (fn_folders_board_guard).
    async deleteFolder(id) {
      // Build 6: folders_delete asks the central rule; a delete it hides reaches no row.
      const folder = findById(store.folders, id)
      if (folder && !centralRule(folder.project_id)) return
      const below = new Set([id])
      for (let grew = true; grew; ) {
        grew = false
        for (const f of store.folders) if (below.has(f.parent_id) && !below.has(f.id)) { below.add(f.id); grew = true }
      }
      if ((store.boardsFx?.boards || []).some(b => below.has(b.folder_id))) {
        const err = new Error(BOARD_WORDS.boardDeleted)
        err.code = '42501'
        throw err
      }
      remove(store.folders, id)
    },

    // ── Milestones (0067 + 0077 — Track A A2, merged 2026-09-29) ─────────────
    // The cloud shape, method for method: list(projectId) is the live rows by
    // date; delete(id, projectId) is SOFT (ruling 38: trash + undo) and
    // restore answers the RPC's boolean (false = already live); destroy is the
    // HARD delete RabbitProvider uses for the undo of a CREATE; the trash list
    // is newest first and carries purges_at for the panel's 30-day countdown
    // (0014 §4). patch is the per-field write the provider prefers when it
    // exists (0077's last-field-wins).
    async listMilestones(projectId) {
      return clone(live(store.milestones.filter(m => m.project_id === projectId)).sort(byMilestoneDate))
    },
    // Build 6: every write of a key date asks the central rule (its Trash fn_trash_authz).
    async upsertMilestone(row) { guardUpsert('milestones', store.milestones, unstamped(row)); return clone(upsert(store.milestones, unstamped(row))) },
    async patchMilestone(id, fields) { guardPatch('milestones', store.milestones, id, unstamped(fields)); return clone(patch(store.milestones, id, unstamped(fields))) },
    async deleteMilestone(id, _projectId) { trashAuthz(findById(store.milestones, id)?.project_id); trash(store.milestones, id) },
    async destroyMilestone(id, _projectId) {
      const m = findById(store.milestones, id)
      if (m && !centralRule(m.project_id)) return
      remove(store.milestones, id)
    },
    async restoreMilestone(id, _projectId) { trashAuthz(findById(store.milestones, id)?.project_id); return restore(store.milestones, id) },
    async listTrashedMilestones(projectId) {
      return clone(store.milestones
        .filter(m => m.project_id === projectId && m.deleted_at)
        .sort((a, b) => String(b.deleted_at).localeCompare(String(a.deleted_at)))
        .map(m => ({ ...m, purges_at: new Date(Date.parse(m.deleted_at) + 30 * 86400000).toISOString() })))
    },

    // ── Realtime: nothing to subscribe to; report a joined channel ───────────
    // The provider reads Supabase channel statuses ('SUBSCRIBED' → live), and
    // refetches the project on every join, so the answer is the real one.
    subscribeProjectChanges(projectId, _callback, opts = {}) {
      const t = setTimeout(() => {
        opts.onStatus?.('SUBSCRIBED')
        opts.onPresence?.(store.members.slice(0, 3).map(m => ({ user_id: m.user_id, label: m.display_name, avatar_url: m.avatar_url })))
      }, 0)
      return () => clearTimeout(t)
    },
    subscribeWorkspaceChanges(_workspaceId, _callback, opts = {}) {
      const t = setTimeout(() => {
        opts.onStatus?.('SUBSCRIBED')
        opts.onPresence?.(store.members.slice(0, 3).map(m => ({ user_id: m.user_id, label: m.display_name, avatar_url: m.avatar_url })))
      }, 0)
      return () => clearTimeout(t)
    },
    async supportsPrivateProjects() { return true },

    // ── Bins (docs/BINS_DESIGN.md §4; adapters/index.js's contract) ──────────
    // Since BC1 (0091) the fake cloud keeps the CLOUD's rules: a clip is a
    // location plus a relative path, a removed clip's takes go with it (the
    // CASCADE), a location in use cannot be removed (RESTRICT), the
    // location's address has the database's shape, and a clip's picture is
    // kept only while the company's remote-viewing switch is on (B4).
    binsCapabilities() { return binsCaps },
    async listBins(projectId) {
      const answer = takesAnswer([])
      return {
        bins: clone(store.bins.filter(b => b.project_id === projectId)),
        binFiles: clone(binFilesWithOnline().filter(f => f.project_id === projectId)),
        binRoots: clone(store.binRoots.filter(r => r.project_id === projectId)),
        binLocations: clone(store.binLocations),
        shotTakes: answer.shotTakes.filter(t => t.project_id === projectId),
        orphanTakes: answer.orphanTakes.filter(t => t.project_id === projectId),
        ffmpeg: false,
        capabilities: binsCaps,
      }
    },
    // ── Footage locations (BC1, 0091 §2; Audrey's B2) ────────────────────────
    async listBinLocations() { return clone(store.binLocations) },
    async createBinLocation(location) {
      const name = String(location?.name ?? '').trim()
      const unc_path = String(location?.unc_path ?? '').trim()
      if (!name) throw invalid(BINS_SENTENCES.locationName)
      if (!isUncPath(unc_path)) throw refusal(400, '23514', BINS_SENTENCES.locationShape)
      if (store.binLocations.some(l => l.unc_path.toLowerCase() === unc_path.toLowerCase())) throw conflict(BINS_SENTENCES.locationExists)
      const row = { id: location?.id || newId(), workspace_id: workspaceId, name, unc_path, added_by: by, created_at: now(), updated_at: now() }
      store.binLocations.push(row)
      return clone(row)
    },
    async updateBinLocation(id, fields) {
      const row = findById(store.binLocations, id); if (!row) throw missing('footage location not found')
      const p = { ...(fields || {}) }
      if ('name' in p) { p.name = String(p.name ?? '').trim(); if (!p.name) throw invalid(BINS_SENTENCES.locationName) }
      if ('unc_path' in p) {
        p.unc_path = String(p.unc_path ?? '').trim()
        if (!isUncPath(p.unc_path)) throw refusal(400, '23514', BINS_SENTENCES.locationShape)
        if (store.binLocations.some(l => l.id !== id && l.unc_path.toLowerCase() === p.unc_path.toLowerCase())) throw conflict(BINS_SENTENCES.locationExists)
      }
      delete p.id; delete p.workspace_id; delete p.added_by; delete p.created_at
      return clone(patch(store.binLocations, id, p))
    },
    async removeBinLocation(id) {
      const row = findById(store.binLocations, id); if (!row) throw missing('footage location not found')
      // ON DELETE RESTRICT: a clip never loses its address.
      if (store.binFiles.some(f => f.location_id === id)) throw refusal(409, '23503', BINS_SENTENCES.locationInUse)
      remove(store.binLocations, id)
      return clone(row)
    },
    // ── The company's switch (B5a) ───────────────────────────────────────────
    async getRemoteViewingEnabled() { return store.workspace.remote_viewing_enabled === true },
    // BC2: read for the workspace, where no project is open (Settings).
    async getWorkspaceRemoteViewing() { return store.workspace.remote_viewing_enabled === true },
    async setRemoteViewingEnabled(_workspaceId, enabled) {
      // workspaces_admin_update (0020): a workspace admin's verb.
      if (appRole !== 'admin') throw forbidden(BINS_SENTENCES.switchAdminOnly)
      store.workspace.remote_viewing_enabled = enabled === true
      return store.workspace.remote_viewing_enabled
    },
    // A clip's picture is kept only while the switch is on (B4): refused
    // before any byte, with the sentence the cloud answers.
    async postBinFileThumbnail(_projectId, id, base64) {
      const row = findById(store.binFiles, id); if (!row) throw notFound(id)
      if (!base64 || typeof base64 !== 'string') throw invalid('base64 required')
      if (store.workspace.remote_viewing_enabled !== true) throw refusal(403, 'remote_viewing_off', BINS_SENTENCES.remoteViewingOff)
      const poster_path = `projects/${row.project_id}/bin_files/${id}/${Date.now()}-poster.jpg`
      store.posters.set(id, `data:image/jpeg;base64,${base64}`)
      patch(store.binFiles, id, { poster_path })
      return { ok: true, poster_path }
    },
    // The cloud signs a poster per read; here the placeholder stands in.
    async binFilePosterUrl(_projectId, row) { return row?.id ? (store.posters.get(row.id) ?? null) : null },
    async createBin(projectId, bin) { return clone(upsert(store.bins, { project_id: projectId, workspace_id: null, kind: 'other', color: null, parent_bin_id: null, sort_order: store.bins.length, created_by: by, ...bin, updated_by: by })) },
    async updateBin(_projectId, id, fields) { return clone(patch(store.bins, id, { ...fields, updated_by: by })) },
    async deleteBin(_projectId, id, { mode = 'remove', target = null } = {}) {
      const doomed = new Set([id])
      let grew = true
      while (grew) { grew = false; for (const b of store.bins) if (!doomed.has(b.id) && doomed.has(b.parent_bin_id)) { doomed.add(b.id); grew = true } }
      const files = store.binFiles.filter(f => doomed.has(f.bin_id))
      const movedFiles = []; const removedFiles = []; let removedTakes = []
      for (const f of files) {
        if (mode === 'move' && target) { f.bin_id = target; f.updated_at = now(); movedFiles.push(clone(f)) }
        else { removedFiles.push(clone(f)) }
      }
      // A 'move' with no target is a remove (review round 1: the files must not
      // survive orphaned on a deleted bin id). BC1: a removed clip's takes go
      // with it, as 0091's CASCADE takes them; the answer carries them.
      if (!(mode === 'move' && target)) {
        const gone = new Set(removedFiles.map(f => f.id))
        removedTakes = store.shotTakes.filter(t => gone.has(t.bin_file_id)).map(t => clone(t))
        store.shotTakes = store.shotTakes.filter(t => !gone.has(t.bin_file_id))
        store.binFiles = store.binFiles.filter(f => !doomed.has(f.bin_id))
      }
      const removedBins = store.bins.filter(b => doomed.has(b.id)).map(b => clone(b))
      store.bins = store.bins.filter(b => !doomed.has(b.id))
      return { ok: true, removedBins, movedFiles, removedFiles, removedTakes }
    },
    async reorderBins(_projectId, rows) {
      for (const r of rows || []) { const b = findById(store.bins, r.id); if (b) { b.parent_bin_id = r.parent_bin_id ?? null; b.sort_order = r.sort_order ?? b.sort_order } }
      return { ok: true }
    },
    async pickBinFiles() { throw devWriteRefused('Picking files from disk') },
    async pickBinFolder() { throw devWriteRefused('Picking a folder from disk') },
    async prepareBinFiles() { throw devWriteRefused('Adding files from disk') },
    // BC2: the cloud's add_bin_files (0091), for the desktop signed in. An
    // item is a REFERENCE — one of the company's footage locations plus a
    // path inside it, the technical columns the adding computer read — never
    // bytes; an item without one is answered 'invalid', as the function does.
    // (Picking and preparing stay refused here: they are the desktop's.)
    async addBinFiles(_projectId, binId, items, createSubBins = true) {
      const bin = findById(store.bins, binId); if (!bin) throw missing('bin not found')
      if (!Array.isArray(items) || items.length === 0) throw invalid('items required')
      const MEDIA = ['video', 'still', 'sequence', 'audio', 'graphic', 'vfx', 'document', 'other']
      const COLORS = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink']
      const pos = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null)
      const text = (v) => (typeof v === 'string' && v.trim() ? v : null)
      const created = []; const bins = []; const results = []
      for (const e of items) {
        const rel = String(e?.relative_path ?? '').trim()
        const loc = e?.location_id ? store.binLocations.find(l => l.id === e.location_id) : null
        if (!loc || !rel) { results.push({ relative_path: e?.relative_path ?? null, status: 'invalid' }); continue }
        let target = bin.id
        if (createSubBins !== false && String(e.sub_bin ?? '').trim()) {
          let parent = bin.id
          for (const seg of String(e.sub_bin).split('/').map(s => s.trim()).filter(Boolean)) {
            let child = store.bins
              .filter(b => b.project_id === bin.project_id && (b.parent_bin_id ?? null) === parent && String(b.name).toLowerCase() === seg.toLowerCase())
              .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))[0]
            if (!child) {
              const siblings = store.bins.filter(b => b.project_id === bin.project_id && (b.parent_bin_id ?? null) === parent)
              child = upsert(store.bins, { project_id: bin.project_id, workspace_id: bin.workspace_id ?? null, name: seg, description: '', kind: 'footage', color: null, parent_bin_id: parent, sort_order: siblings.reduce((m, b) => Math.max(m, b.sort_order ?? 0), -1) + 1, created_by: by, updated_by: by })
              bins.push(clone(child))
            }
            parent = child.id
          }
          target = parent
        }
        const isSeq = e.is_sequence === true
        const name = String(e.original_name ?? '').trim() || rel.replace(/^.*\//, '')
        const extOf = !isSeq && /\.[A-Za-z0-9]{1,12}$/.test(name) ? name.match(/(\.[A-Za-z0-9]{1,12})$/)[1] : ''
        const order = store.binFiles.filter(f => f.bin_id === target).reduce((m, f) => Math.max(m, f.sort_order ?? 0), -1) + 1
        const row = {
          id: newId(), project_id: bin.project_id, workspace_id: bin.workspace_id ?? workspaceId, bin_id: target,
          location_id: loc.id, relative_path: rel,
          display_name: String(e.display_name ?? '').trim() || (isSeq ? name : name.replace(/\.[A-Za-z0-9]{1,12}$/, '')),
          original_name: name, extension: String(e.extension || extOf).toLowerCase(), mime_type: text(e.mime_type),
          is_sequence: isSeq, sequence_pattern: text(e.sequence_pattern),
          frame_count: pos(e.frame_count) ? Math.round(e.frame_count) : null,
          size_bytes: typeof e.size_bytes === 'number' && Number.isFinite(e.size_bytes) ? e.size_bytes : null,
          mtime: e.mtime ?? null,
          media_type: MEDIA.includes(e.media_type) ? e.media_type : isSeq ? 'sequence' : 'other',
          tags: (Array.isArray(e.tags) ? e.tags : []).map(t => String(t).trim()).filter(Boolean).slice(0, 50),
          scene_id: e.scene_id ?? null, shot_id: e.shot_id ?? null, slate: text(e.slate),
          take_number: pos(e.take_number) ? Math.floor(e.take_number) : null, take_modifier: text(e.take_modifier),
          camera: text(e.camera), roll: text(e.roll),
          shoot_day: /^\d{4}-\d{2}-\d{2}$/.test(String(e.shoot_day ?? '')) ? e.shoot_day : null,
          description: e.description ?? '', notes: e.notes ?? '',
          review_flag: ['unflagged', 'select', 'reject'].includes(e.review_flag) ? e.review_flag : 'unflagged',
          circled: e.circled === true, color: COLORS.includes(e.color) ? e.color : null,
          duration_sec: pos(e.duration_sec), width: pos(e.width) ? Math.floor(e.width) : null, height: pos(e.height) ? Math.floor(e.height) : null,
          fps: pos(e.fps), codec: text(e.codec), timecode_start: text(e.timecode_start),
          probe_status: ['pending', 'done', 'failed', 'unavailable'].includes(e.probe_status) ? e.probe_status : 'pending',
          sort_order: order, poster_path: null, added_by: by, added_at: now(), updated_at: now(),
        }
        store.binFiles.push(row)
        created.push(clone(row))
        results.push({ relative_path: rel, status: 'added', id: row.id, bin_id: target })
      }
      return { created, bins, results }
    },
    async updateBinFile(_projectId, id, fields) { return clone(withOnline(patch(store.binFiles, id, fields))) },
    async bulkUpdateBinFiles(_projectId, ids, fields) {
      const updated = []
      for (const id of ids || []) { const row = findById(store.binFiles, id); if (row) { Object.assign(row, fields, { updated_at: now() }); updated.push(clone(withOnline(row))) } }
      return { updated }
    },
    async moveBinFiles(_projectId, ids, binId) {
      const moved = []
      for (const id of ids || []) { const row = findById(store.binFiles, id); if (row) { row.bin_id = binId; row.updated_at = now(); moved.push(clone(withOnline(row))) } }
      return { moved }
    },
    async copyBinFiles(_projectId, ids, binId) {
      const created = []
      for (const id of ids || []) { const row = findById(store.binFiles, id); if (row) { const copy = { ...row, id: newId(), bin_id: binId, added_at: now(), updated_at: now() }; store.binFiles.push(copy); store.posters.set(copy.id, store.posters.get(id) ?? null); created.push(clone(withOnline(copy))) } }
      return { created }
    },
    // Removes the ROWS only (B10). BC1: a removed clip's takes go with it
    // (0091's CASCADE) and ride the answer as `removedTakes`; the provider
    // snapshots the shots' takes first and puts them back on undo.
    async removeBinFiles(_projectId, ids) {
      const set = new Set(ids || [])
      const removed = store.binFiles.filter(f => set.has(f.id)).map(f => clone(f))
      store.binFiles = store.binFiles.filter(f => !set.has(f.id))
      const removedTakes = store.shotTakes.filter(t => set.has(t.bin_file_id)).map(t => clone(t))
      store.shotTakes = store.shotTakes.filter(t => !set.has(t.bin_file_id))
      const affected = removedTakes.map(t => t.shot_id)
      for (const s of new Set(affected)) normaliseTakes(s)
      return { removed, removedTakes, ...takesAnswer(affected) }
    },
    async restoreBinFiles(_projectId, rows) {
      const restored = []; const skipped = []
      for (const r of rows || []) {
        // Reasons are the provider's vocabulary (bin_gone | unauthorized | invalid).
        if (!r?.id) { skipped.push({ id: r?.id ?? null, reason: 'invalid' }); continue }
        if (findById(store.binFiles, r.id)) { skipped.push({ id: r.id, reason: 'invalid' }); continue }
        const { online, ...row } = r
        store.binFiles.push(row) // the poster map is keyed by id and survives a remove
        restored.push(clone(withOnline(row)))
      }
      const affected = restored.flatMap(r => store.shotTakes.filter(t => t.bin_file_id === r.id).map(t => t.shot_id))
      for (const s of new Set(affected)) normaliseTakes(s)
      return { restored, skipped, ...takesAnswer(affected) }
    },
    async probeBinFile(_projectId, id) { const row = findById(store.binFiles, id); if (!row) throw notFound(id); return clone(withOnline(row)) },
    binFileThumbnailUrl(_projectId, id) { return store.posters.get(id) ?? null },
    // No bytes to stream: the poster stands in for the frame (the panel's <img>).
    binFileStreamUrl(_projectId, id) { return store.posters.get(id) ?? null },
    async binRelinkScan() { return { offline: [], candidates: [], truncated: false } },
    async binRelinkApply() { throw devWriteRefused('Relinking a drive') },
    async openBinFile() { throw devWriteRefused('Opening a file on this machine') },
    async removeBinRoot(_projectId, id) { remove(store.binRoots, id); return { ok: true } },

    // ── Shot takes ───────────────────────────────────────────────────────────
    async assignShotTakes(projectId, rows) {
      const created = []; const skipped = []; const affected = []
      for (const r of rows || []) {
        if (store.shotTakes.some(t => t.shot_id === r.shot_id && t.bin_file_id === r.bin_file_id)) { skipped.push({ shot_id: r.shot_id, bin_file_id: r.bin_file_id, reason: 'exists' }); continue }
        const position = store.shotTakes.filter(t => t.shot_id === r.shot_id).length
        const role = r.role || (position === 0 ? PRIMARY : 'alt')
        if (role === PRIMARY) for (const t of store.shotTakes) if (t.shot_id === r.shot_id && t.role === PRIMARY) t.role = 'alt'
        const row = { id: newId(), project_id: projectId, shot_id: r.shot_id, bin_file_id: r.bin_file_id, role, position, notes: r.notes || '', created_at: now(), updated_at: now() }
        store.shotTakes.push(row); created.push(clone(row)); affected.push(r.shot_id)
      }
      for (const s of new Set(affected)) normaliseTakes(s)
      return { created, skipped, ...takesAnswer(affected) }
    },
    async updateShotTake(_projectId, id, fields) {
      const row = findById(store.shotTakes, id); if (!row) throw notFound(id)
      if (fields.role === PRIMARY) for (const t of store.shotTakes) if (t.shot_id === row.shot_id && t.id !== id && t.role === PRIMARY) t.role = 'alt'
      Object.assign(row, fields, { updated_at: now() })
      normaliseTakes(row.shot_id)
      return { take: clone(row), ...takesAnswer([row.shot_id]) }
    },
    async removeShotTakes(_projectId, ids) {
      const set = new Set(ids || [])
      const removed = store.shotTakes.filter(t => set.has(t.id)).map(t => clone(t))
      store.shotTakes = store.shotTakes.filter(t => !set.has(t.id))
      const affected = removed.map(t => t.shot_id)
      for (const s of new Set(affected)) normaliseTakes(s)
      return { removed, ...takesAnswer(affected) }
    },
    async reorderShotTakes(_projectId, shotId, ids) {
      (ids || []).forEach((id, i) => { const t = findById(store.shotTakes, id); if (t && t.shot_id === shotId) t.position = i })
      normaliseTakes(shotId)
      return takesAnswer([shotId])
    },
    async replaceShotTakes(projectId, shotIds, rows) {
      const set = new Set(shotIds || [])
      store.shotTakes = store.shotTakes.filter(t => !set.has(t.shot_id))
      for (const r of rows || []) store.shotTakes.push({ id: r.id || newId(), project_id: projectId, notes: '', created_at: now(), ...r, updated_at: now() })
      for (const s of set) normaliseTakes(s)
      return takesAnswer([...set])
    },
  }

  return adapter
}
