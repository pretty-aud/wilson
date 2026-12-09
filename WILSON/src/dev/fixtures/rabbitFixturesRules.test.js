// =============================================================================
// rabbitFixturesRules.test.js — build 6 (0150, 0151): the dev fixtures' fake
// cloud refuses what the database refuses, person by person.
//
// The rules, from the two migrations' headers:
//   · the central rule (can_write_project): on a personal space its owner
//     only; otherwise a company admin or manager, or a manager or member seat.
//     A project with no team is closed to a company user.
//   · the items rule (can_write_production_items): the central rule or a
//     reviewer seat, for creating and changing assets, scenes, shots, levels
//     and experiences (their "Assigned to" too), and for the reviewer's own
//     task (its assignee) and that task's links.
//   · a reviewer never deletes, puts in or takes out of the Trash, or moves to
//     another project any of these; never creates a task or changes its
//     assignee, items or dependencies; never writes phases, key dates, files,
//     folders, the project row or its team.
//   · "Assigned to" names a member of the company (23503), active (23514).
// A refusal is the database's words with its code; a DELETE a rule hides
// reaches no row and says nothing, as the cloud's DELETE says nothing.
// Every refusal is paired with a CONTROL that passes (a member or an admin).
//
// The world is built here on the dataset's own store (createStore), with
// made-up people, so nothing waits on another build's seed: Sam (a company
// user, a reviewer seat), Lee (a company user, a member seat), Kim (a company
// manager, no seat), Dana (a company user, no seat), the dataset's admin; and
// two projects of our own, "Zenith teaser" (no team) and "Acme spot" (Sam a
// reviewer there, Lee a member).
// =============================================================================

import { describe, it, expect } from 'vitest'
import { createStore, applyGameVariant } from './store'
import { createRabbitFixturesAdapter } from './rabbitFixturesAdapter'
import { PROJECT_ID, PHASE_ID } from './data/project'
import { PERMISSIONS, WORKSPACE_ID } from './data/workspace'
import { fid } from './ids'

const SAM = fid('member', 71)
const LEE = fid('member', 72)
const KIM = fid('member', 73)
const DANA = fid('member', 74)
const ADMIN = PERMISSIONS.userId
const TEASER = fid('project', 77) // "Zenith teaser": live, no team
const SPOT = fid('project', 78)   // "Acme spot": Sam a reviewer, Lee a member
const OWN = fid('project', 79)    // Lee's personal space (added by the test that asks)
const MINE = fid('task', 9)       // Sam's own task (its assignee)
const THEIRS = fid('task', 8)     // someone else's task
const WHEN = '2026-12-09T10:00:00.000Z'

function world() {
  const store = createStore()
  applyGameVariant(store) // Salt Hours' levels and experiences
  const person = (user_id, display_name, app_role) => ({
    workspace_id: WORKSPACE_ID, user_id, app_role, display_name, username: display_name.toLowerCase(), is_active: true,
  })
  store.members.push(person(SAM, 'Sam', 'user'), person(LEE, 'Lee', 'user'), person(KIM, 'Kim', 'manager'), person(DANA, 'Dana', 'user'))
  const seat = (project_id, user_id, project_role) => ({ project_id, user_id, workspace_id: WORKSPACE_ID, project_role, project_title: '' })
  store.projectMembers.push(seat(PROJECT_ID, SAM, 'reviewer'), seat(PROJECT_ID, LEE, 'member'), seat(SPOT, SAM, 'reviewer'), seat(SPOT, LEE, 'member'))
  const project = (id, title) => ({ id, workspace_id: WORKSPACE_ID, title, status: 'active', is_private: false, personal_owner_id: null, deleted_at: null })
  store.projects.push(project(TEASER, 'Zenith teaser'), project(SPOT, 'Acme spot'))
  store.tasks.find(t => t.id === MINE).assignee_id = SAM
  const as = (userId, appRole) => createRabbitFixturesAdapter(store, { userId, workspaceId: WORKSPACE_ID, appRole })
  return { store, admin: as(ADMIN, 'admin'), sam: as(SAM, 'user'), lee: as(LEE, 'user'), kim: as(KIM, 'manager'), dana: as(DANA, 'user') }
}

