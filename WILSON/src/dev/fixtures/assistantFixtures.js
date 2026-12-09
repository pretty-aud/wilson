// =============================================================================
// assistantFixtures.js — the pet's chat box on the dev fixtures (the
// assistant's track, build 8): a canned assistant in the place of the server
// (the Edge Function assistant-chat), the private bucket the chat's files go
// into, the day's sweep, and the reminders the pet shows. Nothing here asks a
// model, and nothing leaves the page.
//
// It speaks the server's contract, so the chat box's own code runs over it
// unchanged (src/agent/assistantClient.js, chatFiles.js, useDueReminders.js):
//   * a turn answers one JSON object per line: a ping that names the turn, a
//     step for each tool, then one done line; a refusal before the turn is the
//     server's JSON answer, with its status;
//   * Undo answers { turn, undone, kept, text }, in the server's words;
//   * the bucket keeps 0168's rules: the person's own first folder, the
//     path's shape, the sizes (never empty; a picture at most 7 MB), the
//     day's 50 files, and a file readable for a day;
//   * the company's switches, read at each call from the Admin terminal's
//     Assistant settings (build 7's stand-in), as the server reads them: the
//     assistant off refuses everything, attached files off refuses a message
//     that carries files (the paperclip greys), money off refuses a change.
//
// What the canned assistant says is chosen from the message, by script:
//   * files attached: what it counted in each;
//   * an ask with a verb, never a question, for a stage ("move Salt Hours to
//     Active", "... to the next stage") or an award chance ("set the award
//     chance of Salt Hours to 60%"), for the project the message names or the
//     one open on screen: the change, made through the Pipeline's in-memory
//     data (build 3's stand-in) as the person, whose gate decides. A person
//     outside the project's money audience is refused by role, in the
//     server's sentence. Undo puts each value back where the row still holds
//     what the turn wrote, as the server does;
//   * anything else: a plain answer that says what it can do here.
// =============================================================================

import { CHAT_FILES_BUCKET, CHAT_FILE_LIMITS, parseChatFilePath, chatFileSize } from '../../../supabase/functions/_shared/chatFileLimits.ts'
import { BEFORE_TURN, TOOL_REFUSALS, WHO_CAN } from '../../../supabase/functions/_shared/assistant/refusals.ts'
import { STAGES, STAGE_LABELS } from '../../../supabase/functions/_shared/pipelineCompute.ts'

const ASSISTANT = 'assistant-chat'
const SWEEP = 'assistant-files-sweep'
/** The server's bound on one message (assistant-chat's MESSAGE_MAX). */
const MESSAGE_MAX = 20000
const DAY_MS = CHAT_FILE_LIMITS.keepHours * 60 * 60 * 1000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isUuid = (v) => typeof v === 'string' && UUID.test(v)
const newId = () => globalThis.crypto.randomUUID()
const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`

/** The plain answer's first sentence (a built bundle is checked for it: src/dev/devFixtures.test.js). */
export const CANNED_INTRO = 'On the fixtures a stand-in answers for the assistant, from a script: no model is asked, and nothing leaves this page.'

/** The stage after this one, or null at the end of the road. */
export function nextStage(stage) {
  if (stage == null) return STAGES[0]
  const at = STAGES.indexOf(stage)
  return at >= 0 && at < STAGES.indexOf('delivered') ? STAGES[at + 1] : null
}

const STAGE_ASKED = new RegExp(`\\bto (?:the )?(next stage|${STAGES.join('|')})\\b`)

/**
 * What a message asks to change, by script: a stage (named, or 'next'), an award chance. Null: nothing.
 * Only an ask said as one is acted on: it starts with its verb ("please" or "can you" may come first) and
 * is no question, so "Don't move ...", "Remind me to move ..." and "What stage is ...?" change nothing. The
 * stage is the one right after "to" ("from Bidding to Active" is Active; "before it goes active" names
 * none); the award chance is a whole number with its % right after "to" ("0.6", "62.5%" and "-5" are none).
 */
export function parseAsk(message) {
  const text = String(message || '').toLowerCase().trim()
  if (text.includes('?') || !/^(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:move|set|put|change|make)\b/.test(text)) return null
  const s = text.match(STAGE_ASKED)
  const stage = s ? (s[1] === 'next stage' ? 'next' : s[1]) : null
  const c = text.match(/\bchance\b[^0-9?]{0,60}?\bto\s+(\d{1,4})\s*%/)
  const chance = c ? Number(c[1]) : null
  return stage || chance != null ? { stage, chance } : null
}

/** Where a changed value stands now: still the turn's, back where it was, or changed by someone since. */
const stateOf = (value, turnValue, before) => (value === turnValue ? 'turn' : value === before ? 'before' : 'other')

const ALL_ON = Object.freeze({ assistant_on: true, allow_money: true, allow_files: true })

const jsonAnswer = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** A refusal before the turn, as the server answers it. */
function refusalBody(code) {
  const r = BEFORE_TURN[code] || BEFORE_TURN.server_error
  return { status: r.status, body: { error: code, message: r.sentence } }
}

/** The stream of a turn: each line as the server writes it, `pace` apart, until the reader stops. */
function streamOf(first, rest, pace) {
  const encoder = new TextEncoder()
  let stopped = false
  const put = (controller, e) => { if (!stopped) controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`)) }
  return new ReadableStream({
    async start(controller) {
      put(controller, first)
      const lines = await rest()
      for (const e of lines) {
        if (pace > 0) await new Promise((r) => setTimeout(r, pace))
        put(controller, e)
      }
      if (!stopped) controller.close()
    },
    cancel() { stopped = true },
  })
}

