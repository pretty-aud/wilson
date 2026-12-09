/** @vitest-environment jsdom */
// =============================================================================
// AssistantSlackCards.test.jsx — the Slack and Leads channel cards, MOUNTED,
// against a fake `slack-settings` function that answers as the Slack contract
// says and records every call (no Slack exists; nothing here reaches a
// network), and a fake `slack_channels` read.
//
// 🚨 The secrets: a bot token and a signing secret typed into the card are sent
// once, to `slack-settings` only, are not in the card after saving (not in a
// field, not in the page), are never logged, and are never rendered again.
// =============================================================================

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

const CHANNELS = [
  { slack_channel_id: 'C1', name: 'acme-leads', is_private: false },
  { slack_channel_id: 'C2', name: 'zenith-bids', is_private: true },
]
const db = vi.hoisted(() => ({ channels: null, reads: 0 }))
vi.mock('../../cloud/auth/supabaseClient', () => ({
  supabase: {
    from: () => ({
      select: () => ({ order: async () => { db.reads += 1; return db.channels } }),
    }),
  },
}))

const fake = vi.hoisted(() => ({ calls: [], answers: {} }))
vi.mock('../../cloud/edgeFunctions', () => ({
  callEdgeFunction: async (name, body) => {
    fake.calls.push({ name, body: JSON.parse(JSON.stringify(body)) })
    const a = fake.answers[body.action] ?? { ok: true, status: 200, data: { ok: true } }
    return typeof a === 'function' ? a(body) : a
  },
}))

const { default: AssistantSlackCards, slackStatusLine } = await import('./AssistantSlackCards.jsx')

const TOKEN = 'xoxb-FAKE-TOKEN-1111-made-up'
const SECRET = 'fakesigningsecret2222madeup'

const refusal = (status, error, detail) => ({ ok: false, status, code: error, data: { error, ...(detail ? { detail } : {}) }, words: null })
const status = (over = {}) => ({
  ok: true, status: 200,
  data: {
    ok: true, state: 'connected', enabled: false, live: false, cryptoConfigured: true, teamName: 'Acme Studio',
    tokenHint: 'a1b2', signingSecretHint: '9f2c', lastDeliveryAt: '2026-12-09T09:04:00Z', lastRefusedAt: null,
    refusedCount: 0, lastError: null, syncedAt: null,
    leads: { channelId: 'C1', name: 'acme-leads', open: null, notAdmins: null, checkedAt: null },
    eventsUrl: 'https://example.invalid/functions/v1/slack-events', manifest: { name: 'WILSON' }, manifestUrl: 'https://example.invalid/new-app',
    ...over,
  },
})
const notConnected = () => status({ state: 'not_connected', teamName: null, tokenHint: null, signingSecretHint: null, lastDeliveryAt: null, leads: null })

beforeEach(() => {
  fake.calls.length = 0
  fake.answers = { status: notConnected() }
  db.channels = { data: CHANNELS, error: null }
  db.reads = 0
})
afterEach(cleanup)

describe('the status line, four states', () => {
  it('says each of the four in words', () => {
    expect(slackStatusLine({ state: 'not_connected' }).text).toBe('Not connected.')
    expect(slackStatusLine({ state: 'connected', teamName: 'Acme Studio', lastDeliveryAt: '2026-12-09T09:04:00Z' }).text)
      .toMatch(/^Connected as WILSON to Acme Studio\. Last message received .+\.$/)
    expect(slackStatusLine({ state: 'connected', teamName: 'Acme Studio' }).text).toBe('Connected as WILSON to Acme Studio. No message received yet.')
    expect(slackStatusLine({ state: 'refusing' })).toEqual({ tone: 'danger', text: 'Slack is sending messages and WILSON is refusing them: the signing secret does not match. Paste it again.' })
    const down = slackStatusLine({ state: 'unreachable', lastError: { code: 'token_revoked', at: 'x' } })
    expect(down.text).toBe('Could not reach Slack.')
    expect(down.more).toMatch(/revoked in Slack/)
  })
})