/** What a write answered: null when it passed, else the refusal's code and words. */
const refusal = (p) => Promise.resolve(p).then(() => null, (e) => ({ code: e.code, message: e.message }))
const rls = (table) => ({ code: '42501', message: `[supabase] new row violates row-level security policy for table "${table}"` })
// fn_trash_authz raises with no ERRCODE: P0001.
const TRASH = { code: 'P0001', message: '[supabase] not allowed to soft-delete or restore this row' }
// The cloud adapter's words for an item task_items' rules refuse (TASK_ITEMS_REFUSALS.gate), its code kept.
const ITEMS_GATE = { code: '42501', message: 'You cannot change this task\'s items.' }
const MOVED = { code: '42501', message: '[supabase] Only the managers and members of both projects can move this to another project.' }
const TRASHED = { code: '42501', message: '[supabase] Only the managers and members of this project can put it in the Trash or bring it back.' }
const byId = (list, id) => list.find(r => r.id === id) || null

// The five kinds: a new row of each, and its writer's verbs.
const KINDS = [
  { table: 'assets', upsert: 'upsertAsset', remove: 'deleteAsset', make: (p) => ({ project_id: p, name: 'Rain bar', type: 'prop', status: 'not_started' }) },
  { table: 'scenes', upsert: 'upsertScene', remove: 'deleteScene', make: (p) => ({ project_id: p, name: 'Harbour at night', scene_number: 9 }) },
  { table: 'shots', upsert: 'upsertShot', remove: 'deleteShot', make: (p) => ({ project_id: p, scene_id: null, name: 'Wide on the pier', shot_number: 990 }) },
  { table: 'levels', upsert: 'upsertLevel', remove: 'deleteLevel', make: (p) => ({ project_id: p, name: 'Breakwater', status: 'not_started' }) },
  { table: 'experiences', upsert: 'upsertExperience', remove: 'deleteExperience', make: (p) => ({ project_id: p, name: 'Foghorn walk', status: 'not_started' }) },
]

