// =============================================================================
// PipelineOverview: the Overview of the Dashboard's Pipeline tab.
//
// Top to bottom: the latest brief (admins, once a brief exists); four tiles
// (active projects, the bid pipeline, revenue this year, outstanding); This
// week over Bid pipeline, beside Needs attention (Next steps and Quiet); then
// the Projects pie beside Recent activity (build 5's list). Two columns fold
// to one below 900px. Hairlines, not cards.
//
// Every figure comes from supabase/functions/_shared/pipelineCompute.ts, the
// file the assistant's answers use too; nothing is added up here. The rows are
// the ones the person may read, so a project's manager sees the projects they
// manage, and the screen says so above the tiles.
//
// Mounted by the Pipeline pane (src/pipeline/PipelinePane.jsx) as its first
// view, with `shown` (the Pipeline tab is on screen: it reads only then). The
// rest comes from the pane: the data module (usePipelineData), the live
// changes (usePipelineLive) and the side panels a name opens
// (usePipelinePanels). Today is the viewer clock's (src/pipeline/viewerClock.js),
// the one every Pipeline screen uses.
// =============================================================================

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ChevronDown, ChevronRight, CloudOff } from 'lucide-react'
import { Banner, Button, EmptyState, Loading, Popover, SectionTitle, Select, Stat, Tabs, useOptionalToast } from '../../ui'
import AnswerLink from '../../components/AnswerLink'
import { QuietDaysControl } from '../../components/AdminTerminal/QuietDaysControl'
import { offlineSentence } from '../../cloud/ConnectionLostBanner'
import { formatMoney } from '../../tools/rabbit_v0.1.0/components/CurrencyDisplay'
import { useRabbit } from '../../tools/rabbit_v0.1.0/state/RabbitProvider'
import { parseIsoDate } from '../../tools/rabbit_v0.1.0/dates'
import {
  pipelineOverview, pieBreakdown, PIE_SPLITS, PIE_PERIODS, STAGE_LABELS,
} from '../../../supabase/functions/_shared/pipelineCompute.ts'
import { RecentActivity } from '../notes/RecentActivity'
import { usePipelinePanels } from '../PipelinePanels'
import { useViewerClock } from '../viewerClock'
import PipelinePie from './PipelinePie'
import { useOverviewData } from './useOverviewData'
import './pipelineOverview.css'

// Remembered per device.
export const OVERVIEW_KEYS = Object.freeze({
  attention: 'wilson.pipeline.overview.attention',
  split: 'wilson.pipeline.overview.split',
  period: 'wilson.pipeline.overview.period',
  brief: 'wilson.pipeline.overview.brief',
})

function useRemembered(key, options, fallback) {
  const [value, setValue] = useState(() => {
    try {
      const v = globalThis.localStorage?.getItem(key)
      return options.includes(v) ? v : fallback
    } catch {
      return fallback
    }
  })
  const set = (v) => {
    setValue(v)
    try { globalThis.localStorage?.setItem(key, v) } catch { /* storage off: for this view only */ }
  }
  return [value, set]
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** 'Wed, Dec 9' for a calendar date; another year's as 'Nov 30, 2025', without the weekday, so it fits the same column. */
function dayText(iso, today, { weekday = true } = {}) {
  const d = parseIsoDate(iso)
  if (!d) return ''
  const sameYear = iso.slice(0, 4) === today.slice(0, 4)
  return d.toLocaleDateString(undefined, {
    ...(weekday && sameYear ? { weekday: 'short' } : {}), month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }),
  })
}

function whenText(instant, timeZone, withTime) {
  const d = new Date(instant)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString(undefined, {
    month: 'short', day: 'numeric', timeZone, ...(withTime ? { hour: 'numeric', minute: '2-digit' } : {}),
  })
}

const SPLIT_ITEMS = [{ id: 'stage', label: 'Stage' }, { id: 'type', label: 'Type' }, { id: 'current', label: 'Current' }]
const PERIOD_OPTIONS = [
  { value: 'year', label: 'This year' }, { value: 'ytd', label: 'Year to date' }, { value: 'quarter', label: 'This quarter' },
]

