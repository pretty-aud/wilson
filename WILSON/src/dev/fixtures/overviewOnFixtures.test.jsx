/** @vitest-environment jsdom */
// =============================================================================
// overviewOnFixtures.test.jsx — the Pipeline's Overview, end to end, on the
// dev fixtures as install.js builds them: the real screen, the real seams
// (permissions, the pipeline's data module, the Overview's own reads, the
// viewer's clock, Recent activity's notes), the pipeline dataset, and no
// database at all: the client below records anything asked of it, and every
// test ends with nothing asked.
//   * the admin sees every project's money, the brief, this week's own
//     reminders (Done and Undo in memory), the assistant's written next
//     steps, the quiet project, and Change;
//   * ?fixtures=manager sees only the project they manage, no brief, no
//     Change;
//   * ?fixtures=member and ?fixtures=reviewer cannot open the Pipeline, and
//     the Overview, were it drawn, asks for no money.
// =============================================================================

import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, within, fireEvent, waitFor, cleanup } from '@testing-library/react'

const fx = vi.hoisted(() => ({ api: null }))
const asked = vi.hoisted(() => ({ calls: [] }))
vi.mock('../devFixtures', async (importOriginal) => ({
  ...(await importOriginal()),
  devFixtures: () => fx.api,
  devFixturesActive: () => !!fx.api,
  devFixturesConfigured: () => !!fx.api,
  installDevFixtures: () => {},
}))
// No database: anything asked of the client is recorded (and answered with an error).
vi.mock('../../cloud/auth/supabaseClient', () => {
  const chain = new Proxy(function chained() {}, {
    get: (target, key) => (key === 'then'
      ? (resolve) => resolve({ data: null, error: { message: 'There is no database in this test.' } })
      : () => chain),
    apply: () => chain,
  })
  const supabase = new Proxy({}, { get: (target, key) => { asked.calls.push(String(key)); return chain } })
  return { supabase, hydrateSupabase: async () => {} }
})
// R.A.B.B.I.T.'s provider is not part of this screen's data.
vi.mock('../../tools/rabbit_v0.1.0/state/RabbitProvider', () => ({ useRabbit: () => null }))

const { buildDevFixtures } = await import('./install')
const { PIPELINE_IDS } = await import('./pipelineFixtures')
const { PROJECT } = await import('./data/project')
const { PipelinePanelsContext } = await import('../../pipeline/PipelinePanels')
const { ToastProvider } = await import('../../ui')
const { default: PipelineOverview } = await import('../../pipeline/overview/PipelineOverview')
const { forgetTimeZoneSettings } = await import('../../pipeline/viewerClock')

afterEach(() => {
  cleanup()
  fx.api = null
  asked.calls = []
  forgetTimeZoneSettings()
  globalThis.localStorage?.clear()
})

function onFixtures(variant = null) {
  fx.api = buildDevFixtures({ variant })
  const panels = { openProject: vi.fn(), openClient: vi.fn(), closePanel: vi.fn() }
  render(
    <ToastProvider bar="0px">
      <PipelinePanelsContext.Provider value={panels}>
        <PipelineOverview shown />
      </PipelinePanelsContext.Provider>
    </ToastProvider>,
  )
  return { api: fx.api, panels }
}

const loaded = () => screen.findByText('Active projects', { selector: '.ui-stat-label' })
const tileValue = (label) => screen.getByText(label, { selector: '.ui-stat-label' }).closest('.ui-stat').querySelector('.ui-stat-value').textContent