describe('the five kinds: a reviewer creates and changes them, deletes none', () => {
  it('each kind: Sam (a reviewer seat) creates and renames it; his delete is refused (the Trash) or reaches no row; CONTROL: Lee (a member) deletes it', async () => {
    const { store, sam, lee } = world()
    for (const k of KINDS) {
      const made = await sam[k.upsert](k.make(PROJECT_ID))
      expect(byId(store[k.table], made.id), k.table).toBeTruthy()
      expect(await refusal(sam[k.upsert]({ ...made, name: 'Renamed by Sam' })), k.table).toBeNull()
      expect(byId(store[k.table], made.id).name, k.table).toBe('Renamed by Sam')
      if (k.table === 'assets') {
        expect(await refusal(sam.patchAsset(made.id, { status: 'in_progress' }))).toBeNull()
        expect(await refusal(sam.deleteAsset(made.id))).toEqual(TRASH)
        expect(byId(store.assets, made.id).deleted_at ?? null).toBeNull()
        await lee.deleteAsset(made.id)
        expect(byId(store.assets, made.id).deleted_at).toBeTruthy()
      } else {
        expect(await refusal(sam[k.remove](made.id, PROJECT_ID)), k.table).toBeNull()
        expect(byId(store[k.table], made.id), `${k.table}: Sam's delete reaches no row`).toBeTruthy()
        await lee[k.remove](made.id, PROJECT_ID)
        expect(byId(store[k.table], made.id), `${k.table}: Lee's delete`).toBeNull()
      }
    }
  })

  it('a project with no team: Dana (a company user) and Lee (a member elsewhere) write none of the five; CONTROL: Kim (a company manager) and the admin do', async () => {
    const { store, dana, lee, kim, admin } = world()
    for (const k of KINDS) {
      expect(await refusal(dana[k.upsert](k.make(TEASER))), k.table).toEqual(rls(k.table))
      expect(await refusal(lee[k.upsert](k.make(TEASER))), k.table).toEqual(rls(k.table))
      const made = await kim[k.upsert](k.make(TEASER))
      expect(await refusal(admin[k.upsert]({ ...made, name: 'Renamed by the admin' })), k.table).toBeNull()
      // An upsert of a stored row: the row it would add is checked first.
      expect(await refusal(dana[k.upsert]({ ...made, name: 'Renamed by Dana' })), k.table).toEqual(rls(k.table))
      if (k.table === 'assets') {
        expect(await refusal(dana.patchAsset(made.id, { status: 'final' }))).toEqual(rls('assets'))
        expect(await refusal(dana.deleteAsset(made.id))).toEqual(TRASH)
        expect(await refusal(kim.deleteAsset(made.id))).toBeNull()
      } else {
        await dana[k.remove](made.id, TEASER)
        expect(byId(store[k.table], made.id), `${k.table}: Dana's delete reaches no row`).toBeTruthy()
        await kim[k.remove](made.id, TEASER)
        expect(byId(store[k.table], made.id), `${k.table}: Kim's delete`).toBeNull()
      }
    }
    // Once a company manager seats Dana, the project has a team and she writes there.
    await kim.upsertProjectMember({ project_id: TEASER, user_id: DANA, project_role: 'member' })
    expect(await refusal(dana.upsertScene(KINDS[1].make(TEASER)))).toBeNull()
  })

  it('an upsert carrying a stored row its writer may not change into a project they may: ON CONFLICT\'s check of the stored row refuses it; CONTROL: the admin carries it', async () => {
    const { store, kim, dana, admin } = world()
    await kim.upsertProjectMember({ project_id: TEASER, user_id: DANA, project_role: 'member' })
    const task = await kim.upsertTask({ project_id: TEASER, title: 'Cut the teaser' })
    const using = (table) => ({ code: '42501', message: `[supabase] new row violates row-level security policy (USING expression) for table "${table}"` })
    const scene = byId(store.scenes, fid('scene', 1))
    const link = store.taskLinks.find(l => l.task_id === MINE)
    const dep = byId(store.dependencies, fid('dependency', 3))
    expect(await refusal(dana.upsertScene({ ...scene, project_id: TEASER }))).toEqual(using('scenes'))
    expect(await refusal(dana.upsertTaskLink({ ...link, task_id: task.id }))).toEqual(using('task_links'))
    expect(await refusal(dana.upsertDependency({ ...dep, predecessor_id: task.id }))).toEqual(using('task_dependencies'))
    expect([byId(store.scenes, scene.id).project_id, byId(store.taskLinks, link.id).task_id, byId(store.dependencies, dep.id).predecessor_id])
      .toEqual([PROJECT_ID, MINE, fid('task', 8)])
    expect(await refusal(admin.upsertTaskLink({ ...link, task_id: task.id }))).toBeNull()
    expect(byId(store.taskLinks, link.id).task_id).toBe(task.id)
  })
})

