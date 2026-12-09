// =============================================================================
// AssistantSection — the Admin terminal's "Assistant" section: the
// assistant's switches, Slack, the leads channel, briefs, memory, quiet days,
// the company notes, usage and a pointer to Models.
//
// The page is for workspace admins only (AdminTerminalPage's gate), and the
// database decides every change: one row of workspace_assistant_settings per
// company, changed only by a live admin, who may be asked for a fresh
// two-factor sign-in. A change shows at once; if the database refuses it, the
// old value goes back and the card says why, in words.
//
// Every card loads on the section's first activation (every section stays
// mounted), shows grey rows while it loads, says in words when there is
// nothing, and offers Try again when a read fails.
// =============================================================================

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import {
  loadAssistantSettings, saveAssistantSettings, loadAssistantUsage, summarizeUsage, usageWindows,
  USAGE_SURFACES,
} from '../../cloud/assistantSettingsApi'
import AssistantSlackCards from './AssistantSlackCards'
import QuietDaysControl from './QuietDaysControl'
import { LazyPart } from '../LazyPageBoundary'

// The company notes page (build 5), loaded when the section is first drawn.
const loadCompanyNotes = () => import('../../pipeline/notes/CompanyNotes')
import Card from '../../ui/Card'
import Button from '../../ui/Button'
import Banner from '../../ui/Banner'
import Field from '../../ui/Field'
import Select from '../../ui/Select'
import Switch from '../../ui/Switch'
import Stat from '../../ui/Stat'
import Loading from '../../ui/Loading'
import SectionTitle from '../../ui/SectionTitle'
import Table, { Th, Td, Row } from '../../ui/Table'

/** The switches, in order, with what turning each on means (content-security plan, 3.1). */
export const ASSISTANT_SWITCHES = [
  {
    key: 'assistant_on',
    label: 'The assistant',
    means: 'People in this company can use WILSON’s assistant: what they ask, and the project facts and progress it reads for them, are sent to the AI provider.',
  },
  {
    key: 'allow_money',
    label: 'Money',
    means: 'Bid and actual budgets, payments and R.A.B.B.I.T. figures are sent to the AI provider, only when an admin or the project’s own manager asks.',
  },
  {
    key: 'allow_notes',
    label: 'Shared notes and AI memory',
    means: 'The text of shared notes pages and of the AI memory is sent to the AI provider, and the assistant may add to them.',
  },
  {
    key: 'allow_client_records',
    label: 'Client records',
    means: 'Client names, contacts and links are sent to the AI provider.',
  },
  {
    key: 'allow_files',
    label: 'Files attached in chat',
    means: 'The contents of files people attach in the chat are sent to the AI provider to read for one reply, then deleted there.',
  },
  {
    key: 'allow_slack_text',
    label: 'Text from Slack',
    means: 'Messages people send to WILSON in Slack are sent to the AI provider.',
  },
]

const MEMORY_OPTIONS = [
  { value: 'off', label: 'Off' },
  { value: 'hourly', label: 'Hourly' },
  { value: 'daily', label: 'Daily' },
  { value: 'every_other_day', label: 'Every other day' },
  { value: 'weekly', label: 'Weekly' },
]
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  .map((label, i) => ({ value: String(i), label }))
const HOURS = Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: `${String(h).padStart(2, '0')}:00` }))
const TIMEZONES = (() => {
  try {
    const all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
    return all.length ? all : [Intl.DateTimeFormat().resolvedOptions().timeZone].filter(Boolean)
  } catch { return [] }
})()
const CHOOSE_TIME_ZONE = 'Choose a time zone: no brief is made without one.'
const NOT_TIMED_YET = 'These settings are kept for now: nothing is sent on them until the timer that acts on them arrives in a later update.'

const fmtNum = (n) => Number(n || 0).toLocaleString()
const fmtDay = (iso) => {
  const t = Date.parse(iso || '')
  return Number.isFinite(t) ? new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : null
}
const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj?.[k]]))

function nameOf(members, userId) {
  const m = (members || []).find((x) => x.user_id === userId)
  return m ? (m.display_name || m.username || 'A member') : 'Someone no longer in this company'
}