/**
 * @param {object} p
 * @param {string|null} p.userId         the fixture person
 * @param {() => object|null} [p.pipeline] build 3's stand-in for src/pipeline/data (its methods), or null
 * @param {() => {id:string,title:string}[]} [p.projects] the projects a message may name
 * @param {string|null} [p.fixtureProjectId] the project a change goes to when none is named or open
 * @param {() => object[]} [p.reminders]  the person's own reminders ({ id, body, due_at, done_at })
 * @param {(id:string, at:string) => boolean} [p.markReminderDone]
 * @param {() => object|null} [p.settings] the company's assistant settings (build 7's stand-in for
 *                                        src/cloud/assistantSettingsApi.js), or null: every switch on
 * @param {string|null} [p.workspaceId]
 * @param {() => number} [p.clock]
 * @param {number} [p.pace]               milliseconds between a turn's lines, so the wait can be seen
 */
export function createAssistantFixtures({
  userId, pipeline = () => null, projects = () => [], fixtureProjectId = null,
  reminders = () => [], markReminderDone = () => false, settings = () => null, workspaceId = null,
  clock = () => Date.now(), pace = 450,
} = {}) {
  /** The company's switches, read at each call as the server reads them; every one on where there is no stand-in. */
  async function switches() {
    const s = settings()
    if (!s?.loadAssistantSettings) return ALL_ON
    const r = await s.loadAssistantSettings(workspaceId)
    return r?.ok && r.settings ? r.settings : ALL_ON
  }
  /** The bucket: path -> { blob, size, at }. */
  const stored = new Map()
  /** The turns that changed something: turn -> { owner, made: [{ change, check, put }], undone }. */
  const turns = new Map()
  const mine = (path) => !!userId && parseChatFilePath(path)?.userId === userId
  const filesToday = () => [...stored.entries()].filter(([p, f]) => mine(p) && clock() - f.at < DAY_MS).length
  // 0168's read rule: the person's own file, for a day; after that it is not there for them, swept or not.
  const readable = (path) => mine(path) && stored.has(path) && clock() - stored.get(path).at < DAY_MS

  // ── The canned turns ──────────────────────────────────────────────────────

  async function readFiles(refs) {
    const said = []
    for (const f of refs) {
      const kept = stored.get(f.ref)
      const kind = parseChatFilePath(f.ref).kind
      const name = String(f.name || 'The file')
      if (kind.cls === 'text') {
        const text = await kept.blob.text()
        const lines = text.split(/\r\n|\r|\n/).filter((l) => l.trim()).length
        said.push(`${name}: ${plural(lines, 'line')} of text, ${plural(text.length, 'character')}.`)
      } else {
        said.push(`${name}: ${kind.cls === 'pdf' ? 'a PDF' : 'a picture'} of ${chatFileSize(kept.size)}.`)
      }
    }
    const them = refs.length === 1 ? 'it' : 'them'
    return {
      steps: refs.map(() => ({ type: 'step', tool: 'read_file', ok: true })),
      text: `I read ${refs.length === 1 ? 'the file' : `the ${refs.length} files`} you attached. ${said.join(' ')} Here I only count what is in ${them}; the assistant on the server reads ${them} with the model.`,
    }
  }

  /**
   * The project a change is for: one the message names, else the one open on screen when the ask points
   * at it ("it", "its", "this"), else none: it asks which, never guesses.
   */
  function target(message, open) {
    const text = String(message || '').toLowerCase()
    const named = (projects() || [])
      .filter((p) => p?.id && p.title && text.includes(String(p.title).toLowerCase()))
      .sort((a, b) => b.title.length - a.title.length)[0]
    if (named) return named.id
    if (open?.kind === 'projects' && isUuid(open.id) && /\b(?:it|its|this)\b/.test(text)) return open.id
    return null
  }

  async function change(turn, ask, projectId, sw) {
    const pipe = pipeline()
    if (!pipe) return { steps: [{ type: 'step', tool: 'pipeline', ok: false }], text: TOOL_REFUSALS.not_ready, refusals: [{ code: 'not_ready' }] }
    // Money switched off for the company: the server offers no tool for a deal's figures or the Pipeline's stage.
    if (!sw.allow_money) return { steps: [], text: TOOL_REFUSALS.switched_off, refusals: [{ code: 'switched_off', kind: 'projects' }] }
    if (!projectId) {
      const example = (projects() || []).find((p) => p?.id === fixtureProjectId)?.title
      return { steps: [], text: `Which project? Name it as it is written${example ? ` (for example ${example})` : ''}, or open it, and ask again.` }
    }
    const row = await pipe.getProjectSales(projectId)
    if (!row) {
      return { steps: [{ type: 'step', tool: 'get_project', ok: false }], text: TOOL_REFUSALS.not_found, refusals: [{ code: 'not_found', kind: 'projects', id: projectId }] }
    }
    const name = String(row.title || 'The project')
    const link = `[[nav:project:${row.id}|${name}]]`
    const tool = ask.stage ? 'set_project_stage' : 'save_deal'
    // The gate of the project's money and of its stage: an admin, or this project's manager.
    if (!(await pipe.canAccessProjectDeal(row.id))) {
      return {
        steps: [{ type: 'step', tool, ok: false }],
        text: `I could not change ${link}. ${TOOL_REFUSALS.not_allowed} ${WHO_CAN.money}`,
        refusals: [{ code: 'not_allowed', kind: 'projects', id: row.id }],
      }
    }
    const made = []
    const said = []
    const steps = []
    const refusals = []
    const refused = (toolName, kind, id) => {
      steps.push({ type: 'step', tool: toolName, ok: false })
      refusals.push({ code: 'db_refused', kind, id })
      said.push(TOOL_REFUSALS.db_refused)
    }
    if (ask.stage) {
      const from = row.sales_stage ?? null
      const to = ask.stage === 'next' ? nextStage(from) : ask.stage
      if (!to) said.push(`${link} is ${STAGE_LABELS[from]}: there is no stage after it.`)
      else if (to === from) said.push(`${link} is already ${STAGE_LABELS[to]}.`)
      else {
        try {
          await pipe.setProjectStage(row.id, to)
          steps.push({ type: 'step', tool: 'set_project_stage', ok: true })
          made.push({
            change: { kind: 'projects', id: row.id, project: row.id, action: 'updated', fields: ['sales_stage'], label: name },
            now: async () => { const r = await pipe.getProjectSales(row.id); return r ? stateOf(r.sales_stage ?? null, to, from) : 'gone' },
            put: () => pipe.setProjectStage(row.id, from),
          })
          said.push(`Moved ${link} ${from ? `from ${STAGE_LABELS[from]} ` : ''}to ${STAGE_LABELS[to]}.`)
        } catch {
          refused('set_project_stage', 'projects', row.id)
        }
      }
    }
    if (ask.chance != null) {
      if (!Number.isInteger(ask.chance) || ask.chance < 0 || ask.chance > 100) {
        steps.push({ type: 'step', tool: 'save_deal', ok: false })
        refusals.push({ code: 'bad_value', kind: 'projects', id: row.id })
        said.push(`${TOOL_REFUSALS.bad_value} An award chance is from 0 to 100%.`)
      } else {
        const deal = await pipe.getDeal(row.id)
        const before = deal?.award_chance ?? null
        if (before === ask.chance) said.push(`The award chance of ${link} is already ${ask.chance}%.`)
        else {
          try {
            await pipe.saveDeal(row.id, { award_chance: ask.chance })
            steps.push({ type: 'step', tool: 'save_deal', ok: true })
            // As the server records a deal's figures: on the project, as an update.
            made.push({
              change: { kind: 'projects', id: row.id, project: row.id, action: 'updated', fields: ['award_chance'], label: name },
              now: async () => { const d = await pipe.getDeal(row.id); return d ? stateOf(d.award_chance ?? null, ask.chance, before) : 'gone' },
              put: () => pipe.saveDeal(row.id, { award_chance: before }),
            })
            said.push(`Set the award chance of ${link} to ${ask.chance}%${before != null ? ` (it was ${before}%)` : ''}.`)
          } catch {
            refused('save_deal', 'projects', row.id)
          }
        }
      }
    }
    if (made.length) turns.set(turn, { owner: userId, made, undone: false })
    // A project is a live kind: the screens hear of it by themselves, so nothing is reloaded (as the server).
    return { steps, text: said.join(' '), changes: made.map((m) => m.change), refusals, reload: [] }
  }

  async function plain() {
    const pipe = pipeline()
    let tail = 'Attach a file, and I say what I counted in it.'
    const row = pipe && fixtureProjectId ? await pipe.getProjectSales(fixtureProjectId).catch(() => null) : null
    if (row) {
      const to = nextStage(row.sales_stage ?? null) || 'active'
      const link = `[[nav:project:${row.id}|${row.title}]]`
      tail = `Ask me to move ${link} to ${STAGE_LABELS[to]}, or to set the award chance of ${link} to 60%: I make the change if your role allows it, and Undo takes it back. ${tail}`
    }
    return { steps: [], text: `${CANNED_INTRO} ${tail}` }
  }

  async function compose(turn, body, sw) {
    const refs = Array.isArray(body.files) ? body.files : []
    if (refs.length) return readFiles(refs)
    const ask = parseAsk(body.message)
    if (ask) return change(turn, ask, target(body.message, body.open), sw)
    return plain()
  }

  // ── The two calls of the chat box, and the sweep ──────────────────────────

  async function turnCall(body) {
    let refusal = null
    const message = typeof body?.message === 'string' ? body.message : ''
    const files = Array.isArray(body?.files) ? body.files : []
    // In the server's order: signed in, the assistant on, a good message, files allowed, files there.
    const sw = userId ? await switches() : null
    if (!userId) refusal = refusalBody('not_signed_in')
    else if (!sw.assistant_on) refusal = refusalBody('assistant_off')
    else if (!isUuid(body?.conversation) || !message.trim() || message.length > MESSAGE_MAX) refusal = refusalBody('bad_request')
    else if (files.length && !sw.allow_files) refusal = refusalBody('files_off')
    else if (files.some((f) => !readable(f?.ref))) refusal = refusalBody('file_not_found')
    if (refusal) {
      const res = jsonAnswer(refusal.status, refusal.body)
      return { ok: true, status: res.status, res }
    }
    const turn = newId()
    const stream = streamOf({ type: 'ping', turn }, async () => {
      let r
      try {
        r = await compose(turn, body, sw)
      } catch {
        // As the server: part way through, changes may already have been made.
        const stopped = 'Something went wrong on the server. Some changes may have been made: check what changed before asking again.'
        return [{ type: 'done', turn, text: stopped, changes: [], undo: null, refusals: [], warnings: [], actions: [], pending: null, reload: [], more: false, error: { code: 'server_error', message: stopped } }]
      }
      const changes = r.changes || []
      return [...(r.steps || []), {
        type: 'done', turn, text: r.text, changes,
        undo: changes.length ? { turn, count: changes.length } : null,
        refusals: r.refusals || [], warnings: [], actions: [], pending: null, reload: r.reload || [], more: false, error: null,
      }]
    }, pace)
    const res = new Response(stream, { status: 200, headers: { 'content-type': 'application/x-ndjson; charset=utf-8' } })
    return { ok: true, status: 200, res }
  }

  async function undoCall(body) {
    const no = (code) => { const r = refusalBody(code); return { ok: false, status: r.status, code, data: r.body, words: null } }
    if (!userId) return no('not_signed_in')
    if (!(await switches()).assistant_on) return no('assistant_off')
    if (!isUuid(body?.turn)) return no('bad_request')
    const t = turns.get(body.turn)
    if (!t || t.owner !== userId) return no('turn_not_found')
    if (t.undone) return no('already_undone')
    t.undone = true
    const undone = []
    const kept = []
    let already = 0
    for (const m of [...t.made].reverse()) {
      const ref = { kind: m.change.kind, id: m.change.id, project: m.change.project }
      let state = 'other'
      try { state = await m.now() } catch { state = 'other' }
      if (state === 'before') { already += 1; continue }
      // Out of the person's sight now (trashed, made private, the seat gone): kept, as not found.
      if (state === 'gone') { kept.push({ ...ref, reason: 'not_found' }); continue }
      if (state === 'turn') {
        try { await m.put(); undone.push(ref); continue } catch { kept.push({ ...ref, reason: 'db_refused' }); continue }
      }
      kept.push({ ...ref, reason: 'changed_meanwhile' })
    }
    // As the server (history.ts): nothing taken back now, something already back where it was, and the rest
    // gone, is "already undone".
    if (!undone.length && already > 0 && kept.every((k) => k.reason === 'not_found')) return no('already_undone')
    const n = undone.length
    const text = `Took back ${n} change${n === 1 ? '' : 's'}.${kept.length ? ` ${kept.length} could not be taken back: they were changed since, or need someone else.` : ''}`
    return { ok: true, status: 200, data: { turn: newId(), undone, kept, text } }
  }

  /** callEdgeFunction's place: (name, body, opts) answered as it answers. */
  async function call(name, body, opts = {}) {
    if (name === ASSISTANT && body?.action === 'turn' && opts.raw) return turnCall(body)
    if (name === ASSISTANT && body?.action === 'undo') return undoCall(body)
    if (name === SWEEP) {
      let removed = 0
      for (const [p, f] of stored) if (clock() - f.at >= DAY_MS) { stored.delete(p); removed += 1 }
      return { ok: true, status: 200, data: { removed } }
    }
    return { ok: false, status: 404, code: 'http_404', data: null, words: null }
  }

  // ── The client's part: the bucket, two functions, the reminders ───────────

  const bucketError = (status, message) => ({ data: null, error: { statusCode: String(status), status, message } })

  function bucket(name) {
    const wrong = name !== CHAT_FILES_BUCKET
    return {
      async upload(path, body, opts = {}) {
        if (wrong) return bucketError(400, 'Bucket not found')
        const parsed = parseChatFilePath(path)
        if (!parsed || !mine(path)) return bucketError(403, 'new row violates row-level security policy')
        if (opts.contentType && opts.contentType !== parsed.kind.type) return bucketError(415, 'mime type not supported')
        const size = Number(body?.size) || 0
        if (size > CHAT_FILE_LIMITS.fileBytes) return bucketError(413, 'The object exceeded the maximum allowed size')
        // 0168's assistant_file_ok: never empty, and a picture at most 7 MB.
        if (size <= 0 || (parsed.kind.cls === 'image' && size > CHAT_FILE_LIMITS.imageBytes)) return bucketError(403, 'new row violates row-level security policy')
        if (stored.has(path)) return bucketError(409, 'The resource already exists')
        if (filesToday() >= CHAT_FILE_LIMITS.dayFiles) return bucketError(403, 'new row violates row-level security policy')
        stored.set(path, { blob: body, size, at: clock() })
        return { data: { path, id: parsed.fileId, fullPath: `${name}/${path}` }, error: null }
      },
      async remove(paths) {
        if (wrong) return bucketError(400, 'Bucket not found')
        const gone = (paths || []).filter((p) => mine(p) && stored.delete(p))
        return { data: gone.map((p) => ({ name: p })), error: null }
      },
    }
  }

  async function rpc(name) {
    if (name === 'assistant_files_today') return { data: filesToday(), error: null }
    // No Slack is linked on the fixtures: the pet shows the person's due reminders.
    if (name === 'slack_identity_mine') return { data: [], error: null }
    return { data: null, error: { code: 'PGRST202', message: `${name} is not on the fixtures.` } }
  }

  /** The reminders table as useDueReminders asks it: select, is, lte, order, limit; update, eq. */
  function from(table) {
    const tests = []
    let order = null
    let limit = Infinity
    let patch = null
    const run = () => {
      if (table !== 'reminders') return { data: null, error: { code: '42P01', message: `${table} is not on the fixtures.` } }
      const rows = (reminders() || []).filter((r) => r && tests.every((t) => t(r)))
      if (patch) return { data: rows.filter((r) => markReminderDone(r.id, patch.done_at)).map((r) => ({ id: r.id })), error: null }
      if (order) rows.sort((a, b) => (Date.parse(a[order.col]) - Date.parse(b[order.col])) * (order.ascending ? 1 : -1))
      return { data: rows.slice(0, limit).map((r) => ({ id: r.id, body: r.body, due_at: r.due_at })), error: null }
    }
    const q = {
      select() { return q },
      is(col, v) { tests.push((r) => (r[col] ?? null) === v); return q },
      lte(col, v) { tests.push((r) => Date.parse(r[col]) <= Date.parse(v)); return q },
      eq(col, v) { tests.push((r) => r[col] === v); return q },
      order(col, { ascending = true } = {}) { order = { col, ascending }; return q },
      limit(n) { limit = n; return q },
      update(p) { patch = p; return q },
      then(ok, bad) { return Promise.resolve().then(run).then(ok, bad) },
    }
    return q
  }

  return { call, client: { storage: { from: bucket }, rpc, from } }
}