describe('tasks: a reviewer works on their own, and only on its fields', () => {
  it('Sam changes his own task\'s fields and phase; not another person\'s, not a new one, not its assignee; CONTROL: Lee does all four', async () => {
    const { store, sam, lee } = world()
    expect(await refusal(sam.patchTask(MINE, { status: 'in_progress', phase_id: PHASE_ID.prod }))).toBeNull()
    expect(byId(store.tasks, MINE)).toMatchObject({ status: 'in_progress', phase_id: PHASE_ID.prod })
    expect(await refusal(sam.patchTask(THEIRS, { status: 'blocked' }))).toEqual(rls('tasks'))
    expect(byId(store.tasks, THEIRS).status).not.toBe('blocked')
    // Nor takes it by naming himself its assignee: the stored row's rule (USING) is not his.
    expect(await refusal(sam.patchTask(THEIRS, { assignee_id: SAM }))).toEqual(rls('tasks'))
    expect(byId(store.tasks, THEIRS).assignee_id).not.toBe(SAM)
    expect(await refusal(sam.upsertTask({ project_id: PROJECT_ID, title: 'Sam\'s new task' }))).toEqual(rls('tasks'))
    expect(store.tasks.some(t => t.title === 'Sam\'s new task')).toBe(false)
    expect(await refusal(sam.patchTask(MINE, { assignee_id: LEE }))).toEqual(rls('tasks'))
    expect(byId(store.tasks, MINE).assignee_id).toBe(SAM)
    // An upsert (INSERT … ON CONFLICT) first checks the row it would add, against
    // the central rule: the app writes a task's fields by patch.
    expect(await refusal(sam.upsertTask({ ...byId(store.tasks, MINE), status: 'pending_review' }))).toEqual(rls('tasks'))
    // CONTROL
    expect(await refusal(lee.patchTask(THEIRS, { status: 'blocked' }))).toBeNull()
    expect(await refusal(lee.upsertTask({ project_id: PROJECT_ID, title: 'Lee\'s new task' }))).toBeNull()
    expect(await refusal(lee.patchTask(MINE, { assignee_id: LEE }))).toBeNull()
    expect(byId(store.tasks, MINE).assignee_id).toBe(LEE)
    // Handed on, it is no longer Sam's to change.
    expect(await refusal(sam.patchTask(MINE, { status: 'final' }))).toEqual(rls('tasks'))
  })

  it('his own task keeps its items and dependencies: an item added or a column set is refused, a removal reaches no row; CONTROL: Lee changes both', async () => {
    const { store, sam, lee } = world()
    const item = store.taskItems.find(i => i.task_id === MINE)
    expect(item, 'the task has an item').toBeTruthy()
    const scene = fid('scene', 2)
    const add = { task_id: MINE, project_id: PROJECT_ID, entity_type: 'scene', entity_id: scene, position: 0 }
    expect(await refusal(sam.addTaskItem(add))).toEqual(ITEMS_GATE)
    await sam.deleteTaskItem(item.id)
    expect(byId(store.taskItems, item.id)).toBeTruthy()
    // The older apps' columns: a new value would add an item (refused whole);
    // a cleared one would remove it (no row), and the column reads its item again.
    const itemsOfMine = () => store.taskItems.filter(i => i.task_id === MINE).map(i => i.id).sort()
    const kept = itemsOfMine()
    const assetBefore = byId(store.tasks, MINE).asset_id
    expect(await refusal(sam.patchTask(MINE, { scene_id: scene }))).toEqual(rls('task_items'))
    expect(byId(store.tasks, MINE).scene_id ?? null).toBeNull()
    expect(await refusal(sam.patchTask(MINE, { asset_id: null }))).toBeNull()
    expect(byId(store.tasks, MINE).asset_id).toBe(assetBefore)
    expect(itemsOfMine()).toEqual(kept)
    // Dependencies are the predecessor's project's, under the central rule.
    const dep = { predecessor_id: MINE, successor_id: fid('task', 41), kind: 'task' }
    expect(await refusal(sam.upsertDependency(dep))).toEqual(rls('task_dependencies'))
    expect(await refusal(sam.upsertDependency({ predecessor_id: PHASE_ID.dev, successor_id: PHASE_ID.pre, kind: 'phase' }))).toEqual(rls('phase_dependencies'))
    await sam.deleteDependency(fid('dependency', 3))
    expect(byId(store.dependencies, fid('dependency', 3))).toBeTruthy()
    // CONTROL
    expect(await refusal(lee.addTaskItem(add))).toBeNull()
    expect(store.taskItems.some(i => i.task_id === MINE && i.entity_id === scene)).toBe(true)
    await lee.deleteTaskItem(item.id)
    expect(byId(store.taskItems, item.id)).toBeNull()
    expect(await refusal(lee.upsertDependency(dep))).toBeNull()
    await lee.deleteDependency(fid('dependency', 3))
    expect(byId(store.dependencies, fid('dependency', 3))).toBeNull()
  })

  it('the links of his own task: added, relabelled, removed; another person\'s task\'s: refused, or the removal reaches no row; CONTROL: Lee removes it', async () => {
    const { store, sam, lee } = world()
    const made = await sam.upsertTaskLink({ task_id: MINE, label: 'Cut v3', url: 'https://review.example/salt/cut-v3' })
    expect(byId(store.taskLinks, made.id)).toBeTruthy()
    const seeded = store.taskLinks.find(l => l.task_id === MINE)
    expect(await refusal(sam.upsertTaskLink({ ...seeded, label: 'Animatic v3' }))).toBeNull()
    await sam.deleteTaskLink(made.id)
    expect(byId(store.taskLinks, made.id)).toBeNull()
    expect(await refusal(sam.upsertTaskLink({ task_id: THEIRS, label: 'Mine now', url: 'https://review.example/x' }))).toEqual(rls('task_links'))
    const other = store.taskLinks.find(l => l.task_id !== MINE)
    await sam.deleteTaskLink(other.id)
    expect(byId(store.taskLinks, other.id)).toBeTruthy()
    // CONTROL
    await lee.deleteTaskLink(other.id)
    expect(byId(store.taskLinks, other.id)).toBeNull()
  })
})

