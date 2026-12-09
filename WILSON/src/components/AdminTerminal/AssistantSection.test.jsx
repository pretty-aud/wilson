/** @vitest-environment jsdom */
// =============================================================================
// AssistantSection.test.jsx — the Admin terminal's Assistant section, MOUNTED.
//
// The database calls are faked at assistantSettingsApi (its own rules are
// pinned in src/cloud/assistantSettingsApi.test.js) and Slack at
// slackSettingsApi. What is pinned here: nothing is read before the section is
// opened; a non-admin never sees the section and causes no request for it;
// every switch starts off and says what it means; a refused change puts the
// old value back and says why; each card has its loading, empty and error
// states in words; usage is added up by surface and by person.
// =============================================================================

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'

vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../../tools/rabbit_v0.1.0/state/RabbitProvider', () => ({ useRabbit: () => ({}) }))
// The company notes page itself is the notes folder's (its own tests): here,
// only when the section draws it.
const companyNotesDrawn = vi.hoisted(() => ({ count: 0 }))
vi.mock('../../pipeline/notes/CompanyNotes', () => ({
  CompanyNotes: () => { companyNotesDrawn.count++; return <p>The company page</p> },
}))

const perms = vi.hoisted(() => ({ current: { ready: true, role: 'admin', workspaceId: 'w-1' } }))
vi.mock('../../permissions', () => ({ usePermissions: () => perms.current }))
const MEMBERS = [
  { user_id: 'u-sam', display_name: 'Sam', username: 'sam', app_role: 'admin', is_active: true },
  { user_id: 'u-lee', display_name: 'Lee', username: 'lee', app_role: 'user', is_active: true },
]
vi.mock('../TeamMembers/useWorkspaceMembers', () => ({
  useWorkspaceMembers: () => ({
    members: MEMBERS, workspaceId: 'w-1', userId: 'u-sam', ready: true, loading: false, error: null,
    clearError: () => {}, reload: () => {}, setRole: async () => {}, updateMember: async () => {}, injectMember: () => {},
  }),
  isOwnAvatarUrl: () => false,
}))
vi.mock('../../cloud/adminApi', () => ({
  adminUserSecurity: async () => ({ ok: false, status: 403, data: {} }),
}))

const api = vi.hoisted(() => ({
  load: null, save: null, usage: null,
}))
vi.mock('../../cloud/assistantSettingsApi', async (orig) => {
  const real = await orig()
  return {
    ...real,
    loadAssistantSettings: (...a) => api.load(...a),
    saveAssistantSettings: (...a) => api.save(...a),
    loadAssistantUsage: (...a) => api.usage(...a),
  }
})
const slack = vi.hoisted(() => ({ calls: 0 }))
vi.mock('../../cloud/slackSettingsApi', () => {
  const answer = async () => { slack.calls += 1; return { ok: true, data: { state: 'not_connected' } } }
  return { slackStatus: answer, slackSaveSecrets: answer, slackTest: answer, slackEnable: answer, slackSync: answer, slackChannels: answer, slackSetLeadsChannel: answer, SLACK_REASONS: {} }
})

const { DEFAULT_SETTINGS } = await import('../../cloud/assistantSettingsApi')
const { default: AssistantSection, ASSISTANT_SWITCHES } = await import('./AssistantSection.jsx')
const { default: AdminTerminalPage } = await import('./AdminTerminalPage.jsx')

const wm = { members: MEMBERS }
const today = new Date().toISOString()

beforeEach(() => {
  api.load = vi.fn(async () => ({ ok: true, settings: { ...DEFAULT_SETTINGS } }))
  api.save = vi.fn(async (_w, patch) => ({ ok: true, settings: { ...DEFAULT_SETTINGS, ...patch } }))
  api.usage = vi.fn(async () => ({ ok: true, rows: [], capped: false }))
  slack.calls = 0
  perms.current = { ready: true, role: 'admin', workspaceId: 'w-1' }
})
afterEach(cleanup)

const switchNamed = (name) => screen.getByRole('switch', { name })

