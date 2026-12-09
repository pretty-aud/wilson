// =============================================================================
// ProjectCommercialFields — a project's commercial side, wherever a project is
// edited: the Pipeline's project panel, Resources > Projects, R.A.B.B.I.T.'s
// Control panel. One component, the same everywhere:
//
//   Stage            everyone who can open the project reads it; its money
//                    audience changes it (never its status)
//   the deal         Bid budget, Actual budget, award chance, payments:
//                    the money audience only (DealMoney). Nobody else gets a
//                    label, a dash or a lock, and nothing is requested
//   Links            everyone reads; the money audience changes them
//   Slack channels   not connected yet: one inert line
//
// The host says who may see money (useMoneyAccess) and draws the Client pill
// where its own client field was (ClientField). Cloud only: on another store
// the host keeps its own fields and draws none of this.
// =============================================================================

import { useEffect, useState } from 'react'
import { Button, Field } from '../../ui'
import { usePipelineData } from '../data/PipelineDataContext'
import { wordsOf } from '../data/errors'
import { FIELD_LABEL, SLACK_NOT_CONNECTED_WORDS, STAGES, STAGE_LABEL, STAGE_TONE } from '../data/fields'
import { Pill } from '../ui/Pill'
import { DealMoney } from './DealMoney'
import { LinksEditor } from './LinksEditor'
import { CLIENT_STAGE_REASON, LINKS_REASON, moneyReason } from './useMoneyAccess'
import { useProjectSales } from './useProjectSales'
import { useProjectLive } from './useProjectLive'
import '../pipeline.css'

const STAGE_OPTIONS = STAGES.map(s => ({ value: s, label: STAGE_LABEL[s], tone: STAGE_TONE[s] }))

/**
 * @param {object} p
 * @param {string} p.projectId
 * @param {{ ready: boolean, allowed: boolean }} p.money   useMoneyAccess's answer
 * @param {string} [p.currency]                           the project's budget currency
 * @param {object} [p.live]                               usePipelineLive()'s numbers, where the host has them
 */
export function ProjectCommercialFields({ projectId, money, currency = 'USD', live = null }) {
  const data = usePipelineData()
  // A failed read can be read again (Try again); a message said about one
  // project is not left on the next.
  const [retry, setRetry] = useState(0)
  const { status, sales, setSales, error } = useProjectSales(projectId, { refreshKey: retry })
  const [failure, setFailure] = useState(null)
  useEffect(() => { setFailure(null) }, [projectId])

  async function setStage(stage) {
    setFailure(null)
    try {
      setSales(await data.setProjectStage(projectId, stage))
    } catch (err) {
      setFailure(`The stage was not changed: ${wordsOf(err)}`)
    }
  }

  // The Pipeline pane hands its numbers in; elsewhere (Resources > Projects,
  // the Control panel) the card listens for its own project.
  // Only the money audience may join the company's pipeline topic (its read
  // rule is can_open_pipeline; the money audience is inside it): anyone else
  // reads on open, and is never refused a join.
  const projectLive = useProjectLive(live || !(money.ready && money.allowed) ? null : projectId)
  const counts = live || projectLive

  if (status === 'unavailable') return null
  const stage = sales?.sales_stage || null
  const own = (table) => counts[table] || 0
  return (
    <div className="pipe-commercial">
      {status === 'failed' ? (
        <p className="pipe-field-error" role="alert">
          The stage could not be read: {error}{' '}
          <Button size="sm" variant="ghost" onClick={() => setRetry(n => n + 1)}>Try again</Button>
        </p>
      ) : (
      <Field label={FIELD_LABEL.sales_stage}>
        <Pill
          value={stage}
          options={STAGE_OPTIONS}
          label={FIELD_LABEL.sales_stage}
          placeholder="Not in the pipeline"
          readOnly={!money.ready || status !== 'ready'}
          allowed={money.allowed}
          reason={moneyReason(money, CLIENT_STAGE_REASON)}
          clearLabel={stage ? 'No stage' : null}
          onChange={setStage}
        />
      </Field>
      )}
      {failure && <p className="pipe-field-error" role="alert">{failure}</p>}

      {money.ready && money.allowed && (
        <DealMoney
          // One card per project: on a switch, the old project's late answers
          // (an Undo, a save) land in a card that has gone, never in this one.
          key={projectId}
          projectId={projectId}
          currency={sales?.budget_currency || currency}
          stage={stage}
          budgetProject={sales}
          refreshKey={own('project_deals') + own('project_payments')}
          title={sales?.title || null}
        />
      )}

      <div className="pipe-section">
        <span className="pipe-section-title">Links</span>
        <LinksEditor key={projectId} kind="project" parentId={projectId} ready={money.ready} allowed={money.allowed} reason={moneyReason(money, LINKS_REASON)}
          refreshKey={own('project_links')} />
      </div>

      <div className="pipe-section">
        <span className="pipe-section-title">Slack channels</span>
        <p className="pipe-muted">{SLACK_NOT_CONNECTED_WORDS}</p>
      </div>
    </div>
  )
}
