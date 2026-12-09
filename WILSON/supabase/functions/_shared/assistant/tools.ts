// =============================================================================
// _shared/assistant/tools.ts: the tools the model sees, made from the field
// description, and the one dispatch that runs them.
//
// The list is fixed in this server code: no tool ever comes from a caller or
// a request, and no provider-side tool (web search, code running) is offered.
// Which tools are offered depends only on the place, the switches and the
// Slack entry's two extra tools.
// =============================================================================

import { GENERIC_KINDS, KINDS, type Field } from './fields.ts'
import { createItem, deleteItem, getItem, listItems, updateItem } from './items.ts'
import { history, undoTool } from './history.ts'
import { myNotes, reminders, sharedNotes } from './notes.ts'
import { getLesson, listCourses, listLessons } from './otter.ts'
import { listPeople, salesOverview, startOutline } from './extras.ts'
import { refuse, type ExecCtx, type ToolResult } from './state.ts'
import { TOOL_REFUSALS, type RefusalCode } from './refusals.ts'
import { dataHere, personalPlace, privateEnough, type Surface, type Who } from './who.ts'
import type { PersonDb, Row } from './door.ts'

export type ToolDef = { name: string; description: string; input_schema: Record<string, unknown> }

/** A Slack-only tool handed in by build 7's entry (contract 5.1). */
export type ExtraTool = ToolDef & {
  surfaces: Surface[]
  run: (who: Who, input: Record<string, unknown>, db: PersonDb) => Promise<{ text: string; refusal?: string }>
}

function fieldWords(fd: Field): string {
  if (fd.type === 'choice') return `${fd.column} (${(fd.options ?? []).join('|')})`
  if (fd.type === 'person') return `${fd.column} (a person's user_id, from list_items people)`
  if (fd.type === 'ref') return `${fd.column} (an id of a ${fd.ref ?? 'thing'})`
  return `${fd.column} (${fd.type})`
}

/** One line per kind: its fields as the model may name them. Generated, never written by hand. */
export function kindsGuide(): string {
  return GENERIC_KINDS.map((name) => {
    const k = KINDS[name]
    const fields = Object.values(k.fields).filter((fd) => fd.set !== 'nobody').map(fieldWords).join(', ')
    const where = k.parent ? `goes on a ${KINDS[k.parent.kind].label} (parent)` : k.projectColumn && k.name !== 'projects' ? 'goes in a project' : 'company-wide'
    const create = k.create === 'later' ? ' Not created through the assistant yet.' : ''
    const remove = k.remove === 'no' ? ' Never deleted (no Trash yet).' : ''
    return `- ${name} (${k.label}; ${where}): ${fields}.${create}${remove}`
  }).join('\n')
}

const KIND_NAMES_READ = [...GENERIC_KINDS, 'people', 'courses', 'lessons']
const uuid = { type: 'string', description: 'an id from a list' }