/** The grey rows, the read's failure with Try again, or the card's own content. */
function CardState({ state, words, onRetry, rows = 2, quiet = false, children }) {
  if (state === 'error') {
    return (
      <Banner tone="danger" live={!quiet} Icon={AlertTriangle} action={<Button Icon={RefreshCw} onClick={onRetry}>Try again</Button>}>
        {words}
      </Banner>
    )
  }
  if (state !== 'ready') return <Loading rows={rows} columns={2} label="Loading" />
  return children
}

export default function AssistantSection({ isActive, workspaceId, wm }) {
  // The company notes load on the section's first opening, as every card here.
  const [opened, setOpened] = useState(!!isActive)
  if (isActive && !opened) setOpened(true)
  const [settings, setSettings] = useState(null)
  const [state, setState] = useState('idle') // idle | loading | ready | error
  const [loadWords, setLoadWords] = useState(null)
  const [refusals, setRefusals] = useState({}) // card -> words
  const [busy, setBusy] = useState({}) // card -> true
  const settingsRef = useRef(null)
  settingsRef.current = settings
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  // What the server last answered (a read, or a save's answer): the quiet days control compares with it.
  const [server, setServer] = useState(null)
  // Only the newest read may write, and a change in flight drops a read that started before it.
  const readSeq = useRef(0)
  const changing = useRef(0)

  const load = useCallback(async () => {
    if (!workspaceId) return
    const seq = ++readSeq.current
    setState('loading')
    const r = await loadAssistantSettings(workspaceId)
    if (!mounted.current || seq !== readSeq.current) return
    if (r.ok) { setSettings(r.settings); setServer(r.settings); setState('ready') } else { setLoadWords(r.words); setState('error') }
  }, [workspaceId])

  // Read again without the grey rows: a change made elsewhere (the Pipeline's quiet days) shows here.
  // A failed read again keeps what is on screen; nothing is read while a change is in flight.
  const reread = useCallback(async () => {
    if (!workspaceId || changing.current > 0) return
    const seq = ++readSeq.current
    const r = await loadAssistantSettings(workspaceId)
    if (!mounted.current || seq !== readSeq.current || changing.current > 0 || !r.ok) return
    setSettings(r.settings)
    setServer(r.settings)
    setState('ready')
  }, [workspaceId])

  // The first activation reads; coming back into view reads again (every section stays mounted).
  const loadedRef = useRef(false)
  useEffect(() => {
    if (!isActive || !workspaceId) return
    if (!loadedRef.current) { loadedRef.current = true; load(); return }
    reread()
  }, [isActive, workspaceId, load, reread])
  // …and so does the window coming back into focus while the section is open.
  useEffect(() => {
    if (!isActive) return
    const onFocus = () => { if (loadedRef.current) reread() }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [isActive, reread])

  /** Show the change at once; on a refusal put the old values back and say why on that card. */
  const change = useCallback(async (card, patch) => {
    const keys = Object.keys(patch)
    const before = pick(settingsRef.current, keys)
    changing.current += 1
    readSeq.current += 1
    setSettings((s) => ({ ...s, ...patch }))
    setRefusals((r) => ({ ...r, [card]: null }))
    setBusy((b) => ({ ...b, [card]: true }))
    const r = await saveAssistantSettings(workspaceId, patch)
    changing.current -= 1
    if (!mounted.current) return
    setBusy((b) => ({ ...b, [card]: false }))
    if (r.ok) {
      const answered = pick(r.settings, [...keys, 'assistant_on_by', 'assistant_on_at'])
      setSettings((s) => ({ ...s, ...answered }))
      setServer((s) => ({ ...(s || {}), ...answered }))
    } else {
      setSettings((s) => ({ ...s, ...before }))
      setRefusals((x) => ({ ...x, [card]: r.words }))
    }
  }, [workspaceId])

  const refusal = (card) => refusals[card]
    ? <Banner tone="danger" Icon={AlertTriangle}>{refusals[card]}</Banner>
    : null

  const s = settings
  const on = !!s?.assistant_on

  return (
    <div className="at-section at-section-narrow">
      <SectionTitle description="WILSON’s assistant for this company: what it may read, Slack, briefs, memory and how much it is used.">
        Assistant
      </SectionTitle>

      <Card title="Switches">
        <p className="at-card-desc">
          Every switch starts off. Each one says what turning it on sends to the AI provider.
        </p>
        <CardState state={state} words={loadWords} onRetry={load} rows={4}>
          {ASSISTANT_SWITCHES.map((sw) => (
            <div key={sw.key}>
              <Switch
                checked={!!s?.[sw.key]}
                onChange={(v) => change('switches', { [sw.key]: v })}
                disabled={!!busy.switches}
                label={sw.label}
              />
              <p className="at-note">{sw.means}</p>
              {sw.key === 'assistant_on' && s?.assistant_on_at && (
                <p className="at-note">
                  Last switched {on ? 'on' : 'off'} by {nameOf(wm?.members, s.assistant_on_by)} on {fmtDay(s.assistant_on_at)}.
                </p>
              )}
            </div>
          ))}
          {refusal('switches')}
        </CardState>
      </Card>

      <AssistantSlackCards isActive={isActive} members={wm?.members} />

      <Card title="Briefs">
        <p className="at-card-desc">A daily or weekly summary of every deal, for admins only.</p>
        <CardState state={state} words={loadWords} onRetry={load} rows={3} quiet>
          <Switch checked={!!s?.brief_daily} onChange={(v) => change('briefs', { brief_daily: v })} disabled={!!busy.briefs} label="Daily brief" />
          <Switch checked={!!s?.brief_weekly} onChange={(v) => change('briefs', { brief_weekly: v })} disabled={!!busy.briefs} label="Weekly brief" />
          <Field label="Hour">
            <Select value={String(s?.brief_hour ?? 8)} options={HOURS} onChange={(v) => change('briefs', { brief_hour: Number(v) })} disabled={!!busy.briefs} aria-label="Hour" />
          </Field>
          <Field label="Day of the weekly brief">
            <Select value={String(s?.brief_weekday ?? 1)} options={WEEKDAYS} onChange={(v) => change('briefs', { brief_weekday: Number(v) })} disabled={!!busy.briefs} aria-label="Day of the weekly brief" />
          </Field>
          <Field label="Time zone">
            <Select value={s?.brief_timezone ?? null} options={s?.brief_timezone && !TIMEZONES.includes(s.brief_timezone) ? [s.brief_timezone, ...TIMEZONES] : TIMEZONES} placeholder="Not set" onChange={(v) => change('briefs', { brief_timezone: v })} disabled={!!busy.briefs} aria-label="Time zone" />
          </Field>
          {(s?.brief_daily || s?.brief_weekly) && !s?.brief_timezone && (
            <p className="at-note" role="status">{CHOOSE_TIME_ZONE}</p>
          )}
          <p className="at-note">{NOT_TIMED_YET}</p>
          {refusal('briefs')}
        </CardState>
      </Card>

      <Card title="Memory">
        <p className="at-card-desc">How often the assistant refreshes the AI memory of each project and each client.</p>
        <CardState state={state} words={loadWords} onRetry={load} rows={3} quiet>
          <Field label="Projects">
            <Select value={s?.memory_projects ?? 'off'} options={MEMORY_OPTIONS} onChange={(v) => change('memory', { memory_projects: v })} disabled={!!busy.memory} aria-label="Projects" />
          </Field>
          <Field label="Clients">
            <Select value={s?.memory_clients ?? 'off'} options={MEMORY_OPTIONS} onChange={(v) => change('memory', { memory_clients: v })} disabled={!!busy.memory} aria-label="Clients" />
          </Field>
          <Switch
            checked={!!s?.memory_read_channels}
            onChange={(v) => change('memory', { memory_read_channels: v })}
            disabled={!!busy.memory}
            label="Also read new messages in linked Slack channels"
          />
          <p className="at-note">{NOT_TIMED_YET}</p>
          {refusal('memory')}
        </CardState>
      </Card>

      <Card title="Quiet days">
        <p className="at-card-desc">A current project with no change for this long is listed as quiet in the Pipeline.</p>
        <CardState state={state} words={loadWords} onRetry={load} rows={1} quiet>
          <Field label="Quiet after">
            <QuietDaysControl value={s?.quiet_days ?? 14} saved={server?.quiet_days} onChange={(n) => change('quiet', { quiet_days: n })} disabled={!!busy.quiet} />
          </Field>
          {refusal('quiet')}
        </CardState>
      </Card>

      {/* The company notes page: the Notes update's component (src/pipeline/notes/CompanyNotes.jsx). */}
      <Card title="Company notes">
        <p className="at-card-desc">The assistant reads this in every conversation and keeps it current.</p>
        {opened && (
          <LazyPart load={loadCompanyNotes} title="Company notes" waiting="Opening notes…">
            {({ CompanyNotes }) => (
              <CompanyNotes describe={false} nameOf={(id) => wm?.members?.find((m) => m.user_id === id)?.display_name || null} />
            )}
          </LazyPart>
        )}
      </Card>

      <UsageCard isActive={isActive} workspaceId={workspaceId} members={wm?.members} />

      <Card title="Models">
        <p className="at-card-desc">The assistant’s models are set in Models.</p>
      </Card>
    </div>
  )
}

function UsageCard({ isActive, workspaceId, members }) {
  const [state, setState] = useState('idle')
  const [words, setWords] = useState(null)
  const [rows, setRows] = useState([])
  const [capped, setCapped] = useState(false)
  const [windowKey, setWindowKey] = useState('month')
  const [windows, setWindows] = useState(() => usageWindows())
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const load = useCallback(async () => {
    if (!workspaceId) return
    const w = usageWindows()
    setWindows(w)
    setState('loading')
    const r = await loadAssistantUsage(workspaceId, w.since)
    if (!mounted.current) return
    if (r.ok) { setRows(r.rows); setCapped(r.capped); setState('ready') } else { setWords(r.words); setState('error') }
  }, [workspaceId])

  const loadedRef = useRef(false)
  useEffect(() => {
    if (!isActive || loadedRef.current || !workspaceId) return
    loadedRef.current = true
    load()
  }, [isActive, workspaceId, load])

  const sum = useMemo(
    () => summarizeUsage(rows, windowKey === 'month' ? windows.month : windows.last30),
    [rows, windowKey, windows],
  )

  return (
    <Card title="Usage">
      <p className="at-card-desc">Requests the assistant made to the AI provider, and the tokens they used. No limit is set.</p>
      <CardState state={state} words={words} onRetry={load} rows={3}>
        <Field label="Period">
          <Select
            value={windowKey}
            options={[{ value: 'month', label: 'This month' }, { value: 'last30', label: 'The last 30 days' }]}
            onChange={(v) => setWindowKey(v || 'month')}
            aria-label="Period"
          />
        </Field>
        {sum.total.requests === 0 ? (
          <p className="at-none">No requests yet.</p>
        ) : (
          <>
            <div className="at-stat-row at-stat-row-spaced">
              <Stat label="Requests" value={fmtNum(sum.total.requests)} />
              <Stat label="Tokens in" value={fmtNum(sum.total.tokensIn)} />
              <Stat label="Tokens out" value={fmtNum(sum.total.tokensOut)} />
            </div>
            <Table
              head={(
                <Row>
                  <Th>Where</Th>
                  <Th numeric>Requests</Th>
                  <Th numeric>Tokens in</Th>
                  <Th numeric>Tokens out</Th>
                </Row>
              )}
            >
              {USAGE_SURFACES.map((x) => (
                <Row key={x.key}>
                  <Td>{x.label}</Td>
                  <Td numeric>{fmtNum(sum.bySurface[x.key].requests)}</Td>
                  <Td numeric>{fmtNum(sum.bySurface[x.key].tokensIn)}</Td>
                  <Td numeric>{fmtNum(sum.bySurface[x.key].tokensOut)}</Td>
                </Row>
              ))}
            </Table>
            <Table
              head={(
                <Row>
                  <Th>Person</Th>
                  <Th numeric>Requests</Th>
                  <Th numeric>Tokens in</Th>
                  <Th numeric>Tokens out</Th>
                </Row>
              )}
            >
              {sum.people.map((p) => (
                <Row key={p.userId || 'none'}>
                  <Td>{p.userId ? nameOf(members, p.userId) : 'No person (scheduled)'}</Td>
                  <Td numeric>{fmtNum(p.requests)}</Td>
                  <Td numeric>{fmtNum(p.tokensIn)}</Td>
                  <Td numeric>{fmtNum(p.tokensOut)}</Td>
                </Row>
              ))}
            </Table>
          </>
        )}
        {capped && <p className="at-note">Only the latest 20,000 requests are counted.</p>}
        <p className="at-note">Usage rows are kept for 90 days.</p>
      </CardState>
    </Card>
  )
}