describe('the Slack card', () => {
  it('reads nothing until the section is opened', () => {
    render(<AssistantSlackCards isActive={false} />)
    expect(fake.calls).toEqual([])
    expect(db.reads).toBe(0)
  })

  it('warns before the token step, says the server may not talk to Slack, and offers sync only once connected', async () => {
    render(<AssistantSlackCards isActive />)
    expect(await screen.findByText('Not connected.')).toBeTruthy()
    expect(screen.getByText(/do not take a screenshot of it/)).toBeTruthy()
    expect(screen.getByText('Slack is switched off on this server.')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Sync people and channels/ }).disabled).toBe(true)
    expect(screen.getByText('A permission added later needs the app reinstalled in Slack, with the same token.')).toBeTruthy()
    expect(screen.getByText('Connect Slack first, then sync people and channels.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Create Slack app' }).getAttribute('rel')).toMatch(/noopener/)
  })

  it('🚨 a secret is sent once, to slack-settings only, then is gone from the card and never logged', async () => {
    const logs = ['log', 'info', 'warn', 'error', 'debug'].map((m) => vi.spyOn(console, m).mockImplementation(() => {}))
    fake.answers.set = { ok: true, status: 200, data: { ok: true, state: 'connected', teamName: 'Acme Studio', tokenHint: '...', signingSecretHint: '...' } }
    const { container } = render(<AssistantSlackCards isActive />)
    await screen.findByText('Not connected.')
    fake.answers.status = status()

    fireEvent.change(screen.getByLabelText('Bot token'), { target: { value: TOKEN } })
    fireEvent.change(screen.getByLabelText('Signing secret'), { target: { value: SECRET } })
    fireEvent.click(screen.getByRole('button', { name: 'Test and save' }))

    expect(await screen.findByText('Tested and saved.')).toBeTruthy()
    await screen.findByText(/Connected as WILSON to Acme Studio/)
    expect(screen.getByText(/Saved: ••••a1b2/)).toBeTruthy()

    expect(screen.getByLabelText('Bot token').value).toBe('')
    expect(screen.getByLabelText('Signing secret').value).toBe('')
    expect(container.innerHTML).not.toContain(TOKEN)
    expect(container.innerHTML).not.toContain(SECRET)

    const carrying = fake.calls.filter((c) => JSON.stringify(c.body).includes(TOKEN) || JSON.stringify(c.body).includes(SECRET))
    expect(carrying).toEqual([{ name: 'slack-settings', body: { action: 'set', botToken: TOKEN, signingSecret: SECRET } }])
    expect(fake.calls.every((c) => c.name === 'slack-settings')).toBe(true)

    for (const spy of logs) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(TOKEN)
      expect(JSON.stringify(spy.mock.calls)).not.toContain(SECRET)
      spy.mockRestore()
    }
  })

  it('on dev Slack is not live: the save is refused in the server\'s words, and the secrets are not kept for a retry', async () => {
    fake.answers.set = refusal(503, 'not_live', 'This server is not allowed to talk to Slack yet, so nothing was sent to Slack.')
    render(<AssistantSlackCards isActive />)
    await screen.findByText('Not connected.')
    fireEvent.change(screen.getByLabelText('Bot token'), { target: { value: TOKEN } })
    fireEvent.change(screen.getByLabelText('Signing secret'), { target: { value: SECRET } })
    fireEvent.click(screen.getByRole('button', { name: 'Test and save' }))
    expect(await screen.findByText('This server is not allowed to talk to Slack yet, so nothing was sent to Slack.')).toBeTruthy()
    expect(screen.getByLabelText('Bot token').value).toBe('')
    expect(screen.getByLabelText('Signing secret').value).toBe('')
  })

  it('a two-factor refusal is said in the same words as the rest of the Admin terminal', async () => {
    fake.answers.set = refusal(403, 'mfa_required')
    render(<AssistantSlackCards isActive />)
    await screen.findByText('Not connected.')
    fireEvent.change(screen.getByLabelText('Bot token'), { target: { value: TOKEN } })
    fireEvent.click(screen.getByRole('button', { name: 'Test and save' }))
    expect(await screen.findByText(/fresh sign-in with your authenticator code/)).toBeTruthy()
  })

  it('a refusing signing secret is said in the danger tone', async () => {
    fake.answers.status = status({ state: 'refusing' })
    render(<AssistantSlackCards isActive />)
    const line = await screen.findByText(/the signing secret does not match/)
    expect(line.closest('.ui-banner').getAttribute('data-tone')).toBe('danger')
  })

  it('Could not reach Slack offers Test again', async () => {
    fake.answers.status = status({ state: 'unreachable', lastError: { code: 'network', at: 'x' } })
    fake.answers.test = refusal(503, 'not_live', 'This server is not allowed to talk to Slack yet, so nothing was sent to Slack.')
    render(<AssistantSlackCards isActive />)
    fireEvent.click(await screen.findByRole('button', { name: /Test again/ }))
    expect(await screen.findByText(/nothing was sent to Slack/)).toBeTruthy()
    // The test, then the status read again (the server marks the card when Slack could not be reached).
    await waitFor(() => expect(fake.calls.slice(-2).map((c) => c.body.action)).toEqual(['test', 'status']))
  })

  it('a read that fails says so with Try again, and Try again reads again', async () => {
    fake.answers.status = { ok: false, status: 404, code: 'http_404', data: null, words: null }
    render(<AssistantSlackCards isActive />)
    expect(await screen.findByText('Slack is not set up on this server yet.')).toBeTruthy()
    fake.answers.status = status()
    fireEvent.click(screen.getByRole('button', { name: /Try again/ }))
    expect(await screen.findByText(/Connected as WILSON/)).toBeTruthy()
  })

  it('the company\'s Slack switch is sent as `enable`', async () => {
    fake.answers.status = status()
    fake.answers.enable = { ok: true, status: 200, data: { ok: true, enabled: true } }
    render(<AssistantSlackCards isActive />)
    fireEvent.click(await screen.findByRole('switch', { name: 'Slack for this company' }))
    expect(await screen.findByText('Slack is on for this company.')).toBeTruthy()
    expect(fake.calls.find((c) => c.body.action === 'enable').body).toEqual({ action: 'enable', on: true })
  })

  it('sync says what it found', async () => {
    fake.answers.status = status()
    fake.answers.sync = { ok: true, status: 200, data: { ok: true, channels: 12, proposed: 3, linked: 5, waiting: 3, notMatched: 4, cut: true } }
    render(<AssistantSlackCards isActive />)
    await screen.findByText(/Connected as WILSON/)
    fireEvent.click(screen.getByRole('button', { name: /Sync people and channels/ }))
    expect(await screen.findByText('Synced: 12 channels, 5 linked, 3 waiting for their own yes, 4 not matched. Only the first 2,000 people were read.')).toBeTruthy()
  })
})