describe('moving to another project, and the Trash', () => {
  it('Sam moves nothing, even into a project where he is a reviewer too; Lee moves between two projects he writes, not into one with no team; CONTROL: the admin does', async () => {
    const { store, sam, lee, admin } = world()
    const asset = await lee.upsertAsset(KINDS[0].make(PROJECT_ID))
    const scene = await lee.upsertScene(KINDS[1].make(PROJECT_ID))
    expect(await refusal(sam.patchAsset(asset.id, { project_id: SPOT }))).toEqual(MOVED)
    expect(await refusal(sam.upsertScene({ ...scene, project_id: SPOT }))).toEqual(MOVED)
    expect(await refusal(sam.patchTask(MINE, { project_id: SPOT }))).toEqual(MOVED)
    expect([byId(store.assets, asset.id).project_id, byId(store.scenes, scene.id).project_id, byId(store.tasks, MINE).project_id]).toEqual([PROJECT_ID, PROJECT_ID, PROJECT_ID])
    expect(await refusal(lee.patchAsset(asset.id, { project_id: SPOT }))).toBeNull()
    expect(byId(store.assets, asset.id).project_id).toBe(SPOT)
    expect(await refusal(lee.upsertScene({ ...scene, project_id: TEASER }))).toEqual(rls('scenes'))
    expect(await refusal(lee.patchAsset(asset.id, { project_id: TEASER }))).toEqual(MOVED)
    expect(await refusal(admin.patchAsset(asset.id, { project_id: TEASER }))).toBeNull()
    expect(byId(store.assets, asset.id).project_id).toBe(TEASER)
  })

  it('Sam puts nothing in the Trash and brings nothing back, his own task included; CONTROL: Lee does both', async () => {
    const { store, sam, lee } = world()
    const asset = await lee.upsertAsset(KINDS[0].make(PROJECT_ID))
    expect(await refusal(sam.deleteAsset(asset.id))).toEqual(TRASH)
    expect(await refusal(sam.deleteTask(MINE))).toEqual(TRASH)
    // A change of deleted_at by its own UPDATE meets fn_move_and_trash_guard.
    expect(await refusal(sam.patchAsset(asset.id, { deleted_at: WHEN }))).toEqual(TRASHED)
    expect(await refusal(sam.patchTask(MINE, { deleted_at: WHEN }))).toEqual(TRASHED)
    expect([byId(store.assets, asset.id).deleted_at ?? null, byId(store.tasks, MINE).deleted_at ?? null]).toEqual([null, null])
    await lee.deleteAsset(asset.id)
    await lee.deleteTask(MINE)
    expect(await refusal(sam.restoreAsset(asset.id))).toEqual(TRASH)
    expect(await refusal(sam.restoreTask(MINE))).toEqual(TRASH)
    expect(await lee.restoreAsset(asset.id)).toBe(true)
    expect(await lee.restoreTask(MINE)).toBe(true)
  })
})