describe('the Overview on the dev fixtures, as the admin', () => {
  it('draws the dataset, the brief and the written next steps, and asks the database nothing', async () => {
    const { api } = onFixtures()
    await loaded()
    expect(tileValue('Active projects')).toBe('2')
    expect(tileValue('Bid pipeline')).toMatch(/\$/)
    expect(await screen.findByRole('button', { name: /Latest brief/ })).toBeTruthy()
    const attention = within(screen.getByRole('region', { name: 'Needs attention' }))
    expect(attention.getByText(/^Written by WILSON where it has written them/)).toBeTruthy()
    expect(attention.getByText('Send Dana at Harbourlight the revised shooting schedule.')).toBeTruthy()
    expect(screen.queryByText('You see the projects you manage.')).toBeNull()
    expect(api.pipeline.canOpenPipeline()).toBe(true)
    expect(asked.calls).toEqual([])
  })

  it("lists this week's own open reminders, and Done and Undo change the dataset in memory", async () => {
    const { api } = onFixtures()
    await loaded()
    const week = within(screen.getByRole('region', { name: 'This week' }))
    expect(week.getByText('Call Sam at Acme about the storefront bid')).toBeTruthy()
    expect(week.queryByText('Check the Billboard teaser brief with Lee')).toBeNull()
    fireEvent.click(within(week.getByText('Call Sam at Acme about the storefront bid').closest('li')).getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(week.queryByText('Call Sam at Acme about the storefront bid')).toBeNull())
    const row = () => api.pipeline.world.reminders.find((r) => r.body === 'Call Sam at Acme about the storefront bid')
    await waitFor(() => expect(row().done_at).not.toBeNull())
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(week.getByText('Call Sam at Acme about the storefront bid')).toBeTruthy())
    await waitFor(() => expect(row().done_at).toBeNull())
    expect(asked.calls).toEqual([])
  })

  it('names the quiet project, and offers Change', async () => {
    onFixtures()
    await loaded()
    fireEvent.click(screen.getByRole('tab', { name: /Quiet/ }))
    const attention = within(screen.getByRole('region', { name: 'Needs attention' }))
    const rebrand = attention.getByText('Billboard rebrand').closest('li')
    expect(rebrand.textContent).toContain('27 days')
    expect(attention.getByRole('button', { name: 'Change' })).toBeTruthy()
    expect(asked.calls).toEqual([])
  })
})

describe('the Overview on the dev fixtures, as a company manager (?fixtures=manager)', () => {
  it('sees the money of the one project they manage, no brief, no Change, and asks the database nothing', async () => {
    const { api } = onFixtures('manager')
    await loaded()
    expect(screen.getByText('You see the projects you manage.')).toBeTruthy()
    const bids = within(screen.getByRole('region', { name: 'Bid pipeline' }))
    expect(bids.getAllByRole('button').map((b) => b.textContent)).toEqual(['Acme spring launch'])
    expect(screen.queryByRole('button', { name: /Latest brief/ })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: /Quiet/ }))
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull()
    expect(api.pipeline.mayAccessProjectMoney(PIPELINE_IDS.projects.acmeLaunch)).toBe(true)
    expect(api.pipeline.mayAccessProjectMoney(PIPELINE_IDS.projects.billboardRebrand)).toBe(false)
    // Asked about every project of the dataset, the Overview's own reads still answer for the managed one only.
    const every = [...Object.values(PIPELINE_IDS.projects), PROJECT.id]
    expect((await api.overview.lastActivity(every)).map((r) => r.project_id)).toEqual([PIPELINE_IDS.projects.acmeLaunch])
    expect(await api.overview.nextStepsFor(every)).toEqual([])
    expect(await api.overview.latestBrief('any')).toBeNull()
    expect(asked.calls).toEqual([])
  })
})

describe('the Overview on the dev fixtures, for those who cannot open the Pipeline', () => {
  for (const variant of ['member', 'reviewer']) {
    it(`?fixtures=${variant}: no Pipeline, and the Overview, were it drawn, asks for no money and shows none`, async () => {
      const { api } = onFixtures(variant)
      expect(api.pipeline.canOpenPipeline()).toBe(false)
      expect(await screen.findByText('No projects of yours in the Pipeline')).toBeTruthy()
      expect(screen.queryByText(/\$|€/)).toBeNull()
      expect(asked.calls).toEqual([])
    })
  }
})