export default function PipelineOverview({ shown = true, reads }) {
  const d = useOverviewData({ shown, ...(reads ? { reads } : {}) })
  const { openProject, openClient } = usePipelinePanels()
  const clock = useViewerClock()
  const timeZone = clock.timeZone
  const ready = d.phase === 'ready' && !d.noMoney

  // The clock is a new one each minute, so today and the quiet days follow it.
  const overview = useMemo(() => (ready
    ? pipelineOverview({
      deals: d.deals, payments: d.payments, reminders: d.reminders, lastChanges: d.lastChanges ?? [], quietDays: d.quietDays,
    }, clock)
    : null),
  [ready, d.deals, d.payments, d.reminders, d.lastChanges, d.quietDays, clock])

  const primary = overview?.currencies[0] ?? 'USD'
  const moneyText = (list) => (list.length ? list.map((t) => formatMoney(t.amount, t.currency)).join(' · ') : formatMoney(0, primary))

  const open = (projectId, clientId) => {
    if (projectId) openProject(projectId)
    else if (clientId) openClient(clientId)
  }

  if (d.offline) {
    return <div className="plo-overview"><EmptyState Icon={CloudOff} title={offlineSentence('Pipeline figures')} /></div>
  }
  if (d.noMoney) {
    return (
      <div className="plo-overview">
        <EmptyState title="No projects of yours in the Pipeline" body="You see the deals of the projects you manage, and you manage none yet." />
      </div>
    )
  }

  const loading = !overview
  return (
    <div className="plo-overview">
      <ProjectRowChanges shown={shown} onChange={d.noteProjectRowChange} />
      {d.error && (
        <Banner tone={d.absent ? 'info' : 'danger'} action={<Button size="sm" variant="secondary" onClick={d.retry}>Try again</Button>}>
          {d.error}{overview ? ' The figures below are from the last read.' : ''}
        </Banner>
      )}
      {!d.error && d.missing.length > 0 && (
        <Banner tone="warning" action={<Button size="sm" variant="secondary" onClick={d.retry}>Try again</Button>}>
          {`Some parts could not be read: ${d.missing.join(', ')}. The rest is up to date.`}
        </Banner>
      )}
      {!d.isAdmin && overview && <p className="plo-scope">You see the projects you manage.</p>}
      {d.isAdmin && d.brief && <BriefLine brief={d.brief} timeZone={timeZone} />}

      {loading && !d.error && <Loading rows={1} columns={4} label="Loading the figures" />}
      {overview && <Tiles headline={overview.headline} moneyText={moneyText} />}

      {(overview || !d.error) && (
        <>
          <div className="plo-top">
            <div className="plo-left">
              <ThisWeek overview={overview} moneyText={moneyText} open={open} setReminderDone={d.setReminderDone} />
              <BidPipeline overview={overview} open={open} />
            </div>
            <NeedsAttention
              overview={overview}
              nextSteps={d.nextSteps}
              lastChangesKnown={d.lastChanges !== null}
              lastChangesFailed={d.missing.includes('when projects last changed')}
              timeZone={timeZone}
              isAdmin={d.isAdmin}
              saveQuietDays={d.saveQuietDays}
              open={open}
            />
          </div>
          <div className="plo-bottom">
            <ProjectsPie overview={overview} clock={clock} moneyText={moneyText} />
            {overview && <RecentActivity nameOf={nameFrom(overview.rows)} refreshKey={d.version} />}
          </div>
        </>
      )}
    </div>
  )
}

/**
 * Follows the company's channel for a change to a project's own row (its
 * stage, dates, title) while the Overview is on screen, and says so. It draws
 * nothing, and it alone reads R.A.B.B.I.T.'s provider: that value is new at
 * every change to the open project, and the Overview must not be drawn again
 * each time, on screen or hidden.
 */
function ProjectRowChanges({ shown, onChange }) {
  const subscribe = useRabbit()?.subscribeWorkspaceEvents
  useEffect(() => {
    if (!shown || typeof subscribe !== 'function') return undefined
    return subscribe((event) => {
      if (event?.table === 'projects' || event?.op === 'RESYNC') onChange()
    })
  }, [shown, subscribe, onChange])
  return null
}

/** A history entry's name from the Overview's own rows, for Recent activity. */
function nameFrom(rows) {
  const projects = new Map(rows.map((r) => [r.project_id, r.title.trim() || 'Untitled project']))
  const clients = new Map(rows.filter((r) => r.client_id && r.client_name).map((r) => [r.client_id, r.client_name]))
  return (entry) => {
    if (entry?.entity_type === 'clients') return clients.get(entry.entity_id) ?? null
    const projectId = entry?.entity_type === 'projects' ? entry.entity_id : entry?.project_id
    return projects.get(projectId) ?? null
  }
}