describe('who sees the section', () => {
  it('🚨 a non-admin never sees the section and causes no request for it', async () => {
    for (const role of ['manager', 'user', 'reviewer']) {
      perms.current = { ready: true, role, workspaceId: 'w-1' }
      render(<AdminTerminalPage />)
      expect(screen.queryByRole('button', { name: 'Assistant' })).toBeNull()
      expect(screen.getByText('Admins only')).toBeTruthy()
      cleanup()
    }
    await new Promise((r) => setTimeout(r, 20))
    expect(api.load).not.toHaveBeenCalled()
    expect(api.usage).not.toHaveBeenCalled()
    expect(api.save).not.toHaveBeenCalled()
    expect(slack.calls).toBe(0)
  })

  it('an admin finds it in the company group, and it reads only once opened', async () => {
    render(<AdminTerminalPage />)
    const item = await screen.findByRole('button', { name: 'Assistant' })
    // The sections' chunk has loaded and the (hidden) Assistant section is drawn: still nothing read.
    await screen.findByText('Switches', {}, { timeout: 8000 })
    await new Promise((r) => setTimeout(r, 20))
    expect(api.load).not.toHaveBeenCalled()
    expect(slack.calls).toBe(0)
    fireEvent.click(item)
    await waitFor(() => expect(api.load).toHaveBeenCalledWith('w-1'))
    expect(api.usage).toHaveBeenCalledTimes(1)
    expect(slack.calls).toBeGreaterThan(0)
    expect(item.getAttribute('data-active')).toBe('true')
  })
})

describe('a change made elsewhere', () => {
  it('🚨 coming back into view reads again, without the grey rows, and shows the new number', async () => {
    const { rerender } = render(<AssistantSection isActive workspaceId="w-1" wm={wm} />)
    await screen.findByLabelText('Quiet after')
    expect(api.load).toHaveBeenCalledTimes(1)
    rerender(<AssistantSection isActive={false} workspaceId="w-1" wm={wm} />)
    // Changed from the Pipeline meanwhile.
    api.load = vi.fn(async () => ({ ok: true, settings: { ...DEFAULT_SETTINGS, quiet_days: 30 } }))
    rerender(<AssistantSection isActive workspaceId="w-1" wm={wm} />)
    await waitFor(() => expect(screen.getByLabelText('Quiet after').value).toBe('30'))
    expect(api.load).toHaveBeenCalledTimes(1)
  })

  it('🚨 the window coming back into focus reads again', async () => {
    render(<AssistantSection isActive workspaceId="w-1" wm={wm} />)
    await screen.findByLabelText('Quiet after')
    api.load = vi.fn(async () => ({ ok: true, settings: { ...DEFAULT_SETTINGS, quiet_days: 7 } }))
    window.dispatchEvent(new Event('focus'))
    await waitFor(() => expect(screen.getByLabelText('Quiet after').value).toBe('7'))
  })

  it('🚨 after such a read, the old number can be chosen and is saved', async () => {
    render(<AssistantSection isActive workspaceId="w-1" wm={wm} />)
    await screen.findByLabelText('Quiet after')
    api.load = vi.fn(async () => ({ ok: true, settings: { ...DEFAULT_SETTINGS, quiet_days: 30 } }))
    window.dispatchEvent(new Event('focus'))
    await waitFor(() => expect(screen.getByLabelText('Quiet after').value).toBe('30'))
    fireEvent.change(screen.getByLabelText('Quiet after'), { target: { value: '14' } })
    await waitFor(() => expect(api.save).toHaveBeenCalledWith('w-1', { quiet_days: 14 }))
  })
})