describe('phases, key dates, files, folders, the project row and its team', () => {
  it('Sam is refused each; CONTROL: Lee (a member seat) writes the first five', async () => {
    const { store, sam, lee } = world()
    // Phases.
    expect(await refusal(sam.upsertPhase({ project_id: PROJECT_ID, name: 'Grade', sort_order: 9 }))).toEqual(rls('phases'))
    expect(await refusal(sam.patchPhase(PHASE_ID.dev, { name: 'Writing' }))).toEqual(rls('phases'))
    expect(await refusal(sam.deletePhase(PHASE_ID.delivery))).toEqual(TRASH)
    expect(await refusal(lee.upsertPhase({ project_id: PROJECT_ID, name: 'Grade', sort_order: 9 }))).toBeNull()
    expect(await refusal(lee.patchPhase(PHASE_ID.dev, { name: 'Writing' }))).toBeNull()
    await lee.deletePhase(PHASE_ID.delivery)
    expect(await refusal(sam.restorePhase(PHASE_ID.delivery))).toEqual(TRASH)
    expect(await lee.restorePhase(PHASE_ID.delivery)).toBe(true)
    // Key dates.
    const lock = fid('milestone', 1)
    expect(await refusal(sam.upsertMilestone({ project_id: PROJECT_ID, name: 'Online', title: 'Online', date: '2026-11-20' }))).toEqual(rls('milestones'))
    expect(await refusal(sam.patchMilestone(lock, { name: 'Lock' }))).toEqual(rls('milestones'))
    expect(await refusal(sam.deleteMilestone(lock, PROJECT_ID))).toEqual(TRASH)
    await sam.destroyMilestone(lock, PROJECT_ID)
    expect(byId(store.milestones, lock)).toBeTruthy()
    expect(await refusal(lee.patchMilestone(lock, { name: 'Lock' }))).toBeNull()
    await lee.deleteMilestone(lock, PROJECT_ID)
    expect(await refusal(sam.restoreMilestone(lock, PROJECT_ID))).toEqual(TRASH)
    expect(await lee.restoreMilestone(lock, PROJECT_ID)).toBe(true)
    const made = await lee.upsertMilestone({ project_id: PROJECT_ID, name: 'Online', title: 'Online', date: '2026-11-20' })
    await lee.destroyMilestone(made.id, PROJECT_ID)
    expect(byId(store.milestones, made.id)).toBeNull()
    // Files.
    const file = store.files.find(f => f.project_id === PROJECT_ID && !f.deleted_at && !f.is_financial && !(f.tags || []).includes('legal'))
    expect(await refusal(sam.updateFile(file.id, { description: 'Sam\'s note' }))).toEqual(rls('files'))
    expect(await refusal(sam.deleteFile(file.id))).toEqual(TRASH)
    expect(await refusal(lee.updateFile(file.id, { description: 'Lee\'s note' }))).toBeNull()
    await lee.deleteFile(file.id)
    expect(await refusal(sam.restoreFile(file.id))).toEqual(TRASH)
    expect(await lee.restoreFile(file.id)).toBe(true)
    // Folders: a new one, a rename, the one-time re-filing and a removal.
    const prop = { id: fid('asset', 990), name: 'Rain bar' }
    expect(await refusal(sam.ensureEntityFolder(PROJECT_ID, null, 'asset', prop))).toEqual(rls('folders'))
    const compass = store.folders.find(f => f.project_id === PROJECT_ID && f.asset_id === fid('asset', 10))
    expect(compass, 'the asset has its folder').toBeTruthy()
    const compassPath = compass.path
    const renamed = { ...byId(store.assets, fid('asset', 10)), name: 'Brass Sextant' }
    expect(await refusal(sam.ensureEntityFolder(PROJECT_ID, null, 'asset', renamed))).toEqual(rls('folders'))
    const refiled = await sam.refileShotFolders(PROJECT_ID, null)
    expect(refiled.moved).toEqual([])
    expect(refiled.left.length).toBeGreaterThan(0)
    expect(refiled.left.every(l => l.reason === rls('folders').message)).toBe(true)
    await sam.deleteFolder(compass.id)
    expect(byId(store.folders, compass.id)).toBeTruthy()
    expect(byId(store.folders, compass.id).path).toBe(compassPath)
    expect(await refusal(lee.ensureEntityFolder(PROJECT_ID, null, 'asset', prop))).toBeNull()
    expect((await lee.ensureEntityFolder(PROJECT_ID, null, 'asset', renamed)).path).not.toBe(compassPath)
    expect((await lee.refileShotFolders(PROJECT_ID, null)).moved.length).toBe(refiled.left.length)
    await lee.deleteFolder(compass.id)
    expect(byId(store.folders, compass.id)).toBeNull()
    // The project row.
    expect(await refusal(sam.updateProject(PROJECT_ID, { description: 'Sam wrote this' }))).toEqual(rls('projects'))
    expect(await refusal(sam.deleteProject(PROJECT_ID))).toEqual(TRASH)
    expect(await refusal(lee.updateProject(PROJECT_ID, { description: 'Lee wrote this' }))).toBeNull()
  })

  it('the team is a project manager\'s or a company admin\'s or manager\'s: Sam and Lee are refused, a removal of theirs reaches no row; CONTROL: the admin and Kim', async () => {
    const { store, sam, lee, admin, kim } = world()
    const seatOf = (projectId, userId) => store.projectMembers.find(m => m.project_id === projectId && m.user_id === userId) || null
    expect(await refusal(sam.upsertProjectMember({ project_id: PROJECT_ID, user_id: DANA, project_role: 'member' }))).toEqual(rls('project_members'))
    expect(await refusal(lee.upsertProjectMember({ project_id: PROJECT_ID, user_id: DANA, project_role: 'member' }))).toEqual(rls('project_members'))
    expect(await refusal(sam.updateProjectMemberTitle(PROJECT_ID, SAM, 'Script supervisor'))).toEqual(rls('project_members'))
    await sam.removeProjectMember(PROJECT_ID, LEE)
    await lee.removeProjectMember(PROJECT_ID, SAM)
    expect([seatOf(PROJECT_ID, LEE)?.project_role, seatOf(PROJECT_ID, SAM)?.project_role]).toEqual(['member', 'reviewer'])
    expect(await refusal(admin.upsertProjectMember({ project_id: PROJECT_ID, user_id: DANA, project_role: 'member' }))).toBeNull()
    expect(await refusal(admin.updateProjectMemberTitle(PROJECT_ID, SAM, 'Script supervisor'))).toBeNull()
    await kim.removeProjectMember(PROJECT_ID, DANA)
    expect(seatOf(PROJECT_ID, DANA)).toBeNull()
    // A company admin's or manager's write of the project row, on a project with no team.
    expect(await refusal(kim.updateProject(TEASER, { description: 'Kim wrote this' }))).toBeNull()
  })
})

