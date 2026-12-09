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
import { PROJECT_SIDE_KINDS, CLIENT_SIDE_KINDS, RECENT_KINDS } from './historyKinds'
import { merge3 } from './notesMerge'

export const NOTES_ABSENT = 'Notes are not on this server yet.'
const ABSENT_CODES = new Set(['42P01', 'PGRST205', 'PGRST202', '42883'])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HISTORY_LIMIT = 100

export class NotesError extends Error {
  constructor(message, { code = null, absent = false } = {}) {
    super(message)
    this.name = 'NotesError'
    this.code = code
    this.absent = absent
  }
}

/** A database answer in words (the contract's table of refusals). */
export function notesError(error, doing = 'save') {
  if (error instanceof NotesError) return error
  const code = error?.code ?? null
  if (ABSENT_CODES.has(code)) return new NotesError(NOTES_ABSENT, { code, absent: true })
  if (code === '42501') {
    return new NotesError(doing === 'read' ? 'You may not read this page.' : 'You may not change this page.', { code })
  }
  if (code === '22001') return new NotesError('This page is full: a page holds up to 100,000 characters.', { code })
  return new NotesError(error?.message || String(error), { code })
}

const PAGES = {
  project: { table: 'project_notes', key: 'project_id', columns: 'id, kind, body, revision, updated_at, updated_by' },
  client: { table: 'client_notes', key: 'client_id', columns: 'id, kind, body, revision, updated_at, updated_by' },
  company: { table: 'company_notes', key: 'workspace_id', columns: 'body, revision, updated_at, updated_by' },
}

// A page that does not exist yet is empty text at revision 0 (the contract).
function pageOf(row) {
  return {
    id: row?.id ?? null,
    body: row?.body ?? '',
    revision: Number(row?.revision ?? 0),
    updatedAt: row?.updated_at ?? null,
    updatedBy: row?.updated_by ?? null,
    updatedVia: row?.updated_via ?? null,
  }
}

function savedOf(row) {
  if (!row || typeof row !== 'object') throw new NotesError('The save came back with no page.')
  return { saved: row.saved === true, ...pageOf(row) }
}

function needUuid(id, what) {
  if (typeof id !== 'string' || !UUID.test(id)) throw new NotesError(`That ${what} has no valid id.`)
  return id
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
    canReadProjectNotes(projectId) {
      return rpcBoolean('can_access_project_notes', { p_project: needUuid(projectId, 'project') })
    },

    /** May I read this client's page of this kind? ('shared': admins and its projects' managers; 'memory': admins.) */
    canReadClientNotes(clientId, kind) {
      return rpcBoolean('can_access_client_notes', { p_client: needUuid(clientId, 'client'), p_kind: kind })
    },

    /** One shared page: { page: 'project'|'client'|'company', id, kind }. */
    async readPage({ page, id, kind }) {
      const p = PAGES[page]
      if (!p) throw new NotesError(`Unknown notes page "${page}".`)
      let q = db().from(p.table).select(p.columns).eq(p.key, needUuid(id, page))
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
      let q = db().from('project_personal_notes')
        .select('body, revision, updated_at, updated_via')
        .eq('project_id', needUuid(projectId, 'project'))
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
      return row ? pageOf(row) : null
    },

    /** A project's history: the project row and its commercial side, newest first. */
    listProjectHistory(projectId) {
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
      const { data, error } = await db().from('client_links').select('id').eq('client_id', needUuid(clientId, 'client'))
      if (error) {
        if (ABSENT_CODES.has(error.code)) return []
        throw notesError(error, 'read')
      }
      return (data ?? []).map((r) => r.id)
    },

    /** The Pipeline's latest changes to clients and projects, newest first. */
    async listRecentActivity(workspaceId, limit = 6) {
      const { data, error } = await db().from('edit_history').select('*')
        .eq('workspace_id', needUuid(workspaceId, 'company'))
        .in('entity_type', RECENT_KINDS)
        .order('created_at', { ascending: false })
        .limit(limit)
      if (error) throw notesError(error, 'read')
      return data ?? []
    },

    /** The ids of a project's or client's shared pages and their kind (for History's words). */
    async listPageIds({ page, id }) {
      const p = PAGES[page]
      if (!p || page === 'company') return new Map()
      const { data, error } = await db().from(p.table).select('id, kind').eq(p.key, needUuid(id, page))
      if (error) {
        if (ABSENT_CODES.has(error.code)) return new Map()
        throw notesError(error, 'read')
      }
      return new Map((data ?? []).map((r) => [r.id, r.kind]))
    },

    /**
     * Carry out a revert plan (historyRevert.js) as the person. A write the
     * database refuses, or that finds its row gone, says so in words. The
     * answer: { changed: boolean }.
     */
    async runRevert(plan) {
      switch (plan?.kind) {
        case 'notes': return revertNotes(plan)
        case 'patch': {
          const { data, error } = await db().from(plan.table).update(plan.patch).eq('id', plan.id).select('id')
          if (error) throw notesError(error, 'save')
          if (!data?.length) throw new NotesError('That change could not be taken back: the row is gone, or you may not change it.')
          return { changed: true }
        }
        case 'project-sales': {
          const { data, error } = await db().from('projects').update(plan.patch).eq('id', plan.id).select('id')
          if (error) throw notesError(error, 'save')
          if (!data?.length) throw new NotesError('That change could not be taken back: the project is gone, or you may not change it.')
          return { changed: true }
        }
        case 'remove': {
          const { data, error } = await db().from(plan.table).delete().eq('id', plan.id).select('id')
          if (error) throw notesError(error, 'save')
          if (!data?.length) throw new NotesError('Nothing to remove: it is already gone, or you may not change it.')
          return { changed: true }
        }
        case 'recreate': {
          const { error } = await db().from(plan.table).insert(plan.row).select('id')
          if (error?.code === '23505') throw new NotesError('It is already back.', { code: error.code })
          if (error?.code === '23503') throw new NotesError('It cannot come back: what it belonged to is gone.', { code: error.code })
          if (error) throw notesError(error, 'save')
          return { changed: true }
        }
        case 'client': {
          const { error } = await db().rpc(plan.fn, { p_client: needUuid(plan.id, 'client') })
          if (error) throw notesError(error, 'save')
          return { changed: true }
        }
        default:
          throw new NotesError('This change cannot be taken back here.')
      }
    },
  }

  // A notes change taken out of the page as it is now: merge3 with the
  // change's after as the base, its before as the version wanted, and the
  // page now as the other writer. Saved only on top of the revision read.
  async function revertNotes(plan) {
    const parentKey = plan.table === 'project_notes' ? 'project_id' : 'client_id'
    const { data: row, error } = await db().from(plan.table)
      .select(`${parentKey}, kind, body, revision`).eq('id', plan.id).maybeSingle()
    if (error) throw notesError(error, 'read')
    if (!row) throw new NotesError('That page is gone, or you may not read it.')
    let current = { body: row.body ?? '', revision: Number(row.revision ?? 0) }
    for (let i = 0; i < 4; i++) {
      const target = merge3(plan.after, plan.before, current.body)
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
      current = { body: res.body, revision: res.revision }
    }
    throw new NotesError('Someone else keeps saving this page. Try again.')
  }
}

export const notesApi = createNotesApi()
