// =============================================================================
// notesApi — every read and write of the notes pages and of the Pipeline's
// history (the assistant's track, build 5), in the shapes of the data
// contract (build 1). Everything runs as the signed-in person: the database
// decides what they may read and write, and this module only asks.
//
//   A notes page       project_notes / client_notes (kind 'shared' or
//                      'memory') and company_notes; read from its table,
//                      written ONLY through note_save, which saves while the
//                      page is still at the revision the writer started from
//                      and otherwise hands back the newer text.
//   My notes           project_personal_notes, the caller's own page only;
//                      written through personal_note_save. An admin reads
//                      someone else's page only through the logged door,
//                      personal_note_read_as_admin, and asks which pages
//                      exist with personal_note_list_for_admin (no text).
//   The gates          can_access_project_notes, can_access_client_notes:
//                      asked first, so a page a person may not read is
//                      never requested.
//   History            edit_history rows for one project or client, and the
//                      Pipeline's latest changes.
//
// A refusal becomes a sentence (NotesError). A function or table this
// database does not have yet reads as "not on this server yet" (`absent`),
// never as an empty page that a save would then fail on.
// =============================================================================

import { supabase } from '../../cloud/auth/supabaseClient'
import { devFixtures } from '../../dev/devFixtures'
import { PROJECT_SIDE_KINDS, CLIENT_SIDE_KINDS, RECENT_KINDS } from './historyKinds'
import { merge3 } from './notesMerge'
import { NotesError, notesError, ABSENT_CODES } from './notesErrors'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HISTORY_LIMIT = 100

const CHANGED_SINCE = 'That change could not be taken back: it was changed again since, the row is gone, or you may not change it.'
const WRITTEN_OVER = 'That change cannot be taken out: the page was written over there since. Change it in Notes.'

// A refused revert in words. Not a notes page's sentences: the row is a
// payment, a link, a deal, a channel's link, a client or a project. A
// database guard's own sentence (who may change a project's client or
// stage) is kept; the row-security wording is not.
function revertError(error, table, kind = null) {
  const code = error?.code ?? null
  if (ABSENT_CODES.has(code)) return new NotesError('This change cannot be taken back on this server yet.', { code, absent: true })
  if (code === '23505') {
    // A unique rule refused: whose words depend on what was written.
    const words = table === 'slack_channel_links' ? 'That Slack channel now belongs to something else.'
      : table === 'clients' ? 'Another client already has that name.'
        : kind === 'recreate' ? 'It is already back.'
          : 'It cannot be put back: something else now has the same details.'
    return new NotesError(words, { code })
  }
  if (code === '23503') return new NotesError('It cannot come back: what it belonged to is gone.', { code })
  if (code === '42501') {
    const own = error?.message && !/row-level security|permission denied|^not allowed$/i.test(error.message) ? error.message : null
    return new NotesError(own || 'You may not change this.', { code })
  }
  return new NotesError(error?.message || String(error), { code })
}

const PAGES = {
  project: { table: 'project_notes', key: 'project_id', columns: 'id, kind, body, revision, updated_at, updated_by' },
  client: { table: 'client_notes', key: 'client_id', columns: 'id, kind, body, revision, updated_at, updated_by' },
  company: { table: 'company_notes', key: 'workspace_id', columns: 'body, revision, updated_at, updated_by' },
}

// A page's lines end in \n: words written elsewhere with \r\n would otherwise
// differ from the text box's on every line, and a merge would double them.
const plainLines = (text) => String(text).replace(/\r\n?/g, '\n')

// A page that does not exist yet is empty text at revision 0 (the contract).
function pageOf(row) {
  return {
    id: row?.id ?? null,
    body: typeof row?.body === 'string' ? plainLines(row.body) : '',
    revision: Number(row?.revision ?? 0),
    updatedAt: row?.updated_at ?? null,
    updatedBy: row?.updated_by ?? null,
    updatedVia: row?.updated_via ?? null,
  }
}