describe('a personal space, and a company user with a manager seat', () => {
  it('a personal space is its owner\'s alone: Lee writes in his; the admin does not, nor a reviewer seat on it, and nobody manages its team', async () => {
    const { store, lee, admin, sam } = world()
    // Lee's space as ensure_personal_space makes it: private, his one seat.
    store.projects.push({ id: OWN, workspace_id: WORKSPACE_ID, title: 'Personal space', status: 'active', is_private: true, personal_owner_id: LEE, deleted_at: null })
    store.projectMembers.push({ project_id: OWN, user_id: LEE, workspace_id: WORKSPACE_ID, project_role: 'manager' })
    // 0110 keeps one seat on a personal space; this one is here only to ask
    // the items rule's personal arm, which answers as the central rule.
    store.projectMembers.push({ project_id: OWN, user_id: SAM, workspace_id: WORKSPACE_ID, project_role: 'reviewer' })
    expect(await refusal(lee.upsertAsset(KINDS[0].make(OWN)))).toBeNull()
    expect(await refusal(lee.upsertPhase({ project_id: OWN, name: 'Sketches', sort_order: 0 }))).toBeNull()
    expect(await refusal(admin.upsertAsset(KINDS[0].make(OWN)))).toEqual(rls('assets'))
    expect(await refusal(admin.upsertPhase({ project_id: OWN, name: 'Sketches', sort_order: 1 }))).toEqual(rls('phases'))
    expect(await refusal(sam.upsertScene(KINDS[1].make(OWN)))).toEqual(rls('scenes'))
    for (const someone of [lee, admin]) {
      expect(await refusal(someone.upsertProjectMember({ project_id: OWN, user_id: DANA, project_role: 'member' }))).toEqual(rls('project_members'))
    }
  })

  it('Dana (a company user) with a manager seat writes that project and manages its team; CONTROL: where she holds no seat she is refused both', async () => {
    const { store, dana } = world()
    store.projectMembers.push({ project_id: SPOT, user_id: DANA, workspace_id: WORKSPACE_ID, project_role: 'manager' })
    expect(await refusal(dana.upsertPhase({ project_id: SPOT, name: 'Shoot', sort_order: 0 }))).toBeNull()
    expect(await refusal(dana.upsertProjectMember({ project_id: SPOT, user_id: KIM, project_role: 'member' }))).toBeNull()
    expect(store.projectMembers.some(m => m.project_id === SPOT && m.user_id === KIM)).toBe(true)
    expect(await refusal(dana.upsertPhase({ project_id: PROJECT_ID, name: 'Shoot', sort_order: 9 }))).toEqual(rls('phases'))
    expect(await refusal(dana.upsertProjectMember({ project_id: PROJECT_ID, user_id: KIM, project_role: 'member' }))).toEqual(rls('project_members'))
  })
})

