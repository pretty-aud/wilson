/** @vitest-environment jsdom */
// =============================================================================
// reviewerFolders.test.jsx — 0151 (build 6): a reviewer's new or renamed
// asset, scene, shot, level or experience sends no folder write.
//
// The database's rule: folders_insert (0137) asks can_write_project, which a
// reviewer seat does not satisfy, while a reviewer creates and renames the
// five kinds (can_write_production_items, 0150/0151). The provider's two
// folder writers (ensureEntityFolderFor, ensureProjectFoldersFor) asked
// anyway: the thing was saved, the folder insert was refused, and the refusal
// was logged. Pinned here, the REAL provider over the dev fixtures on the
// cloud (adapterMode 'supabase'), the seat read from the project's load as the
// cloud adapter reads it and the company role from usePermissions:
//   · a reviewer adds a level and an asset and renames both: all four are
//     saved, and the adapter is asked for no folder;
//   · a project whose tree is empty, opened by a reviewer: no tree is asked
//     for (the backfill is a folder write too);
//   · CONTROL: a member seat, the same writes: each asks for its folder, and
//     the empty tree is rebuilt;
//   · CONTROL: a company manager holding only a reviewer seat changes the
//     project as a company manager, folders included; and while permissions
//     are still loading the gate answers yes (Session 23).
// Names are made up (Sam; Acme).
// =============================================================================

import { describe, it, expect, vi, afterEach } from 'vitest'
import React from 'react'
import { cleanup, act, waitFor } from '@testing-library/react'
import { mountRabbit } from './mountRabbit'

const holder = vi.hoisted(() => ({
  adapter: null,
  projectId: null,
  seat: 'reviewer',
  emptyTree: false,
  perms: { role: 'user', ready: true, userId: 'u-sam', can: () => false },
}))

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
      getSession: async () => ({ data: { session: { user: { id: 'u-sam', app_metadata: { workspace_id: 'ws-acme' } } } } }),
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
vi.mock('../../../permissions/usePermissions', () => ({ usePermissions: () => holder.perms }))

const { buildDevFixtures } = await import('../../../dev/fixtures/install')
const { PROJECT_ID } = await import('../../../dev/fixtures/data/project')
holder.projectId = PROJECT_ID
const { RabbitProvider, useRabbit } = await import('./RabbitProvider')

let ctx = null
function Probe() { ctx = useRabbit(); return null }

/**
 * The provider over the fixtures, signed in as Sam with `seat` on the project.
 * The load carries the roster, as the cloud adapter's does (F5), and an empty
 * tree when `emptyTree` is set. The two folder writers are spied, still real.
 */
async function open({ seat = 'reviewer', perms = { role: 'user', ready: true }, emptyTree = false } = {}) {
  holder.seat = seat
  holder.emptyTree = emptyTree
  holder.perms = { userId: 'u-sam', can: () => false, ...perms }
  const adapter = buildDevFixtures().rabbitAdapter()
  const load = adapter.loadProject.bind(adapter)
  adapter.loadProject = async (id) => {
    const bundle = await load(id)
    return {
      ...bundle,
      ...(holder.emptyTree ? { folders: [] } : {}),
      projectMembers: [{ project_id: id, user_id: 'u-sam', project_role: holder.seat }],
    }
  }
  adapter.ensureEntityFolder = vi.fn(adapter.ensureEntityFolder.bind(adapter))
  adapter.ensureProjectFolders = vi.fn(adapter.ensureProjectFolders.bind(adapter))
  holder.adapter = adapter
  await mountRabbit(<RabbitProvider><Probe /></RabbitProvider>, { adapter, ctx: () => ctx, until: [
    () => expect(ctx?.project?.id).toBe(PROJECT_ID),
    () => expect(ctx.authUserId).toBe('u-sam'),
    () => expect(ctx.myProjectRole).toBe(seat),
  ] })
  return adapter
}

/** Adds a level and an asset, then renames both; the provider's folder calls are unawaited, so a turn passes after. */
async function addAndRename() {
  let level = null
  let asset = null
  await act(async () => { level = await ctx.addLevel({ name: 'Harbour at night' }) })
  await act(async () => { asset = await ctx.addAsset({ name: 'Storm lantern' }) })
  await act(async () => { await ctx.updateLevel(level.id, { name: 'Harbour at dawn' }) })
  await act(async () => { await ctx.updateAsset(asset.id, { name: 'Storm lantern, lit' }) })
  await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  return { level, asset }
}

const kindsAskedFor = (adapter) => adapter.ensureEntityFolder.mock.calls.map(c => [c[2], c[3]?.name])

afterEach(() => { cleanup(); ctx = null; holder.adapter = null })

describe('a reviewer seat on the cloud (0151): the five kinds are theirs, the folders are not', () => {
  it('adds a level and an asset and renames both: each is saved, and no folder is asked for', async () => {
    const adapter = await open({ seat: 'reviewer' })
    const { level, asset } = await addAndRename()
    expect(ctx.levels.find(l => l.id === level.id)?.name).toBe('Harbour at dawn')
    expect(ctx.assets.find(a => a.id === asset.id)?.name).toBe('Storm lantern, lit')
    expect(adapter.ensureEntityFolder).not.toHaveBeenCalled()
  })

  it('opens a project whose tree is empty: no tree is asked for', async () => {
    const adapter = await open({ seat: 'reviewer', emptyTree: true })
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    expect(ctx.folders).toEqual([])
    expect(adapter.ensureProjectFolders).not.toHaveBeenCalled()
  })

  it('CONTROL: a member seat, the same writes: each asks for its folder', async () => {
    const adapter = await open({ seat: 'member' })
    await addAndRename()
    expect(kindsAskedFor(adapter)).toEqual([
      ['level', 'Harbour at night'],
      ['asset', 'Storm lantern'],
      ['level', 'Harbour at dawn'],
      ['asset', 'Storm lantern, lit'],
    ])
  })

  it('CONTROL: a member opening a project whose tree is empty has it rebuilt', async () => {
    const adapter = await open({ seat: 'member', emptyTree: true })
    await waitFor(() => expect(adapter.ensureProjectFolders).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(ctx.folders.length).toBeGreaterThan(0))
  })

  it('CONTROL: a company manager holding only a reviewer seat changes the project as a company manager, folders included', async () => {
    const adapter = await open({ seat: 'reviewer', perms: { role: 'manager', ready: true } })
    await addAndRename()
    expect(adapter.ensureEntityFolder).toHaveBeenCalledTimes(4)
  })

  it('CONTROL: while permissions are still loading the gate answers yes (the database stays the gate)', async () => {
    const adapter = await open({ seat: 'reviewer', perms: { role: null, ready: false } })
    await addAndRename()
    expect(adapter.ensureEntityFolder).toHaveBeenCalledTimes(4)
  })
})

// Review round 2 (build 6): a failed roster RE-read (a seat changed, the read
// failed) is "not yet read", so the gates are loading; it never reads as a
// project with no team, which since 0151 greys every write.
describe('a failed roster re-read', () => {
  it('leaves the roster unread; CONTROL: before the failure it was read', async () => {
    const adapter = await open({ seat: 'member', perms: { role: 'user', ready: true } })
    expect(ctx.projectRosterReady).toBe(true)
    adapter.listProjectMembers = vi.fn(async () => { throw new Error('503 Service Unavailable') })
    await act(async () => { await ctx.refreshProjectMembers() })
    expect(adapter.listProjectMembers).toHaveBeenCalledTimes(1)
    expect(ctx.projectRosterReady).toBe(false)
  })
})