describe('the switches', () => {
  it('every switch starts off and says, in one sentence, what turning it on means', async () => {
    render(<AssistantSection isActive workspaceId="w-1" wm={wm} />)
    await screen.findByRole('switch', { name: 'The assistant' })
    for (const sw of ASSISTANT_SWITCHES) {
      expect(switchNamed(sw.label).getAttribute('aria-checked')).toBe('false')
      expect(screen.getByText(sw.means)).toBeTruthy()
    }
  })

  it('turning one on saves that field only, and says who turned the assistant on', async () => {
    api.save = vi.fn(async (_w, patch) => ({ ok: true, settings: { ...DEFAULT_SETTINGS, ...patch, assistant_on_by: 'u-sam', assistant_on_at: today } }))
    render(<AssistantSection isActive workspaceId="w-1" wm={wm} />)
    fireEvent.click(await screen.findByRole('switch', { name: 'The assistant' }))
    expect(api.save).toHaveBeenCalledWith('w-1', { assistant_on: true })
    expect(await screen.findByText(/Last switched on by Sam on/)).toBeTruthy()
    expect(switchNamed('The assistant').getAttribute('aria-checked')).toBe('true')
  })

  it('🚨 a refused change puts the old value back and says why', async () => {
    let answer
    api.save = vi.fn(() => new Promise((r) => { answer = r }))
    render(<AssistantSection isActive workspaceId="w-1" wm={wm} />)
    fireEvent.click(await screen.findByRole('switch', { name: 'Money' }))
    // Shown at once, before the database answers ...
    await waitFor(() => expect(switchNamed('Money').getAttribute('aria-checked')).toBe('true'))
    answer({ ok: false, words: 'This change needs a fresh sign-in with your authenticator code. Sign out and back in, then try again.' })
    // ... and put back when it refuses.
    expect(await screen.findByText(/fresh sign-in with your authenticator code/)).toBeTruthy()
    await waitFor(() => expect(switchNamed('Money').getAttribute('aria-checked')).toBe('false'))
  })

  it('🚨 a refused quiet-days change puts the old number back', async () => {
    api.load = vi.fn(async () => ({ ok: true, settings: { ...DEFAULT_SETTINGS, quiet_days: 14 } }))
    api.save = vi.fn(async () => ({ ok: false, words: 'Only an admin of this company can change the assistant’s settings.' }))
    render(<AssistantSection isActive workspaceId="w-1" wm={wm} />)
    const pick = await screen.findByLabelText('Quiet after')
    fireEvent.change(pick, { target: { value: '30' } })
    expect(api.save).toHaveBeenCalledWith('w-1', { quiet_days: 30 })
    expect(await screen.findByText(/Only an admin of this company/)).toBeTruthy()
    await waitFor(() => expect(screen.getByLabelText('Quiet after').value).toBe('14'))
  })
})