describe('"Assigned to" (0150): a member of the company, active', () => {
  it('Sam assigns and clears (the items rule); a non-member is the key\'s 23503, an inactive member the guard\'s 23514; Dana (no seat) is refused by the rule first', async () => {
    const { store, sam, lee, dana } = world()
    const asset = fid('asset', 6)
    expect(await refusal(sam.patchAsset(asset, { assignee_id: LEE }))).toBeNull()
    expect(byId(store.assets, asset).assignee_id).toBe(LEE)
    const scene = byId(store.scenes, fid('scene', 2))
    expect(await refusal(sam.upsertScene({ ...scene, assignee_id: fid('member', 99) })))
      .toEqual({ code: '23503', message: '[supabase] insert or update on table "scenes" violates foreign key constraint "scenes_assignee_member_fkey"' })
    store.members.find(m => m.user_id === DANA).is_active = false
    expect(await refusal(lee.patchAsset(asset, { assignee_id: DANA })))
      .toEqual({ code: '23514', message: '[supabase] That person is no longer in this company.' })
    expect(byId(store.assets, asset).assignee_id).toBe(LEE)
    expect(await refusal(dana.patchAsset(asset, { assignee_id: KIM }))).toEqual(rls('assets'))
    // CONTROL: an active member, and no one.
    expect(await refusal(lee.patchAsset(asset, { assignee_id: KIM }))).toBeNull()
    expect(await refusal(sam.patchAsset(asset, { assignee_id: null }))).toBeNull()
    expect(byId(store.assets, asset).assignee_id).toBeNull()
  })
})

describe('the admins\' list of projects with no team (0150 §6)', () => {
  it('the admin is given the live project with no team, not a staffed one or a personal space; anyone else is refused (42501)', async () => {
    const { admin, kim, sam, dana } = world()
    expect((await admin.listProjectsWithoutTeam()).map(p => p.title)).toEqual(['Zenith teaser'])
    expect(await refusal(dana.deleteProject(TEASER))).toEqual(TRASH)
    await admin.deleteProject(TEASER)
    expect(await admin.listProjectsWithoutTeam()).toEqual([])
    expect(await refusal(dana.restoreProject(TEASER))).toEqual(TRASH)
    expect(await admin.restoreProject(TEASER)).toBe(true)
    expect((await admin.listProjectsWithoutTeam()).map(p => p.id)).toEqual([TEASER])
    for (const someone of [kim, sam]) expect((await refusal(someone.listProjectsWithoutTeam()))?.code).toBe('42501')
  })
})
