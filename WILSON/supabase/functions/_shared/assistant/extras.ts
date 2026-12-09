// =============================================================================
// _shared/assistant/extras.ts: people, the D.O.G. hand-off, and the Pipeline
// figures.
// =============================================================================

import type { PersonDb, Row, Where } from './door.ts'
import { inScope, noteRead, refuse, refuseDb, verdictFor, type ExecCtx, type ToolResult } from './state.ts'
import { isUuid, privateEnough, privateProjectsHere } from './who.ts'

/** list_items, kind people: names, titles and seats. Never an email, a phone or a rate. */
export async function listPeople(ctx: ExecCtx, input: Record<string, unknown>): Promise<ToolResult> {
  try {
    if (isUuid(input.project)) {
      const v = await verdictFor(ctx, input.project)
      if (!v) return refuse(ctx, 'not_found', { kind: 'projects', id: input.project })
      if (!(await inScope(ctx, input.project))) return refuse(ctx, 'out_of_scope', { kind: 'projects', id: input.project })
      const seats = await ctx.db.select('project_members', { columns: ['user_id', 'project_role'], where: [['project_id', 'eq', input.project]], limit: 200 })
      const names = seats.length ? await names_(ctx, seats.map((s) => s.user_id)) : new Map()
      return { kind: 'people', project: input.project, items: seats.map((s) => ({ user_id: s.user_id, name: names.get(String(s.user_id))?.name ?? 'someone', title: names.get(String(s.user_id))?.title ?? null, seat: s.project_role })) }
    }
    const rows = await ctx.db.select('workspace_members', {
      columns: ['user_id', 'display_name', 'username', 'title'],
      where: [['workspace_id', 'eq', ctx.who.workspaceId], ['is_active', 'eq', true]], order: [['display_name', 'asc']], limit: 500,
    })
    return { kind: 'people', items: rows.map((r) => ({ user_id: r.user_id, name: r.display_name || r.username, title: r.title ?? null })) }
  } catch (err) {
    return refuseDb(ctx, err, { kind: 'people' })
  }
}

async function names_(ctx: ExecCtx, ids: unknown[]): Promise<Map<string, { name: string; title: string | null }>> {
  const rows = await ctx.db.select('workspace_members', {
    columns: ['user_id', 'display_name', 'username', 'title'],
    where: [['workspace_id', 'eq', ctx.who.workspaceId], ['user_id', 'in', ids]], limit: ids.length,
  })
  return new Map(rows.map((r) => [String(r.user_id), { name: String(r.display_name || r.username), title: (r.title as string) ?? null }]))
}

/**
 * start_outline, step 1: a hand-off. Nothing is generated or saved here. In
 * the app the reply offers a button that opens D.O.G. with the context and
 * the files filled in; the person presses Generate with their own prompt
 * boxes. In Slack: outlines are started in the app.
 */
export async function startOutline(ctx: ExecCtx, input: Record<string, unknown>, turnFiles: Row[]): Promise<ToolResult> {
  const context = typeof input.context === 'string' ? input.context.trim().slice(0, 20000) : ''
  if (!context) return refuse(ctx, 'bad_value', { detail: 'Give the context for the outline: what the deck is for.' })
  if (ctx.who.surface !== 'app') {
    return { note: 'Deck outlines are started in the WILSON app, in D.O.G. Offer to write the context text here so the person can paste it there.' }
  }
  let project: string | null = null
  if (isUuid(input.project)) {
    if (!(await verdictFor(ctx, input.project))) return refuse(ctx, 'not_found', { kind: 'projects', id: input.project })
    project = input.project
  }
  const wanted = Array.isArray(input.files) ? input.files.map(String) : []
  const files = turnFiles.filter((f) => wanted.includes(String(f.ref)))
  ctx.state.actions.push({ type: 'open_dog', context, files, project })
  return { offered: 'open_dog', note: 'The reply shows a button that opens D.O.G. with this context and these files. The person presses Generate there.' }
}

/**
 * sales_overview: the Pipeline figures, from rows read as the asker. The
 * arithmetic is build 4's `pipelineCompute.ts`, handed in by the entry. "Quiet"
 * takes its time from build 1's `project_last_activity`, never from history.
 */
/** The server returns at most this many rows a read (PostgREST's max_rows). */
const SERVER_PAGE = 1000
/** No overview reads more rows than this of one kind. */
const READ_CEILING = 20_000

/**
 * Every row of a read, past the server's 1,000-row cap: pages of 1,000 in a stable order (by id),
 * each after the last id of the one before. `capped`: the ceiling was reached and rows may be left.
 */