describe('each card says what it is doing', () => {
  it('grey rows while the settings load', () => {
    api.load = vi.fn(() => new Promise(() => {}))
    render(<AssistantSection isActive workspaceId="w-1" wm={wm} />)
    expect(screen.getAllByRole('status', { name: 'Loading' }).length).toBeGreaterThan(0)
  })

  it('a failed read says so with Try again, which reads again', async () => {
    api.load = vi.fn(async () => ({ ok: false, words: 'The assistant’s settings are not on this server yet.' }))
    render(<AssistantSection isActive workspaceId="w-1" wm={wm} />)
    const banners = await screen.findAllByText('The assistant’s settings are not on this server yet.')
    expect(banners.length).toBeGreaterThan(0)
    api.load = vi.fn(async () => ({ ok: true, settings: { ...DEFAULT_SETTINGS } }))
    fireEvent.click(screen.getAllByRole('button', { name: /Try again/ })[0])
    expect(await screen.findByRole('switch', { name: 'The assistant' })).toBeTruthy()
  })

  it('a brief switched on with no time zone says to choose one (and only then)', async () => {
    api.load = vi.fn(async () => ({ ok: true, settings: { ...DEFAULT_SETTINGS, brief_daily: true, brief_timezone: null } }))
    const { unmount } = render(<AssistantSection isActive workspaceId="w-1" wm={wm} />)
    expect(await screen.findByText('Choose a time zone: no brief is made without one.')).toBeTruthy()
    unmount()
    api.load = vi.fn(async () => ({ ok: true, settings: { ...DEFAULT_SETTINGS, brief_daily: true, brief_timezone: 'Europe/London' } }))
    const second = render(<AssistantSection isActive workspaceId="w-1" wm={wm} />)
    expect(await screen.findByLabelText('Hour')).toBeTruthy()
    expect(screen.queryByText(/Choose a time zone/)).toBeNull()
    second.unmount()
    api.load = vi.fn(async () => ({ ok: true, settings: { ...DEFAULT_SETTINGS } }))
    render(<AssistantSection isActive workspaceId="w-1" wm={wm} />)
    expect(await screen.findByLabelText('Hour')).toBeTruthy()
    expect(screen.queryByText(/Choose a time zone/)).toBeNull()
  })

  it('briefs and memory keep their defaults and say the timer comes later', async () => {
    render(<AssistantSection isActive workspaceId="w-1" wm={wm} />)
    expect((await screen.findByLabelText('Hour')).value).toBe('8')
    expect(screen.getByLabelText('Day of the weekly brief').value).toBe('1')
    expect(screen.getByLabelText('Projects').value).toBe('off')
    expect(screen.getAllByText(/until the timer that acts on them arrives in a later update/)).toHaveLength(2)
    fireEvent.change(screen.getByLabelText('Projects'), { target: { value: 'weekly' } })
    expect(api.save).toHaveBeenCalledWith('w-1', { memory_projects: 'weekly' })
  })

  it('usage with nothing yet says "No requests yet." and "No limit is set."', async () => {
    render(<AssistantSection isActive workspaceId="w-1" wm={wm} />)
    expect(await screen.findByText('No requests yet.')).toBeTruthy()
    expect(screen.getByText(/No limit is set\./)).toBeTruthy()
    expect(screen.getByText('The assistant’s models are set in Models.')).toBeTruthy()
  })

  it('usage is added up by surface and by person, with no money estimate', async () => {
    const at = new Date().toISOString()
    api.usage = vi.fn(async () => ({
      ok: true, capped: false, rows: [
        { actor_user_id: 'u-sam', created_at: at, tool: 'assistant.app', input_tokens: 1200, output_tokens: 300 },
        { actor_user_id: 'u-lee', created_at: at, tool: 'assistant.slack', input_tokens: 100, output_tokens: 50 },
        { actor_user_id: 'u-sam', created_at: at, tool: 'assistant.slack', input_tokens: 10, output_tokens: 5 },
      ],
    }))
    render(<AssistantSection isActive workspaceId="w-1" wm={wm} />)
    const usage = (await screen.findAllByText('Tokens in'))[0].closest('.ui-card')
    expect(within(usage).getByText('1,310')).toBeTruthy()
    const rowOf = (label) => within(usage).getByText(label).closest('tr').textContent
    expect(rowOf('Slack')).toBe('Slack2110' + '55')
    expect(rowOf('Sam')).toBe('Sam21,210305')
    expect(rowOf('Lee')).toBe('Lee110050')
    expect(usage.textContent).not.toMatch(/[$€£]|cost|price/i)
  })

  it('a failed usage read says so with Try again', async () => {
    api.usage = vi.fn(async () => ({ ok: false, words: 'The assistant’s usage could not be read.' }))
    render(<AssistantSection isActive workspaceId="w-1" wm={wm} />)
    expect(await screen.findByText('The assistant’s usage could not be read.')).toBeTruthy()
  })

  it('opens the company notes page on the section\'s first opening, not before, and keeps it', async () => {
    companyNotesDrawn.count = 0
    const view = render(<AssistantSection isActive={false} workspaceId="w-1" wm={wm} />)
    await new Promise((r) => setTimeout(r, 30))
    expect(companyNotesDrawn.count).toBe(0)
    view.rerender(<AssistantSection isActive workspaceId="w-1" wm={wm} />)
    expect(await screen.findByText('The company page')).toBeTruthy()
    view.rerender(<AssistantSection isActive={false} workspaceId="w-1" wm={wm} />)
    expect(screen.getByText('The company page')).toBeTruthy()
  })

  it('carries the company notes page in its card (the Notes update mounted it)', async () => {
    render(<AssistantSection isActive workspaceId="w-1" wm={wm} />)
    expect(await screen.findByText('The assistant reads this in every conversation and keeps it current.')).toBeTruthy()
    expect(screen.queryByText('The company notes page arrives with the Notes update.')).toBeNull()
  })
})