/** Every tool the assistant has. Which of them a turn offers: `offeredTools`. */
export function allTools(): ToolDef[] {
  const guide = kindsGuide()
  return [
    {
      name: 'list_items',
      description: 'Find things. Returns the short view of each. Use before creating, so nothing is made twice. Kinds people, courses and lessons are read only; lessons with "text" searches the O.T.T.E.R. courses.',
      input_schema: {
        type: 'object', additionalProperties: false, required: ['kind'],
        properties: {
          kind: { type: 'string', enum: KIND_NAMES_READ },
          project: uuid, task: uuid, client: uuid, course: uuid,
          mine: { type: 'boolean', description: 'only things assigned to the asker' },
          where: { type: 'object', description: 'field: value pairs to match exactly (short-view fields only)' },
          text: { type: 'string', description: 'words to find in names (for lessons: in the course text)' },
          limit: { type: 'integer', minimum: 1, maximum: 200 },
        },
      },
    },
    {
      name: 'get_item',
      description: 'Read one thing in full, as far as the asker may see it. A project adds its team and progress counts; a task adds its links and what it is attached to. A lesson id is "<subject id>:<lesson id>".',
      input_schema: { type: 'object', additionalProperties: false, required: ['kind', 'id'], properties: { kind: { type: 'string', enum: KIND_NAMES_READ }, id: { type: 'string' } } },
    },
    {
      name: 'create_item',
      description: `Make one thing. Give its project (or its parent task or client) and its fields. Refuses an exact duplicate unless allow_same_name is true. The kinds and their fields:\n${guide}`,
      input_schema: {
        type: 'object', additionalProperties: false, required: ['kind', 'fields'],
        properties: {
          kind: { type: 'string', enum: [...GENERIC_KINDS] },
          project: uuid, parent: uuid,
          fields: { type: 'object', description: 'field: value, by the field names listed above' },
          allow_same_name: { type: 'boolean' },
        },
      },
    },
    {
      name: 'update_item',
      description: 'Change named fields of one thing. "fields" replaces values; "append" adds text at the end of a long text field (description, notes). Field names are those of create_item.',
      input_schema: {
        type: 'object', additionalProperties: false, required: ['kind', 'id'],
        properties: { kind: { type: 'string', enum: [...GENERIC_KINDS] }, id: uuid, fields: { type: 'object' }, append: { type: 'object' } },
      },
    },
    {
      name: 'delete_item',
      description: 'Move one thing to the Trash (or remove a payment or a link, which Undo can bring back). The first call only asks: tell the person what will be removed and wait for their yes in their next message, then call again.',
      input_schema: { type: 'object', additionalProperties: false, required: ['kind', 'id'], properties: { kind: { type: 'string', enum: [...GENERIC_KINDS] }, id: uuid } },
    },
    {
      name: 'shared_notes',
      description: 'Read, add a line to, or rewrite the shared notes or the AI memory of a project or a client, or the company notes. Read before rewriting. Adding a line is stamped with the date and who asked.',
      input_schema: {
        type: 'object', additionalProperties: false, required: ['action'],
        properties: {
          page: { type: 'string', enum: ['project', 'client', 'company'] }, id: uuid,
          which: { type: 'string', enum: ['shared', 'memory'] },
          action: { type: 'string', enum: ['read', 'append', 'rewrite'] }, text: { type: 'string' },
        },
      },
    },
    {
      name: 'my_notes',
      description: "Read, add a line to, or rewrite the asker's own private notes page of a project. Only ever the asker's own page.",
      input_schema: {
        type: 'object', additionalProperties: false, required: ['project', 'action'],
        properties: { project: uuid, action: { type: 'string', enum: ['read', 'append', 'rewrite'] }, text: { type: 'string' } },
      },
    },
    {
      name: 'history',
      description: 'What changed: of one thing (kind and id), of a project, or with mine: true what the assistant changed for the asker in this conversation.',
      input_schema: { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', enum: [...GENERIC_KINDS] }, id: uuid, project: uuid, mine: { type: 'boolean' } } },
    },
    {
      name: 'undo',
      description: 'Take back everything one earlier reply of the assistant changed. With no turn: the last one in this conversation.',
      input_schema: { type: 'object', additionalProperties: false, properties: { turn: { type: 'string', description: 'the turn id of that reply' } } },
    },
    {
      name: 'reminders',
      description: "List, set, cancel or mark done the asker's own reminders. A reminder arrives by direct message when due.",
      input_schema: {
        type: 'object', additionalProperties: false, required: ['action'],
        properties: { action: { type: 'string', enum: ['list', 'set', 'cancel', 'done'] }, text: { type: 'string' }, when: { type: 'string', description: 'ISO date and time' }, project: uuid, client: uuid, id: uuid },
      },
    },
    {
      name: 'sales_overview',
      description: 'The Pipeline figures (bid pipeline, revenue, active, scheduled, invoiced, paid, outstanding, overdue, quiet), per currency, over the deals the asker may see.',
      input_schema: { type: 'object', additionalProperties: false, properties: {} },
    },
    {
      name: 'start_outline',
      description: 'Start a D.O.G. deck outline from a brief: in the app it offers a button that opens D.O.G. with this context and the attached files; the person presses Generate there.',
      input_schema: {
        type: 'object', additionalProperties: false, required: ['context'],
        properties: { context: { type: 'string' }, files: { type: 'array', items: { type: 'string' }, description: 'refs of files attached to this message' }, project: uuid },
      },
    },
  ]
}

/** The tools this turn offers. A tool every use of which would be refused here is not offered. */
export function offeredTools(who: Who, opts: { allowNotes: boolean; allowMoney: boolean; pipeline: boolean; extra: ExtraTool[] }): ToolDef[] {
  const extra = opts.extra.filter((t) => t.surfaces.includes(who.surface)).map(({ name, description, input_schema }) => ({ name, description, input_schema }))
  if (!dataHere(who.place)) return extra
  return [
    ...allTools().filter((t) => {
      if (t.name === 'my_notes' || t.name === 'reminders') return personalPlace(who.place)
      if (t.name === 'shared_notes') return privateEnough(who.place) && opts.allowNotes
      if (t.name === 'sales_overview') return privateEnough(who.place) && opts.allowMoney && opts.pipeline
      return true
    }),
    ...extra,
  ]
}

/** Run one tool call. Unknown names are refused; extra tools run with the same door. */
export async function runTool(ctx: ExecCtx, name: string, input: unknown, opts: { extra: ExtraTool[]; turnFiles: Row[] }): Promise<ToolResult> {
  const args = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  // The record holds tool NAMES only: a name the model made up is written as 'unknown', never as text.
  const known = allTools().some((t) => t.name === name) || opts.extra.some((t) => t.name === name)
  ctx.state.tools.push(known ? name : 'unknown')
  const extra = opts.extra.find((t) => t.name === name && t.surfaces.includes(ctx.who.surface))
  if (extra) {
    const r = await extra.run(ctx.who, args, ctx.db)
    // A refusal keeps its own code (and the step shows as refused), with the tool's own words.
    if (r.refusal) return refuse(ctx, (r.refusal in TOOL_REFUSALS ? r.refusal : 'not_allowed') as RefusalCode, { detail: r.text })
    return { result: r.text }
  }
  if (!dataHere(ctx.who.place)) return refuse(ctx, 'not_here')
  switch (name) {
    case 'list_items':
      if (args.kind === 'people') return listPeople(ctx, args)
      if (args.kind === 'courses') return listCourses(ctx)
      if (args.kind === 'lessons') return listLessons(ctx, args)
      return listItems(ctx, args)
    case 'get_item':
      if (args.kind === 'lessons') return getLesson(ctx, args)
      if (args.kind === 'people' || args.kind === 'courses') return refuse(ctx, 'bad_value', { detail: 'Use list_items for people and courses.' })
      return getItem(ctx, args)
    case 'create_item': return createItem(ctx, args)
    case 'update_item': return updateItem(ctx, args)
    case 'delete_item': return deleteItem(ctx, args)
    case 'shared_notes': return sharedNotes(ctx, args)
    case 'my_notes': return myNotes(ctx, args)
    case 'history': return history(ctx, args)
    case 'undo': return undoTool(ctx, args)
    case 'reminders': return reminders(ctx, args)
    case 'sales_overview': return salesOverview(ctx)
    case 'start_outline': return startOutline(ctx, args, opts.turnFiles)
    default: return refuse(ctx, 'bad_value', { detail: `There is no tool called ${name}.` })
  }
}
