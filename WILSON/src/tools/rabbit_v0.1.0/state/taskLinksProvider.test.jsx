/** @vitest-environment jsdom */
// =============================================================================
// taskLinksProvider.test.jsx — build 6: the provider's two task-link writers,
// which the task window's "Web links" list is the first screen to call.
//
// Through the REAL provider over the REAL dev dataset ("Salt Hours"), driven
// with ctx.undo:
//   · addTaskLink shows the row at once, hands the adapter the row with the
//     project's id (the Local Server's route is per project; the cloud
//     adapter keeps only the table's own four, taskLinksCloud.test.js), and
//     one Ctrl+Z takes it back; removeTaskLink, and one Ctrl+Z puts the SAME
//     row back;
//   · a link written across a project switch leaves no step on the next
//     project's stack (the `visit` stamp, S5b R1-05; OUTSTANDING S5d-02): its
//     Ctrl+Z there would delete the first project's link by id.
// =============================================================================
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import React from 'react'
import { cleanup, act, waitFor } from '@testing-library/react'
import { mountRabbit } from './mountRabbit'

const holder = vi.hoisted(() => ({ adapter: null, projectId: null }))

vi.mock('../adapters', () => ({
  selectAdapter: () => holder.adapter,
  ADAPTER_MODES: ['supabase', 'local_server', 'google_drive'],
  adapterSupportsWrites: () => true,
}))
vi.mock('../adapters/supabaseAdapter', () => ({ resetSupabaseAdapter: () => {} }))
vi.mock('../../../cloud/auth/supabaseClient', () => ({
  supabase: {
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      getSession: async () => ({ data: { session: null } }),
    },
  },
}))
vi.mock('../../../lib/localData', () => ({
  hasLocalServer: () => false,
  loadOtterSettings: async () => ({ rabbit: { adapterMode: 'supabase', activeProjectId: holder.projectId } }),
  saveOtterSettings: async () => {},
}))
vi.mock('../../../dev/devFixtures', async (importOriginal) => ({ ...(await importOriginal()), devFixtures: () => null }))
vi.mock('../intake/pipeline', () => ({ runIngestion: vi.fn() }))

const { buildDevFixtures } = await import('../../../dev/fixtures/install')
const { PROJECT_ID, TASK_ID } = await import('../../../dev/fixtures/data/project')
holder.projectId = PROJECT_ID
const { RabbitProvider, useRabbit } = await import('./RabbitProvider')

let ctx = null
function Probe() { ctx = useRabbit(); return null }
let fx = null
const P2 = 'p2-links'
const T1 = TASK_ID(1)

beforeEach(async () => {
  fx = buildDevFixtures()
  fx.store.taskLinks.push({ id: 'l-board', task_id: T1, project_id: PROJECT_ID, label: 'Reference board', url: 'https://example.test/board' })
  fx.store.projects.push({ ...fx.store.projects[0], id: P2, title: 'Other project', open_budget_version_id: null, budget_active: false, budget_active_version_id: null })
  holder.adapter = fx.rabbitAdapter()
  await mountRabbit(<RabbitProvider><Probe /></RabbitProvider>, { adapter: holder.adapter, ctx: () => ctx, until: [
    () => expect(ctx?.project?.id).toBe(PROJECT_ID),
  ] })
})
afterEach(() => { cleanup(); ctx = null; fx = null })

const run = (fn) => act(async () => { await fn() })
const linkOf = (url) => ctx.taskLinks.find(l => l.url === url)

describe('the two writers the Web links list calls', () => {
  it('addTaskLink: shown at once, sent with the project\'s id, and one Ctrl+Z takes it back', async () => {
    const sent = []
    const orig = holder.adapter.upsertTaskLink.bind(holder.adapter)
    holder.adapter.upsertTaskLink = async (row) => { sent.push(row); return orig(row) }
    await run(() => ctx.addTaskLink({ task_id: T1, label: 'Spec', url: 'https://example.test/spec' }))
    const added = linkOf('https://example.test/spec')
    expect(added).toMatchObject({ task_id: T1, label: 'Spec', project_id: PROJECT_ID })
    expect(sent).toEqual([{ id: added.id, project_id: PROJECT_ID, task_id: T1, label: 'Spec', url: 'https://example.test/spec' }])
    expect(fx.store.taskLinks.some(l => l.id === added.id)).toBe(true)
    await run(() => ctx.undo())
    expect(linkOf('https://example.test/spec')).toBeUndefined()
    expect(fx.store.taskLinks.some(l => l.id === added.id)).toBe(false)
  })

  it('removeTaskLink: gone at once, and one Ctrl+Z puts the same row back', async () => {
    expect(linkOf('https://example.test/board')).toMatchObject({ id: 'l-board' })
    await run(() => ctx.removeTaskLink('l-board'))
    expect(linkOf('https://example.test/board')).toBeUndefined()
    expect(fx.store.taskLinks.some(l => l.id === 'l-board')).toBe(false)
    await run(() => ctx.undo())
    expect(linkOf('https://example.test/board')).toMatchObject({ id: 'l-board', task_id: T1, label: 'Reference board' })
    expect(fx.store.taskLinks.some(l => l.id === 'l-board')).toBe(true)
  })
})

describe('a link written across a project switch stays home (the `visit` stamp)', () => {
  for (const [what, method, write] of [
    ['addTaskLink', 'upsertTaskLink', (c) => c.addTaskLink({ task_id: T1, label: 'Late', url: 'https://example.test/late' })],
    ['removeTaskLink', 'deleteTaskLink', (c) => c.removeTaskLink('l-board')],
  ]) {
    it(`${what}: answering after the switch, it leaves no step on the next project's stack`, async () => {
      const orig = holder.adapter[method].bind(holder.adapter)
      let release
      const gate = new Promise(r => { release = r })
      holder.adapter[method] = async (...args) => { await gate; return orig(...args) }
      let writing
      await act(async () => { writing = write(ctx) })
      await run(() => ctx.setActiveProject(P2))
      await waitFor(() => expect(ctx.project.id).toBe(P2))
      await act(async () => { release(); await writing })
      holder.adapter[method] = orig
      expect(ctx.canUndo).toBe(false)
    })
  }
})
