// =============================================================================
// _shared/assistantTick/run.ts: one hourly tick, for every company.
//
// For each company, in this order, each step on its own (one that fails is
// written down and the others still run), each safe to run twice:
//   1. tidy:      turns left "started" over ten minutes are marked as cut off;
//   2. reminders: due ones go to their owner by direct message in Slack;
//   3. brief:     at the company's hour, saved, then delivered to Slack;
//   4. memory and next steps (part B; see later.ts), when wired.
//
// The tick is nobody's person. It reaches the database only through the
// ports below, each one a database function only the server role may run
// (0171), and Slack only through the Slack port (built on build 7's module).
// It never deletes, never calls a model with tools, never retries in a loop,
// and never handles two companies in one statement: every port call names
// one company.
// =============================================================================

import { briefDue, buildBrief, type BriefData, type BriefSettings } from './brief.ts'

export type CompanyRow = { workspace_id: string; settings: BriefSettings & Record<string, unknown> }

export type DueReminder = { id: string; user_id: string; body: string; due_at: string; project_id: string | null; client_id: string | null }

/** The tick's whole reach into the database: one function each, server role only. */
export interface TickDb {
  companies(): Promise<CompanyRow[]>
  tidy(workspaceId: string): Promise<number>
  dueReminders(workspaceId: string): Promise<DueReminder[]>
  claimReminder(workspaceId: string, reminderId: string): Promise<boolean>
  releaseReminder(workspaceId: string, reminderId: string): Promise<boolean>
  reminderSent(workspaceId: string, reminderId: string): Promise<boolean>
  briefData(workspaceId: string): Promise<BriefData>
  /** Saves the brief only when the last one is older than `since`. True when this call saved it. */
  saveBrief(workspaceId: string, brief: Record<string, unknown>, since: string): Promise<boolean>
}

/** A company's way to Slack. Null from `slackFor` = Slack off, not live, or not connected: nothing is sent. */
export interface CompanySlack {
  /** The person's Slack id when they hold a CONFIRMED link in the company's connected Slack workspace, else null. */
  slackUserOf(userId: string): Promise<string | null>
  /** A direct message to one person. Never a channel. */
  directMessage(slackUserId: string, text: string): Promise<void>
  /** The brief's delivery: the leads channel while open, else each linked admin by direct message. */
  deliverBrief(text: string): Promise<'channel' | 'admins' | 'nobody'>
}

export interface TickSlack {
  slackFor(workspaceId: string): Promise<CompanySlack | null>
}

export type StepName = 'tidy' | 'reminders' | 'brief' | 'memory' | 'next_steps'
export type StepOutcome = { workspace: string; step: StepName; ok: boolean; count: number; note?: string }

export type ExtraStep = { name: StepName; run: (company: CompanyRow, now: Date) => Promise<number> }

export type TickDeps = {
  db: TickDb
  slack: TickSlack
  now: () => Date
  /** Part B's steps (memory, next steps), when wired. */
  extra?: ExtraStep[]
  log?: (line: string) => void
}

/** A direct message to its owner: the reminder's own words, bounded. */
export function reminderText(r: DueReminder): string {
  const body = String(r.body ?? '').replace(/\s+/g, ' ').trim().slice(0, 500)
  return `Reminder: ${body || 'you asked me to remind you.'}`
}

export async function sendReminders(db: TickDb, slack: CompanySlack | null, workspaceId: string): Promise<number> {
  // Slack off, not live or not connected: nothing is claimed and nothing is sent.
  if (!slack) return 0
  const due = await db.dueReminders(workspaceId)
  let sent = 0
  for (const r of due) {
    const to = await slack.slackUserOf(r.user_id)
    if (!to) continue // no confirmed link: left for the pet, unclaimed
    if (!(await db.claimReminder(workspaceId, r.id))) continue // another run has it
    try {
      await slack.directMessage(to, reminderText(r))
    } catch {
      await db.releaseReminder(workspaceId, r.id) // Slack refused: free it for the next tick
      continue
    }
    await db.reminderSent(workspaceId, r.id)
    sent += 1
  }
  return sent
}

export async function makeBrief(db: TickDb, slack: CompanySlack | null, company: CompanyRow, now: Date): Promise<number> {
  const due = briefDue(company.settings, now)
  if (!due.due) return 0
  const data = await db.briefData(company.workspace_id)
  const brief = buildBrief(data, due, now, company.settings.quiet_days, company.settings.allow_money === true)
  const saved = await db.saveBrief(company.workspace_id, { text: brief.text, kind: brief.kind, day: brief.day }, due.since)
  if (!saved) return 0 // already made today: neither saved nor sent again
  if (slack) await slack.deliverBrief(brief.text)
  return 1
}

async function step(out: StepOutcome[], workspace: string, name: StepName, work: () => Promise<number>, log?: (l: string) => void) {
  try {
    out.push({ workspace, step: name, ok: true, count: await work() })
  } catch (err) {
    const note = String((err as Error)?.name ?? 'Error').slice(0, 60)
    out.push({ workspace, step: name, ok: false, count: 0, note })
    log?.(`assistant-tick: ${name} failed for one company (${note})`)
  }
}

/** One tick. Never throws: what failed is in the outcomes. */
export async function runTick(deps: TickDeps): Promise<StepOutcome[]> {
  const out: StepOutcome[] = []
  let companies: CompanyRow[]
  try {
    companies = await deps.db.companies()
  } catch {
    deps.log?.('assistant-tick: the companies could not be read')
    return out
  }
  for (const company of companies) {
    const ws = company.workspace_id
    const now = deps.now()
    await step(out, ws, 'tidy', () => deps.db.tidy(ws), deps.log)
    // Everything that sends or writes for the company waits for its assistant to be switched on.
    if (company.settings?.assistant_on !== true) continue
    let slack: CompanySlack | null = null
    try {
      slack = await deps.slack.slackFor(ws)
    } catch {
      slack = null // when Slack cannot be read, nothing is sent
    }
    await step(out, ws, 'reminders', () => sendReminders(deps.db, slack, ws), deps.log)
    await step(out, ws, 'brief', () => makeBrief(deps.db, slack, company, now), deps.log)
    for (const extra of deps.extra ?? []) await step(out, ws, extra.name, () => extra.run(company, now), deps.log)
  }
  return out
}
