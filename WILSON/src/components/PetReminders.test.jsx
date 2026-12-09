/** @vitest-environment jsdom */
// =============================================================================
// PetReminders.test.jsx: the pet shows the signed-in person's own reminders
// that are due and not done, with Done, through the Overview's own reads.
// No Slack is involved. Each guard has a control.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))

import PetReminders, { dueForPet } from './PetReminders'

afterEach(cleanup)

const NOW = Date.parse('2026-12-09T12:00:00Z')
const ROWS = [
  { id: 'r1', body: 'Call Acme', due_at: '2026-12-09T11:00:00Z', done_at: null },
  { id: 'r2', body: 'Later for Zenith', due_at: '2026-12-09T13:00:00Z', done_at: null },
  { id: 'r3', body: 'Done already', due_at: '2026-12-09T10:00:00Z', done_at: '2026-12-09T10:30:00Z' },
  { id: 'r4', body: 'Sent by Slack', due_at: '2026-12-09T10:00:00Z', done_at: null, sent_at: '2026-12-09T10:00:05Z' },
]

function fakeReads(rows = ROWS) {
  return {
    myOpenReminders: vi.fn(async () => rows),
    setReminderDone: vi.fn(async (id, at) => ({ id, done_at: at })),
  }
}

describe('which reminders the pet shows', () => {
  it('due by now, not done, not sent', () => {
    expect(dueForPet(ROWS, NOW).map((r) => r.id)).toEqual(['r1'])
  })
  it('control: one minute earlier, nothing is due', () => {
    expect(dueForPet(ROWS, Date.parse('2026-12-09T10:59:00Z'))).toEqual([])
  })
  it('a row with no readable due time is never shown', () => {
    expect(dueForPet([{ id: 'x', body: 'x', due_at: 'soon' }], NOW)).toEqual([])
  })
})

describe('the pet\'s reminders', () => {
  it('shows a due one and Done marks it done with the person\'s own read', async () => {
    const reads = fakeReads()
    render(<PetReminders enabled reads={reads} now={() => NOW} />)
    expect(await screen.findByText('Call Acme')).toBeTruthy()
    expect(screen.queryByText('Later for Zenith')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(reads.setReminderDone).toHaveBeenCalledWith('r1', new Date(NOW).toISOString()))
    await waitFor(() => expect(screen.queryByText('Call Acme')).toBeNull())
  })

  it('a refused Done says so and keeps the reminder', async () => {
    const reads = fakeReads()
    reads.setReminderDone = vi.fn(async () => { throw new Error('The reminder could not be changed: it is gone, or it is not yours.') })
    render(<PetReminders enabled reads={reads} now={() => NOW} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Done' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByText('Call Acme')).toBeTruthy()
  })

  it('switched off (signed out, the egg): nothing is read, nothing shown', async () => {
    const reads = fakeReads()
    const { container } = render(<PetReminders enabled={false} reads={reads} now={() => NOW} />)
    expect(container.innerHTML).toBe('')
    expect(reads.myOpenReminders).not.toHaveBeenCalled()
  })

  it('a server without reminders yet: nothing is shown, nothing breaks', async () => {
    const reads = fakeReads()
    reads.myOpenReminders = vi.fn(async () => { throw new Error('Your reminders is not on this server yet.') })
    const { container } = render(<PetReminders enabled reads={reads} now={() => NOW} />)
    await waitFor(() => expect(reads.myOpenReminders).toHaveBeenCalled())
    expect(container.innerHTML).toBe('')
  })

  it('it uses the Overview\'s reads, not a second copy, and the pet mounts it', () => {
    const src = readFileSync(join(__dirname, 'PetReminders.jsx'), 'utf8')
    expect(src).toMatch(/import\('\.\.\/pipeline\/overview\/overviewReads'\)/)
    expect(src).not.toMatch(/\.from\('reminders'\)/)
    const pet = readFileSync(join(__dirname, 'PetCompanion.jsx'), 'utf8')
    expect(pet).toMatch(/<PetReminders enabled=\{!isEgg && !aiUnavailable\}/)
  })
})