function BriefLine({ brief, timeZone }) {
  const [unfolded, setUnfolded] = useState(false)
  const first = brief.text.split('\n').map((l) => l.replace(/^[\s#>*-]+/, '').trim()).find(Boolean) || ''
  const bodyId = useId()
  return (
    <div className="plo-brief">
      <button type="button" className="plo-brief-line" aria-expanded={unfolded} aria-controls={bodyId} onClick={() => setUnfolded((v) => !v)}>
        {unfolded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
        <span className="plo-brief-when">Latest brief, {whenText(brief.at, timeZone, false)}</span>
        <span className="plo-brief-first">{first}</span>
      </button>
      {unfolded && (
        <div id={bodyId} className="plo-brief-body">
          {/* No picture is fetched from a brief: an address could carry its figures out. */}
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: AnswerLink, img: () => null }}>{brief.text}</ReactMarkdown>
        </div>
      )}
    </div>
  )
}

function Tiles({ headline, moneyText }) {
  const h = headline
  return (
    <div className="plo-tiles">
      <Stat label="Active projects" value={h.activeCount} delta={`${plural(h.projectCount, 'project')} in the Pipeline`} />
      <Stat label="Bid pipeline" value={moneyText(h.bidPipeline)} delta={plural(h.openBidCount, 'open bid')} />
      <Stat label="Revenue this year" value={moneyText(h.revenueThisYear)} delta="Active and delivered, started this year" />
      <Stat
        label="Outstanding"
        value={moneyText(h.outstanding)}
        delta={h.overdueCount > 0 ? `${plural(h.overdueCount, 'payment')} overdue, ${moneyText(h.overdue)}` : 'Nothing overdue'}
        deltaTone={h.overdueCount > 0 ? 'danger' : 'neutral'}
      />
    </div>
  )
}

function Name({ projectId, clientId, open, children }) {
  if (!projectId && !clientId) return <span className="plo-text">{children}</span>
  return <button type="button" className="plo-name" onClick={() => open(projectId, clientId)}>{children}</button>
}

function ThisWeek({ overview, moneyText, open, setReminderDone }) {
  const toast = useOptionalToast()
  const [failed, setFailed] = useState(null)
  const mark = async (item, done) => {
    setFailed(null)
    try {
      await setReminderDone(item.reminder_id, done)
      if (done && toast) {
        let id = null
        const undo = () => {
          if (id !== null) toast.dismiss(id)
          mark(item, false)
        }
        id = toast.push({
          tone: 'success',
          title: 'Reminder done',
          body: item.text,
          action: <Button size="sm" variant="ghost" onClick={undo}>Undo</Button>,
        })
      }
    } catch (err) {
      setFailed(err?.message || 'The reminder could not be changed.')
    }
  }
  return (
    <section className="plo-block" aria-label="This week">
      <SectionTitle as="h3">This week</SectionTitle>
      {failed && <p className="plo-failed" role="alert">{failed}</p>}
      {!overview ? <Loading rows={4} columns={3} label="Loading this week" /> : overview.week.length === 0 ? (
        <EmptyState compact title="Nothing due this week" body="Starts, ends, payments and reminders through Sunday show here." />
      ) : (
        <ul className="plo-list">
          {overview.week.map((item) => (
            <li key={`${item.kind}-${item.payment_id || item.reminder_id || item.project_id}-${item.date}`} className="plo-row">
              <span className="plo-row-main">
                <Name projectId={item.project_id} clientId={item.client_id} open={open}>{item.text}</Name>
                {item.kind === 'reminder' && item.reminder_id && (
                  <Button size="sm" variant="ghost" onClick={() => mark(item, true)}>Done</Button>
                )}
              </span>
              <span className="plo-figure">{item.amount != null ? moneyText([{ currency: item.currency, amount: item.amount }]) : ''}</span>
              <span className="plo-date" data-overdue={item.overdue ? 'true' : undefined}>
                {item.overdue ? `Overdue · ${dayText(item.date, overview.today)}` : dayText(item.date, overview.today)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function BidPipeline({ overview, open }) {
  return (
    <section className="plo-block" aria-label="Bid pipeline">
      <SectionTitle as="h3">Bid pipeline</SectionTitle>
      {!overview ? <Loading rows={3} columns={3} label="Loading the open bids" /> : overview.bids.length === 0 ? (
        <EmptyState compact title="No open bids" body="Projects in Discovery or Bidding show here with their award chance." />
      ) : (
        <ul className="plo-list plo-bids" aria-label="Open bids: project, bid budget, award chance">
          <li className="plo-row plo-head" aria-hidden="true"><span>Project</span><span>Bid budget</span><span>Chance</span></li>
          {overview.bids.map((r) => (
            <li key={r.project_id} className="plo-row">
              <span className="plo-row-main">
                <Name projectId={r.project_id} open={open}>{r.title.trim() || 'Untitled project'}</Name>
                <span className="plo-muted">{STAGE_LABELS[r.sales_stage]}</span>
              </span>
              <span className="plo-figure">{r.bid_budget != null ? formatMoney(r.bid_budget, r.currency) : '—'}</span>
              <span className="plo-figure">{r.award_chance != null ? `${r.award_chance}%` : '—'}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function NeedsAttention({ overview, nextSteps, lastChangesKnown, lastChangesFailed, timeZone, isAdmin, saveQuietDays, open }) {
  const [tab, setTab] = useRemembered(OVERVIEW_KEYS.attention, ['steps', 'quiet'], 'steps')
  const panelId = useId()
  const titles = new Map((overview?.rows ?? []).map((r) => [r.project_id, r.title.trim() || 'Untitled project']))
  // Per project: the assistant's own steps where it has written them, the
  // steps the data asks for everywhere else.
  const written = (nextSteps ?? [])
    .filter((row) => titles.has(row.project_id) && Array.isArray(row.items) && row.items.some((it) => typeof it?.text === 'string' && it.text.trim()))
    .sort((a, b) => (titles.get(a.project_id) ?? '').localeCompare(titles.get(b.project_id) ?? ''))
  const writtenFor = new Set(written.map((row) => row.project_id))
  const writtenAt = written.reduce((latest, row) => (row.written_at && (!latest || row.written_at > latest) ? row.written_at : latest), null)
  // A late payment is a fact, not advice: it stays listed whatever the assistant wrote.
  const fromData = (overview?.nextSteps ?? []).filter((s) => !writtenFor.has(s.project_id) || s.kind === 'late')
  const steps = [
    ...written.flatMap((row) => row.items.filter((it) => typeof it?.text === 'string' && it.text.trim())
      .map((it, i) => ({ key: `${row.project_id}-w${i}`, project_id: row.project_id, title: titles.get(row.project_id), text: it.text.trim() }))),
    ...fromData.map((s, i) => ({ ...s, key: `${s.kind}-${s.project_id}-${s.payment_id ?? i}` })),
  ]
  const caption = written.length === 0
    ? 'From your data.'
    : fromData.length === 0
      ? `Written by WILSON, ${whenText(writtenAt, timeZone, true)}.`
      : `Written by WILSON where it has written them (${whenText(writtenAt, timeZone, true)}); the rest from your data.`
  const quiet = overview?.quiet.items ?? []

  return (
    <section className="plo-block plo-attention" aria-label="Needs attention">
      <SectionTitle
        as="h3"
        actions={overview && (
          <Tabs
            label="Needs attention"
            panelId={panelId}
            items={[{ id: 'steps', label: 'Next steps', count: steps.length }, { id: 'quiet', label: 'Quiet', count: lastChangesKnown ? quiet.length : undefined }]}
            value={tab}
            onChange={setTab}
          />
        )}
      >
        Needs attention
      </SectionTitle>
      <div id={panelId} role="tabpanel" className="plo-attention-panel">
        {!overview ? <Loading rows={4} columns={2} label="Loading what needs attention" /> : tab === 'steps' ? (
          <>
            <p className="plo-caption">{caption}</p>
            {steps.length === 0 ? <EmptyState compact title="Nothing needs doing right now." /> : (
              <ul className="plo-list plo-list-fill">
                {steps.map((s) => (
                  <li key={s.key} className="plo-step">
                    <span className="plo-row">
                      <span className="plo-row-main"><Name projectId={s.project_id} open={open}>{s.title}</Name></span>
                      <span className="plo-figure">{s.amount != null ? formatMoney(s.amount, s.currency) : ''}</span>
                      <span className="plo-date" data-overdue={s.overdue ? 'true' : undefined}>
                        {s.date ? `${s.overdue ? 'Overdue · ' : ''}${dayText(s.date, overview.today, { weekday: false })}` : ''}
                      </span>
                    </span>
                    <span className="plo-step-text">{s.text}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <>
            <p className="plo-caption">
              {`No changes for ${plural(overview.quiet.days, 'day')} or more.`}
              {isAdmin && <QuietChange days={overview.quiet.days} save={saveQuietDays} />}
            </p>
            {!lastChangesKnown ? (
              <EmptyState compact title={lastChangesFailed ? 'Could not tell which projects went quiet.' : 'Quiet projects are not on this server yet.'} />
            ) : quiet.length === 0 ? <EmptyState compact title="Nothing has gone quiet." /> : (
              <ul className="plo-list plo-list-fill plo-quiet">
                {quiet.map((q) => (
                  <li key={q.project_id} className="plo-row">
                    <span className="plo-row-main">
                      <Name projectId={q.project_id} open={open}>{q.title}</Name>
                      <span className="plo-muted">{STAGE_LABELS[q.sales_stage]}</span>
                    </span>
                    <span className="plo-figure">{plural(q.days, 'day')}</span>
                    <span className="plo-date">{whenText(q.last_change_at, timeZone, false)}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  )
}

// The Admin terminal's own control (one number from 1 to 90, the same range
// as the calculations' clampQuietDays): a choice saves at once, a typed number
// when the field is left.
function QuietChange({ days, save }) {
  const button = useRef(null)
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const change = async (n) => {
    setSaving(true)
    setError(null)
    try {
      await save(n)
      setOpen(false)
    } catch (err) {
      setError(err?.message || 'The quiet-days setting could not be saved.')
    } finally {
      setSaving(false)
    }
  }
  return (
    <>
      <Button ref={button} size="sm" variant="ghost" aria-expanded={open} onClick={() => { setError(null); setOpen((v) => !v) }}>Change</Button>
      {open && (
        <Popover anchor={button.current} label="Quiet after" onClose={() => setOpen(false)} returnFocus={() => button.current} width={300}>
          <div className="plo-quiet-form">
            <QuietDaysControl value={days} onChange={change} disabled={saving} />
            {error && <p className="plo-failed" role="alert">{error}</p>}
            <div className="plo-quiet-actions">
              <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button>
            </div>
          </div>
        </Popover>
      )}
    </>
  )
}

function ProjectsPie({ overview, clock, moneyText }) {
  const [split, setSplit] = useRemembered(OVERVIEW_KEYS.split, PIE_SPLITS, 'stage')
  const [period, setPeriod] = useRemembered(OVERVIEW_KEYS.period, PIE_PERIODS, 'year')
  const panelId = useId()
  const pie = useMemo(
    () => (overview ? pieBreakdown(overview.rows, { split, period }, clock) : null),
    [overview, split, period, clock],
  )
  const caption = pie && pie.count > 0
    ? `${plural(pie.count, 'project')} · ${moneyText(pie.money)} · starting ${dayText(pie.from, pie.to, { weekday: false })} to ${dayText(pie.to, '', { weekday: false })}`
      + (pie.outside > 0 ? ` · ${pie.outside} more outside this period` : '')
    : null
  return (
    <section className="plo-block" aria-label="Projects">
      <SectionTitle
        as="h3"
        actions={(
          <span className="plo-pie-controls">
            <Tabs label="Split the projects by" panelId={panelId} items={SPLIT_ITEMS} value={split} onChange={setSplit} />
            <Select aria-label="Period" size="sm" value={period} options={PERIOD_OPTIONS} onChange={(v) => v && setPeriod(v)} />
          </span>
        )}
      >
        Projects
      </SectionTitle>
      <div id={panelId} role="tabpanel">
        {!pie ? <Loading rows={3} columns={2} label="Loading the projects" /> : pie.count === 0 ? (
          <EmptyState compact title="No projects in this period" body={pie.outside > 0 ? `${plural(pie.outside, 'project')} outside it.` : undefined} />
        ) : (
          <>
            <PipelinePie slices={pie.slices} count={pie.count} moneyText={moneyText} />
            <p className="plo-caption">{caption}</p>
            {pie.undated > 0 && (
              <p className="plo-caption">
                {pie.undated === 1
                  ? '1 project has no start date and is placed by the day it was created.'
                  : `${pie.undated} projects have no start date and are placed by the day they were created.`}
              </p>
            )}
          </>
        )}
      </div>
    </section>
  )
}