describe('the Leads channel card', () => {
  it('says the leads channel\'s rule in its corrected words', async () => {
    render(<AssistantSlackCards isActive />)
    expect(await screen.findByText(/^The brief and deal details appear in this channel only while everyone in it is a linked admin\. Otherwise WILSON still takes new leads here, answers by direct message, and sends the brief to each admin directly\.$/)).toBeTruthy()
    expect(screen.queryByText(/sees every client and project/)).toBeNull()
  })

  it('says when people who are not admins send the brief to direct messages (either name of the flag)', async () => {
    for (const leads of [{ moneyAllowed: false, notAdmins: 2 }, { open: false, notAdmins: 2 }]) {
      fake.answers.status = status({ leads: { channelId: 'C1', name: 'acme-leads', ...leads } })
      render(<AssistantSlackCards isActive />)
      expect(await screen.findByText('2 people in this channel are not admins, so the brief goes to each admin by direct message.')).toBeTruthy()
      cleanup()
    }
  })

  it('lists the synced channels and saves a choice', async () => {
    fake.answers.status = status()
    fake.answers.set_leads = { ok: true, status: 200, data: { ok: true, leads: { channelId: 'C2', name: 'zenith-bids', open: null, notAdmins: null } } }
    render(<AssistantSlackCards isActive />)
    const pick = await screen.findByLabelText('Leads channel')
    expect(pick.value).toBe('C1')
    expect(screen.getByRole('option', { name: '#zenith-bids (private)' })).toBeTruthy()
    fireEvent.change(pick, { target: { value: 'C2' } })
    await waitFor(() => expect(fake.calls.at(-1).body).toEqual({ action: 'set_leads', channelId: 'C2' }))
    expect(pick.value).toBe('C2')
  })

  it('🚨 a refused choice puts the old channel back and says why', async () => {
    fake.answers.status = status()
    fake.answers.set_leads = refusal(404, 'unknown_channel', 'WILSON is not in that channel. Invite WILSON to it in Slack, then press Sync.')
    render(<AssistantSlackCards isActive />)
    const pick = await screen.findByLabelText('Leads channel')
    fireEvent.change(pick, { target: { value: 'C2' } })
    expect(await screen.findByText(/WILSON is not in that channel/)).toBeTruthy()
    await waitFor(() => expect(screen.getByLabelText('Leads channel').value).toBe('C1'))
  })

  it('with no channels synced, says so', async () => {
    fake.answers.status = status({ leads: null })
    db.channels = { data: [], error: null }
    render(<AssistantSlackCards isActive />)
    expect(await screen.findByText(/No channels yet\./)).toBeTruthy()
  })
})