async function readAll(db: PersonDb, table: string, columns: string[], where: Where[] = []): Promise<{ rows: Row[]; capped: boolean }> {
  const rows: Row[] = []
  let after: string | null = null
  for (;;) {
    const page = await db.select(table, {
      columns: columns.includes('id') ? columns : ['id', ...columns],
      where: after ? [...where, ['id', 'gt', after]] : where,
      order: [['id', 'asc']], limit: SERVER_PAGE,
    })
    rows.push(...page)
    if (page.length < SERVER_PAGE) return { rows, capped: false }
    if (rows.length >= READ_CEILING) return { rows, capped: true }
    after = String(page[page.length - 1].id)
  }
}

/** A read over many ids, in parts: a long `in` list breaks the address, and the activity function takes 500 at most. */
async function inParts<T>(ids: unknown[], read: (part: unknown[]) => Promise<T[]>, size = 200): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < ids.length; i += size) out.push(...await read(ids.slice(i, i + size)))
  return out
}

export async function salesOverview(ctx: ExecCtx): Promise<ToolResult> {
  if (!privateEnough(ctx.who.place)) return refuse(ctx, 'not_here')
  if (!ctx.switches.allow_money) return refuse(ctx, 'switched_off')
  if (!ctx.pipeline) return refuse(ctx, 'not_ready')
  try {
    const dealRead = await readAll(ctx.db, 'project_deals', ['id', 'project_id', 'bid_budget', 'actual_budget', 'award_chance'])
    const deals = dealRead.rows
    if (!deals.length) return { figures: null, note: 'You see the deals of the projects you manage, and there are none yet.' }
    // Ids go in parts of 200 (a request's address stays short); each part is read whole.
    const read = await inParts(deals.map((d) => d.project_id), async (part) => (await readAll(ctx.db, 'projects', ['id', 'title', 'sales_stage', 'client_id', 'client_name', 'budget_currency', 'start_date', 'end_date', 'status', 'project_type', 'created_at', 'is_private', 'personal_owner_id'], [['id', 'in', part]])).rows)
    // Private projects and personal spaces exist only in the app and a direct message.
    const projects = privateProjectsHere(ctx.who.place) ? read : read.filter((p) => p.is_private !== true && !p.personal_owner_id)
    const byId = new Map(projects.map((p) => [String(p.id), p]))
    const ids = [...byId.keys()]
    const joined: Row[] = deals.filter((d) => byId.has(String(d.project_id))).map((d): Row => ({ ...d, projects: byId.get(String(d.project_id)) }))
    let capped = dealRead.capped
    const payments = await inParts(ids, async (part) => {
      const got = await readAll(ctx.db, 'project_payments', ['id', 'project_id', 'label', 'amount', 'due', 'invoiced_on', 'paid_on'], [['project_id', 'in', part]])
      if (got.capped) capped = true
      return got.rows
    })
    // "Quiet" from build 1's gated time, never from history rows the asker may not read.
    const lastChanges = await inParts(ids, async (part) => (await ctx.db.rpc('project_last_activity', { p_projects: part }) as Row[]) ?? [])
    const settings = await ctx.db.select('workspace_assistant_settings', { columns: ['quiet_days', 'brief_timezone'], where: [['workspace_id', 'eq', ctx.who.workspaceId]], limit: 1 })
    // The person's zone, else the company's; with neither, UTC, said out loud (never the server's own zone).
    const zone = ctx.who.timeZone || (typeof settings[0]?.brief_timezone === 'string' ? String(settings[0].brief_timezone) : '') || 'UTC'
    const overview = ctx.pipeline(
      { deals: joined, payments, lastChanges, quietDays: Number(settings[0]?.quiet_days) || 14 },
      { now: ctx.now(), timeZone: zone },
    ) as Row
    noteRead(ctx, ['money_sales'], joined.map((j) => String(j.project_id)))
    const steps = Array.isArray(overview?.nextSteps) ? (overview.nextSteps as unknown[]).slice(0, 20) : []
    return {
      today: overview?.today ?? null, currencies: overview?.currencies ?? [], headline: overview?.headline ?? null,
      quiet: overview?.quiet ?? null, next_steps: steps,
      note: `Per currency; nothing is converted; award chance never changes a figure.${zone === 'UTC' && !ctx.who.timeZone ? ' Dates are in UTC: no time zone is set.' : ''}${capped ? ' Some deals or payments may be missing: too many to read at once.' : ''}`,
    }
  } catch (err) {
    return refuseDb(ctx, err, { kind: 'payments' })
  }
}