// The door's page (personal_note_read_as_admin) comes as bytes once 0148 is
// in: supabase-js gives "\x" and the page's UTF-8 bytes in hex. Before 0148
// it is text. Either way, the page's words.
const HEX_BYTES = /^\\x(?:[0-9a-fA-F]{2})*$/
function doorText(body) {
  if (typeof body !== 'string' || !HEX_BYTES.test(body)) return body
  const bytes = new Uint8Array((body.length - 2) / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(body.slice(2 + i * 2, 4 + i * 2), 16)
  return new TextDecoder('utf-8').decode(bytes)
}

// A save's answer. Its text only when the database gave one: a save that
// came back without it keeps the words that were sent, never empty ones.
function savedOf(row) {
  if (!row || typeof row !== 'object') throw new NotesError('The save came back with no page.')
  return { saved: row.saved === true, ...pageOf(row), body: typeof row.body === 'string' ? plainLines(row.body) : null }
}

function needUuid(id, what) {
  if (typeof id !== 'string' || !UUID.test(id)) throw new NotesError(`That ${what} has no valid id.`)
  return id
}

// A column's name as history recorded it.
const COLUMN = /^[a-z_][a-z0-9_]*$/

// One value as JSON with its object keys in order: a field read back and the
// value history recorded compare equal when they are the same value.
function canonical(v) {
  if (v === undefined || v === null) return 'null'
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
  return JSON.stringify(v)
}

export function createNotesApi(getClient = () => supabase) {
  const db = () => getClient()

  async function rpcBoolean(fn, args) {
    const { data, error } = await db().rpc(fn, args)
    if (error) throw notesError(error, 'read')
    return data === true
  }

  async function history(build) {
    const { data, error } = await build(db().from('edit_history').select('*'))
      .order('created_at', { ascending: false })
      .limit(HISTORY_LIMIT)
    if (error) throw notesError(error, 'read')
    return data ?? []
  }

  return {
    /** May I read this project's Notes and AI memory? (The money rule.) */
    async canReadProjectNotes(projectId) {
      return rpcBoolean('can_access_project_notes', { p_project: needUuid(projectId, 'project') })
    },

    /** May I read this client's page of this kind? ('shared': admins and its projects' managers; 'memory': admins.) */
    async canReadClientNotes(clientId, kind) {
      return rpcBoolean('can_access_client_notes', { p_client: needUuid(clientId, 'client'), p_kind: kind })
    },

    /** May I change this project's sales record (its deal, payments, links, client and stage)? */
    async canChangeDeal(projectId) {
      return rpcBoolean('can_access_project_deal', { p_project: needUuid(projectId, 'project') })
    },

    /** May I keep the company's notes page? (A live admin or company manager, read now, not from the token.) */
    async canKeepCompanyNotes(workspaceId) {
      return rpcBoolean('is_live_workspace_admin_or_manager', { ws: needUuid(workspaceId, 'company') })
    },

    /** One shared page: { page: 'project'|'client'|'company', id, kind }. */
    async readPage({ page, id, kind }) {
      const p = PAGES[page]
      if (!p) throw new NotesError(`Unknown notes page "${page}".`)
      const key = needUuid(id, page)
      let q = db().from(p.table).select(p.columns).eq(p.key, key)
      if (page !== 'company') q = q.eq('kind', kind)
      const { data, error } = await q.maybeSingle()
      if (error) throw notesError(error, 'read')
      return pageOf(data)
    },

    /** Save a shared page if it is still at baseRevision; else { saved: false } with the newer page. */
    async savePage({ page, id, kind, baseRevision, body }) {
      const { data, error } = await db().rpc('note_save', {
        p_page: page,
        p_id: needUuid(id, page),
        p_kind: page === 'company' ? 'shared' : kind,
        p_base_revision: baseRevision,
        p_body: body,
      }).single()
      if (error) throw notesError(error, 'save')
      return savedOf(data)
    },

    /** My own page on a project (never anyone else's: the table's rule is the owner only). */
    async readMyPage(projectId, userId) {
      const project = needUuid(projectId, 'project')
      let q = db().from('project_personal_notes')
        .select('body, revision, updated_at, updated_via')
        .eq('project_id', project)
      if (userId) q = q.eq('user_id', userId)
      const { data, error } = await q.maybeSingle()
      if (error) throw notesError(error, 'read')
      return pageOf(data)
    },

    /** Save my own page if it is still at baseRevision. There is no "whose": it is always the caller's. */
    async saveMyPage({ projectId, baseRevision, body }) {
      const { data, error } = await db().rpc('personal_note_save', {
        p_project: needUuid(projectId, 'project'),
        p_base_revision: baseRevision,
        p_body: body,
      }).single()
      if (error) throw notesError(error, 'save')
      return savedOf(data)
    },

    /** An admin: who keeps a page on this project. No text, and not logged. */
    async listPagesForAdmin(projectId) {
      const { data, error } = await db().rpc('personal_note_list_for_admin', { p_project: needUuid(projectId, 'project') })
      if (error) throw notesError(error, 'read')
      return (data ?? []).map((r) => ({ userId: r.user_id, revision: Number(r.revision ?? 0), updatedAt: r.updated_at ?? null }))
    },

    /** An admin reads someone else's page: the logged door. Each call writes a line in the company log. */
    async readPageAsAdmin(projectId, userId) {
      const { data, error } = await db().rpc('personal_note_read_as_admin', {
        p_project: needUuid(projectId, 'project'),
        p_user: needUuid(userId, 'person'),
      })
      if (error) throw notesError(error, 'read')
      const row = Array.isArray(data) ? data[0] : data
      return row ? pageOf({ ...row, body: doorText(row.body) }) : null
    },

    /** A project's history: the project row and its commercial side, newest first. */
    async listProjectHistory(projectId) {
      const id = needUuid(projectId, 'project')
      return history((q) => q.eq('project_id', id).in('entity_type', ['projects', ...PROJECT_SIDE_KINDS]))
    },

    /**
     * A client's history: the client row, and its links, notes pages and
     * Slack channel: a row made or removed names its client in its snapshot;
     * a change names only itself, so the live rows' ids are asked for.
     */
    async listClientHistory(clientId, childIds = []) {
      const id = needUuid(clientId, 'client')
      const kinds = CLIENT_SIDE_KINDS.join(',')
      const parts = [
        `and(entity_type.eq.clients,entity_id.eq.${id})`,
        `and(entity_type.in.(${kinds}),diff->new->>client_id.eq.${id})`,
        `and(entity_type.in.(${kinds}),diff->old->>client_id.eq.${id})`,
      ]
      const ids = childIds.filter((c) => typeof c === 'string' && UUID.test(c))
      if (ids.length) parts.push(`and(entity_type.in.(${kinds}),entity_id.in.(${ids.join(',')}))`)
      return history((q) => q.or(parts.join(',')))
    },

    /** The ids of a client's live links (for its History: a link's change names only itself). */
    async listClientLinkIds(clientId) {
      const client = needUuid(clientId, 'client')
      const { data, error } = await db().from('client_links').select('id').eq('client_id', client)
      if (error) {
        if (ABSENT_CODES.has(error.code)) return []
        throw notesError(error, 'read')
      }
      return (data ?? []).map((r) => r.id)
    },

    /** The Pipeline's latest changes to clients and projects, newest first. */
    async listRecentActivity(workspaceId, limit = 6) {
      const ws = needUuid(workspaceId, 'company')
      const { data, error } = await db().from('edit_history').select('*')
        .eq('workspace_id', ws)
        .in('entity_type', RECENT_KINDS)
        .order('created_at', { ascending: false })
        .limit(limit)
      if (error) throw notesError(error, 'read')
      return data ?? []
    },

    /** The kind ('shared' or 'memory') of the notes pages with these ids that I may read (Recent activity's words). */
    async listNoteKinds(ids) {
      const wanted = [...new Set(ids)].filter((x) => typeof x === 'string' && UUID.test(x))
      const out = new Map()
      if (!wanted.length) return out
      for (const table of ['project_notes', 'client_notes']) {
        const { data, error } = await db().from(table).select('id, kind').in('id', wanted)
        if (error) {
          if (ABSENT_CODES.has(error.code)) continue
          throw notesError(error, 'read')
        }
        for (const r of data ?? []) out.set(r.id, r.kind)
      }
      return out
    },

    /** The ids of a project's or client's shared pages and their kind (for History's words). */
    async listPageIds({ page, id }) {
      const p = PAGES[page]
      if (!p || page === 'company') return new Map()
      const key = needUuid(id, page)
      const { data, error } = await db().from(p.table).select('id, kind').eq(p.key, key)
      if (error) {
        if (ABSENT_CODES.has(error.code)) return new Map()
        throw notesError(error, 'read')
      }
      return new Map((data ?? []).map((r) => [r.id, r.kind]))
    },

    /**
     * Before R.A.B.B.I.T.'s revert writes a project's fields back (a plan's
     * `check`): each must still hold what the change wrote, or nothing is
     * written and the answer says so. A newer value is never overwritten by
     * an older change's undo.
     */
    async checkProjectUnchanged({ id, expect } = {}) {
      const cols = Object.keys(expect || {})
      if (!cols.length) return
      const projectId = needUuid(id, 'project')
      if (!cols.every((c) => COLUMN.test(c))) throw new NotesError(CHANGED_SINCE)
      const { data, error } = await db().from('projects').select(cols.join(', ')).eq('id', projectId).maybeSingle()
      if (error) throw notesError(error, 'read')
      if (!data || cols.some((c) => canonical(data[c]) !== canonical(expect[c]))) throw new NotesError(CHANGED_SINCE)
    },

    /**
     * Carry out a revert plan (historyRevert.js) as the person. A write the
     * database refuses, or that finds its row gone or changed since, says so
     * in words. The answer: { changed: boolean }.
     */
    async runRevert(plan) {
      switch (plan?.kind) {
        case 'notes': return revertNotes(plan)
        case 'patch':
        case 'project-sales': {
          // Only while every field still holds what the change wrote: an older
          // change's undo never overwrites a newer value.
          const table = plan.kind === 'patch' ? plan.table : 'projects'
          let q = db().from(table).update(plan.patch).eq('id', plan.id)
          for (const [k, v] of Object.entries(plan.expect || {})) q = v == null ? q.is(k, null) : q.eq(k, v)
          const { data, error } = await q.select('id')
          if (error) throw revertError(error, table, plan.kind)
          if (!data?.length) throw new NotesError(plan.refusal || CHANGED_SINCE)
          return { changed: true }
        }
        case 'remove': {
          const { data, error } = await db().from(plan.table).delete().eq('id', plan.id).select('id')
          if (error) throw revertError(error, plan.table, plan.kind)
          if (!data?.length) throw new NotesError('Nothing to remove: it is already gone, or you may not change it.')
          return { changed: true }
        }
        case 'recreate': {
          const { error } = await db().from(plan.table).insert(plan.row).select('id')
          if (error) throw revertError(error, plan.table, plan.kind)
          return { changed: true }
        }
        case 'client': {
          const { error } = await db().rpc(plan.fn, { p_client: needUuid(plan.id, 'client') })
          if (error) throw revertError(error, 'clients', plan.kind)
          return { changed: true }
        }
        default:
          throw new NotesError('This change cannot be taken back here.')
      }
    },
  }

  // A notes change taken out of the page as it is now: merge3 with the
  // change's after as the base, its before as the version wanted, and the
  // page now as the other writer, strictly: where the change's own lines
  // were written over since, it is refused, never doubled. Saved only on top
  // of the revision read. The AI memory is not changed by a person here.
  async function revertNotes(plan) {
    const parentKey = plan.table === 'project_notes' ? 'project_id' : 'client_id'
    const read = async () => {
      const { data, error } = await db().from(plan.table)
        .select(`${parentKey}, kind, body, revision`).eq('id', plan.id).maybeSingle()
      if (error) throw notesError(error, 'read')
      if (!data) throw new NotesError('That page is gone, or you may not read it.')
      if (data.kind === 'memory') throw new NotesError('The AI memory is read here, not changed.')
      return data
    }
    const row = await read()
    const pageNow = (r) => ({ body: plainLines(r.body ?? ''), revision: Number(r.revision ?? 0) })
    let current = pageNow(row)
    for (let i = 0; i < 4; i++) {
      const target = merge3(plan.after, plan.before, current.body, { strict: true })
      if (target == null) throw new NotesError(WRITTEN_OVER)
      if (target === current.body) return { changed: false }
      const { data, error: saveError } = await db().rpc('note_save', {
        p_page: plan.table === 'project_notes' ? 'project' : 'client',
        p_id: row[parentKey],
        p_kind: row.kind,
        p_base_revision: current.revision,
        p_body: target,
      }).single()
      if (saveError) throw notesError(saveError, 'save')
      const res = savedOf(data)
      if (res.saved) return { changed: true }
      // Refused with no page in the answer: read it again, never merge into nothing.
      current = res.body == null ? pageNow(await read()) : { body: res.body, revision: res.revision }
    }
    throw new NotesError('Someone else keeps saving this page. Try again.')
  }
}

const live = createNotesApi()

// Dev fixtures (dev builds only): the fixtures' in-memory store answers in
// place of the database, so the screens can be seen with no database.
const fixtureNotes = () => (import.meta.env.DEV ? devFixtures()?.notes?.api ?? null : null)

/** The app's notes calls: the database, as the signed-in person. */
export const notesApi = Object.fromEntries(Object.keys(live).map((name) => [
  name,
  (...args) => (fixtureNotes() || live)[name](...args),
]))