describe('wave 3: the leads picker offers private channels only', () => {
  it('a public channel is not offered; a saved public one still shows as chosen', async () => {
    fake.answers.status = status({ leads: { channelId: 'C1', name: 'acme-leads', open: false, notAdmins: 0 } })
    render(<AssistantSlackCards isActive />)
    const pick = await screen.findByLabelText('Leads channel')
    expect(pick.value).toBe('C1')
    expect(screen.getByRole('option', { name: '#zenith-bids (private)' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: '#acme-leads (private)' })).toBeNull()
    expect(screen.getAllByRole('option', { name: '#acme-leads' })).toHaveLength(1)
  })
  it('an unsaved public channel is not offered; with no private channel at all, the card says what to do', async () => {
    db.channels = { data: [...CHANNELS, { slack_channel_id: 'C3', name: 'general', is_private: false }], error: null }
    fake.answers.status = status({ leads: null })
    render(<AssistantSlackCards isActive />)
    await screen.findByLabelText('Leads channel')
    expect(screen.queryByRole('option', { name: /general/ })).toBeNull()
    cleanup()
    db.channels = { data: [{ slack_channel_id: 'C3', name: 'general', is_private: false }], error: null }
    render(<AssistantSlackCards isActive />)
    expect(await screen.findByText(/^WILSON is in no private channel yet\./)).toBeTruthy()
    cleanup()
    // A saved public channel: the line says why it never shows deals; the "no private channel" line is not shown.
    fake.answers.status = status({ leads: { channelId: 'C3', name: 'general', open: false, notAdmins: 0 } })
    render(<AssistantSlackCards isActive />)
    expect(await screen.findByText(/^The chosen leads channel is not a private channel WILSON is in/)).toBeTruthy()
    expect(screen.queryByText(/^WILSON is in no private channel yet/)).toBeNull()
  })
  it('neither line when the leads channel is a private channel WILSON is in, or when no channel is chosen and a private one exists', async () => {
    fake.answers.status = status({ leads: { channelId: 'C2', name: 'zenith-bids', open: true, notAdmins: 0 } })
    render(<AssistantSlackCards isActive />)
    await screen.findByLabelText('Leads channel')
    expect(screen.queryByText(/^The chosen leads channel is not/)).toBeNull()
    cleanup()
    fake.answers.status = status({ leads: null })
    render(<AssistantSlackCards isActive />)
    await screen.findByLabelText('Leads channel')
    expect(screen.queryByText(/^WILSON is in no private channel yet/)).toBeNull()
  })
  it('a refused Test or Sync reads the status again, so the card says it could not reach Slack', async () => {
    fake.answers.status = status()
    fake.answers.sync = { ok: false, status: 503, code: 'not_live', data: { error: 'not_live', detail: 'This server is not allowed to talk to Slack yet, so nothing was sent to Slack.' } }
    render(<AssistantSlackCards isActive />)
    await screen.findByLabelText('Leads channel')
    const reads = fake.calls.filter((c) => c.body.action === 'status').length
    fake.answers.status = status({ state: 'unreachable', lastError: { code: 'not_live', at: '2026-12-09T13:00:00Z' } })
    fireEvent.click(screen.getByRole('button', { name: /Sync people and channels/ }))
    await waitFor(() => expect(fake.calls.filter((c) => c.body.action === 'status').length).toBe(reads + 1))
    expect(await screen.findByText(/Could not reach Slack\./)).toBeTruthy()
  })
})
