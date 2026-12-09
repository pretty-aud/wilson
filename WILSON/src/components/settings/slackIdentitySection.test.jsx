/** @vitest-environment jsdom */
// =============================================================================
// slackIdentitySection.test.jsx — a person's own Slack account, proposed by an
// email match and confirmed once by that person. The two database functions
// are faked at the supabase client; slackSettingsApi's own wording is used.
// =============================================================================

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

const db = vi.hoisted(() => ({ calls: [], mine: null, answer: null }))
vi.mock('../../cloud/auth/supabaseClient', () => ({
  supabase: {
    rpc: async (fn, args) => {
      db.calls.push([fn, args])
      return fn === 'slack_identity_mine' ? db.mine() : db.answer(args)
    },
  },
}))
const perms = vi.hoisted(() => ({ current: { ready: true, userId: 'u-lee', role: 'user' } }))
vi.mock('../../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))

const { default: SlackIdentitySection } = await import('./SlackIdentitySection.jsx')

const WAITING = { slack_user_id: 'U0ACME0LEE', team_name: 'Acme Studio', state: 'waiting', proposed_at: '2026-12-09T10:00:00Z' }

beforeEach(() => {
  db.calls.length = 0
  db.mine = async () => ({ data: [WAITING], error: null })
  db.answer = async () => ({ data: 'linked', error: null })
  perms.current = { ready: true, userId: 'u-lee', role: 'user' }
})
afterEach(cleanup)

describe('SlackIdentitySection', () => {
  it('shows nothing when there is no proposal', async () => {
    db.mine = async () => ({ data: [], error: null })
    const { container } = render(<SlackIdentitySection />)
    await waitFor(() => expect(db.calls).toHaveLength(1))
    expect(container.innerHTML).toBe('')
  })

  it('shows nothing, and asks nothing, with no one signed in', async () => {
    perms.current = { ready: true, userId: null, role: null }
    const { container } = render(<SlackIdentitySection />)
    await new Promise((r) => setTimeout(r, 10))
    expect(container.innerHTML).toBe('')
    expect(db.calls).toEqual([])
  })

  it('shows nothing on a server without Slack yet', async () => {
    db.mine = async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } })
    const { container } = render(<SlackIdentitySection />)
    await waitFor(() => expect(db.calls).toHaveLength(1))
    expect(container.innerHTML).toBe('')
  })

  it('a waiting proposal is shown to a basic user, and "Yes, it is mine" confirms only their own', async () => {
    render(<SlackIdentitySection />)
    expect(await screen.findByText(/Your Slack account in Acme Studio was matched to you by your email\. Is it yours\?/)).toBeTruthy()
    db.mine = async () => ({ data: [{ ...WAITING, state: 'linked' }], error: null })
    fireEvent.click(screen.getByRole('button', { name: 'Yes, it is mine' }))
    expect(await screen.findByText(/Linked\. WILSON now acts for you in Slack/)).toBeTruthy()
    expect(db.calls[1]).toEqual(['slack_identity_answer', { p_slack_user_id: 'U0ACME0LEE', p_yes: true }])
  })

  it('"No" declines', async () => {
    db.answer = async () => ({ data: 'declined', error: null })
    render(<SlackIdentitySection />)
    fireEvent.click(await screen.findByRole('button', { name: /^No, the Slack account in Acme Studio/ }))
    expect(await screen.findByText(/Removed\./)).toBeTruthy()
    expect(db.calls[1][1]).toEqual({ p_slack_user_id: 'U0ACME0LEE', p_yes: false })
  })

  it('a refusal is said in words, never the raw error', async () => {
    db.answer = async () => ({ data: null, error: { code: '42501', message: 'permission denied for function slack_identity_answer' } })
    const { container } = render(<SlackIdentitySection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, it is mine' }))
    expect(await screen.findByText('Only you can answer for your own Slack account, while you are an active member.')).toBeTruthy()
    expect(container.textContent).not.toMatch(/permission denied/)
  })

  it('a proposal that is gone is said in words', async () => {
    db.answer = async () => ({ data: 'not_found', error: null })
    render(<SlackIdentitySection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, it is mine' }))
    expect(await screen.findByText(/That proposal is no longer there/)).toBeTruthy()
  })
})
