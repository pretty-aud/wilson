/** @vitest-environment jsdom */
// =============================================================================
// AssistantSlackPeople.test.jsx — the Slack card's People list, the link by
// hand, Unlink and Disconnect, MOUNTED inside the Slack card against a fake
// `slack-settings` function that answers as the Slack contract says and
// records every call (no Slack exists; nothing here reaches a network).
//
// 🚨 The list is read at the call and never kept: not in local or session
// storage, and a second open reads it again.
// =============================================================================

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'

vi.mock('../../cloud/auth/supabaseClient', () => ({
  supabase: { from: () => ({ select: () => ({ order: async () => ({ data: [], error: null }) }) }) },
}))

const fake = vi.hoisted(() => ({ calls: [], answers: {} }))
vi.mock('../../cloud/edgeFunctions', () => ({
  callEdgeFunction: async (name, body) => {
    fake.calls.push({ name, body: JSON.parse(JSON.stringify(body)) })
    const a = fake.answers[body.action] ?? { ok: true, status: 200, data: { ok: true } }
    return typeof a === 'function' ? a(body) : a
  },
}))

const { default: AssistantSlackCards } = await import('./AssistantSlackCards.jsx')
const { slackPersonState } = await import('./AssistantSlackPeople.jsx')

const MEMBERS = [
  { user_id: 'u-sam', display_name: 'Sam Acme', is_active: true },
  { user_id: 'u-lee', display_name: 'Lee Zenith', is_active: true },
  { user_id: 'u-kim', display_name: 'Kim Billboard', is_active: true },
  { user_id: 'u-dana', display_name: 'Dana Gone', is_active: false },
]
const PEOPLE = [
  { slackUserId: 'U0ACME0SAM', slackName: 'Sam', state: 'linked', userId: 'u-sam', via: 'admin' },
  { slackUserId: 'U0ACME0LEE', slackName: 'Lee', state: 'waiting', userId: 'u-lee', via: 'email' },
  { slackUserId: 'U0ACME0KIM', slackName: 'Kim', state: 'not_linked', userId: null, via: null },
]
const NOT_LIVE = 'This server is not allowed to talk to Slack yet, so nothing was sent to Slack.'

const refusal = (status, error, detail) => ({ ok: false, status, code: error, data: { error, ...(detail ? { detail } : {}) }, words: null })
const connected = () => ({
  ok: true, status: 200,
  data: {
    ok: true, state: 'connected', enabled: true, live: true, cryptoConfigured: true, teamName: 'Acme Studio',
    tokenHint: 'a1b2', signingSecretHint: '9f2c', lastDeliveryAt: '2026-12-09T09:04:00Z', lastRefusedAt: null,
    lastError: null, syncedAt: '2026-12-09T08:58:00Z',
    leads: { channelId: 'C1', name: 'acme-leads', open: false, notAdmins: 2, checkedAt: null },
    eventsUrl: 'https://example.invalid/functions/v1/slack-events', manifest: { name: 'WILSON' }, manifestUrl: 'https://example.invalid/new-app',
  },
})
const notConnected = () => ({
  ok: true, status: 200,
  data: {
    ok: true, state: 'not_connected', enabled: false, live: true, cryptoConfigured: true, teamName: null,
    tokenHint: null, signingSecretHint: null, lastDeliveryAt: null, lastRefusedAt: null, lastError: null, syncedAt: null,
    leads: null, eventsUrl: 'https://example.invalid/functions/v1/slack-events', manifest: { name: 'WILSON' }, manifestUrl: 'https://example.invalid/new-app',
  },
})
const peopleAnswer = (people = PEOPLE) => ({ ok: true, status: 200, data: { ok: true, people, cut: false } })
const actions = () => fake.calls.map((c) => c.body.action)

beforeEach(() => {
  fake.calls.length = 0
  fake.answers = { status: connected(), people: peopleAnswer() }
  localStorage.clear()
  sessionStorage.clear()
})
afterEach(cleanup)

async function openPeople() {
  render(<AssistantSlackCards isActive members={MEMBERS} />)
  fireEvent.click(await screen.findByRole('button', { name: /Show people/ }))
  return screen.findByText('Kim')
}

describe('the People list', () => {
  it('says each state in words, with the WILSON person\'s name', () => {
    expect(slackPersonState(PEOPLE[0], MEMBERS)).toBe('Linked to Sam Acme.')
    expect(slackPersonState(PEOPLE[1], MEMBERS)).toBe('Waiting for Lee Zenith to confirm in WILSON.')
    expect(slackPersonState(PEOPLE[2], MEMBERS)).toBe('Not linked.')
  })

  it('is read only when opened, and is drawn', async () => {
    render(<AssistantSlackCards isActive members={MEMBERS} />)
    await screen.findByRole('button', { name: /Show people/ })
    expect(actions()).not.toContain('people')
    fireEvent.click(screen.getByRole('button', { name: /Show people/ }))
    expect(await screen.findByText('Linked to Sam Acme.')).toBeTruthy()
    expect(screen.getByText('Waiting for Lee Zenith to confirm in WILSON.')).toBeTruthy()
    expect(screen.getByText('Not linked.')).toBeTruthy()
  })

  it('🚨 is never written to local or session storage, and a second open reads it again', async () => {
    const setL = vi.spyOn(Storage.prototype, 'setItem')
    await openPeople()
    expect(actions().filter((a) => a === 'people')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Hide people' }))
    expect(screen.queryByText('Kim')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Show people/ }))
    await screen.findByText('Kim')
    expect(actions().filter((a) => a === 'people')).toHaveLength(2)
    // Refresh reads again too.
    fireEvent.click(screen.getByRole('button', { name: /Refresh/ }))
    await waitFor(() => expect(actions().filter((a) => a === 'people')).toHaveLength(3))
    const written = JSON.stringify(setL.mock.calls) + JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })
    expect(written).not.toContain('U0ACME')
    expect(written).not.toContain('"Kim"')
    setL.mockRestore()
  })

  it('🚨 a card mounted again reads the list again (no module cache)', async () => {
    await openPeople()
    cleanup()
    await openPeople()
    expect(actions().filter((a) => a === 'people')).toHaveLength(2)
  })

  it('🚨 with not_live, no list is drawn and the sentence is the contract\'s', async () => {
    fake.answers.people = refusal(503, 'not_live', NOT_LIVE)
    render(<AssistantSlackCards isActive members={MEMBERS} />)
    fireEvent.click(await screen.findByRole('button', { name: /Show people/ }))
    expect(await screen.findByText(NOT_LIVE)).toBeTruthy()
    expect(screen.queryByText('Kim')).toBeNull()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('🚨 with not_live on Refresh, a list drawn before is taken away', async () => {
    await openPeople()
    fake.answers.people = refusal(503, 'not_live') // no sentence: the contract's own words are used
    fireEvent.click(screen.getByRole('button', { name: /Refresh/ }))
    expect(await screen.findByText(NOT_LIVE)).toBeTruthy()
    expect(screen.queryByText('Kim')).toBeNull()
  })
})

describe('link by hand', () => {
  it('🚨 sends exactly the chosen Slack person and WILSON account, then reads the list again', async () => {
    await openPeople()
    const pick = screen.getByLabelText('WILSON member for Kim')
    // Only active members who are not already linked are offered.
    const offered = within(pick).getAllByRole('option').map((o) => o.textContent)
    expect(offered).toEqual(['Choose a member', 'Kim Billboard'])
    // Lee's own row still offers Lee, who is waiting on that Slack person.
    expect(within(screen.getByLabelText('WILSON member for Lee')).getAllByRole('option').map((o) => o.textContent))
      .toEqual(['Choose a member', 'Lee Zenith', 'Kim Billboard'])
    fake.answers.link = { ok: true, status: 200, data: { ok: true } }
    fireEvent.change(pick, { target: { value: 'u-kim' } })
    const kimRow = screen.getByText('Kim').closest('tr')
    fireEvent.click(within(kimRow).getByRole('button', { name: /Link/ }))
    await waitFor(() => expect(actions().filter((a) => a === 'people')).toHaveLength(2))
    const sent = fake.calls.filter((c) => c.body.action === 'link')
    expect(sent).toEqual([{ name: 'slack-settings', body: { action: 'link', slackUserId: 'U0ACME0KIM', userId: 'u-kim' } }])
  })

  it('🚨 a refused link says the contract\'s sentence and leaves the list as it was', async () => {
    await openPeople()
    fake.answers.link = refusal(409, 'already_linked')
    fireEvent.change(screen.getByLabelText('WILSON member for Kim'), { target: { value: 'u-kim' } })
    const kimRow = screen.getByText('Kim').closest('tr')
    fireEvent.click(within(kimRow).getByRole('button', { name: /Link/ }))
    expect(await screen.findByText('That Slack person or that WILSON account is already linked. Unlink first.')).toBeTruthy()
    expect(screen.getByText('Linked to Sam Acme.')).toBeTruthy()
    expect(screen.getByText('Not linked.')).toBeTruthy()
    expect(screen.getByLabelText('WILSON member for Kim').value).toBe('u-kim')
    expect(actions().filter((a) => a === 'people')).toHaveLength(1)
  })
})

describe('one thing at a time', () => {
  const deferred = () => { let resolve; const p = new Promise((r) => { resolve = r }); return { p, resolve } }

  it('🚨 Link waits for a Refresh in flight, so a refusal is never wiped by an older read', async () => {
    await openPeople()
    fireEvent.change(screen.getByLabelText('WILSON member for Kim'), { target: { value: 'u-kim' } })
    const d = deferred()
    fake.answers.people = () => d.p
    fireEvent.click(screen.getByRole('button', { name: /Refresh/ }))
    expect(screen.getByRole('button', { name: 'Link Kim' }).disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Unlink Sam' }).disabled).toBe(true)
    d.resolve(peopleAnswer())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Link Kim' }).disabled).toBe(false))
  })

  it('🚨 while a link is in flight, Disconnect and Hide wait', async () => {
    await openPeople()
    fireEvent.change(screen.getByLabelText('WILSON member for Kim'), { target: { value: 'u-kim' } })
    const d = deferred()
    fake.answers.link = () => d.p
    fireEvent.click(screen.getByRole('button', { name: 'Link Kim' }))
    await waitFor(() => expect(screen.getByRole('button', { name: /Disconnect Slack/ }).disabled).toBe(true))
    expect(screen.getByRole('button', { name: 'Hide people' }).disabled).toBe(true)
    d.resolve({ ok: true, status: 200, data: { ok: true } })
    await waitFor(() => expect(screen.getByRole('button', { name: /Disconnect Slack/ }).disabled).toBe(false))
  })

  it('🚨 while the card is busy (a sync), the people list waits', async () => {
    await openPeople()
    const d = deferred()
    fake.answers.sync = () => d.p
    fireEvent.click(screen.getByRole('button', { name: /Sync people and channels/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Unlink Sam' }).disabled).toBe(true))
    expect(screen.getByRole('button', { name: /Refresh/ }).disabled).toBe(true)
    d.resolve({ ok: true, status: 200, data: { ok: true, channels: 0 } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Unlink Sam' }).disabled).toBe(false))
  })
})

describe('Unlink', () => {
  it('🚨 asks first; Cancel calls nothing', async () => {
    await openPeople()
    fireEvent.click(screen.getByRole('button', { name: 'Unlink Sam' }))
    expect(screen.getByText('Unlink Sam from Slack? WILSON will stop acting for them in Slack.')).toBeTruthy()
    expect(actions()).not.toContain('unlink')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByText(/WILSON will stop acting for them/)).toBeNull()
    expect(actions()).not.toContain('unlink')
  })

  it('🚨 after the yes, unlinks that person and reads the list again', async () => {
    await openPeople()
    fake.answers.unlink = { ok: true, status: 200, data: { ok: true, removed: true } }
    fireEvent.click(screen.getByRole('button', { name: 'Unlink Sam' }))
    fake.answers.people = peopleAnswer([{ ...PEOPLE[0], state: 'not_linked', userId: null }, PEOPLE[1], PEOPLE[2]])
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Unlink' }))
    await waitFor(() => expect(screen.getAllByText('Not linked.')).toHaveLength(2))
    expect(fake.calls.filter((c) => c.body.action === 'unlink').map((c) => c.body)).toEqual([{ action: 'unlink', slackUserId: 'U0ACME0SAM' }])
  })

  it('🚨 a refused unlink leaves the list as it was, with the sentence', async () => {
    await openPeople()
    fake.answers.unlink = refusal(403, 'mfa_required')
    fireEvent.click(screen.getByRole('button', { name: 'Unlink Sam' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Unlink' }))
    expect(await screen.findByText(/fresh sign-in with your authenticator code/)).toBeTruthy()
    expect(screen.getByText('Linked to Sam Acme.')).toBeTruthy()
  })
})

describe('Disconnect', () => {
  it('🚨 asks first, saying what happens; Cancel calls nothing', async () => {
    render(<AssistantSlackCards isActive members={MEMBERS} />)
    fireEvent.click(await screen.findByRole('button', { name: /Disconnect Slack/ }))
    expect(screen.getByText(/The bot token and the signing secret are deleted, and the\s+company’s Slack switch goes off\. The links of people and of channels are kept\./)).toBeTruthy()
    expect(actions()).not.toContain('clear')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(actions()).not.toContain('clear')
  })

  it('🚨 after the yes, the card is not connected and shows no fact of the old connection', async () => {
    await openPeople()
    fake.answers.clear = { ok: true, status: 200, data: { ok: true } }
    // Disconnect waits until the people read has ended.
    await waitFor(() => expect(screen.getByRole('button', { name: /Disconnect Slack/ }).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: /Disconnect Slack/ }))
    fake.answers.status = notConnected()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Disconnect' }))
    expect(await screen.findByText('Not connected.')).toBeTruthy()
    expect(fake.calls.filter((c) => c.body.action === 'clear').map((c) => c.body)).toEqual([{ action: 'clear' }])
    const page = document.body.textContent
    for (const fact of ['Acme Studio', 'a1b2', '9f2c', 'Last synced', 'acme-leads', 'not admins', 'Sam', 'Kim', 'Lee', 'Show people', 'Disconnect Slack']) {
      expect(page).not.toContain(fact)
    }
    expect(screen.getByText('Connect Slack first, then sync people and channels.')).toBeTruthy()
  })

  it('🚨 after the yes, the old connection is gone even when the next status read fails', async () => {
    render(<AssistantSlackCards isActive members={MEMBERS} />)
    fireEvent.click(await screen.findByRole('button', { name: /Disconnect Slack/ }))
    fake.answers.status = { ok: false, status: 500, code: 'server_error', data: null, words: null }
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Disconnect' }))
    expect(await screen.findByRole('button', { name: /Try again/ })).toBeTruthy()
    expect(screen.getByText('Slack is disconnected.')).toBeTruthy()
    const page = document.body.textContent
    for (const fact of ['Acme Studio', 'a1b2', '9f2c', 'Last synced', 'acme-leads', 'not admins', 'Disconnect Slack']) {
      expect(page).not.toContain(fact)
    }
  })

  it('🚨 text typed into the secret fields does not survive a disconnect', async () => {
    render(<AssistantSlackCards isActive members={MEMBERS} />)
    fireEvent.change(await screen.findByLabelText('Bot token'), { target: { value: 'xoxb-FAKE-TYPED-made-up' } })
    fireEvent.click(screen.getByRole('button', { name: /Disconnect Slack/ }))
    fake.answers.status = notConnected()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Disconnect' }))
    await screen.findByText('Not connected.')
    expect(screen.getByLabelText('Bot token').value).toBe('')
  })

  it('🚨 a refused disconnect leaves the card as it was, with the sentence', async () => {
    fake.answers.clear = refusal(403, 'forbidden', 'A server sentence the screen does not use.')
    render(<AssistantSlackCards isActive members={MEMBERS} />)
    fireEvent.click(await screen.findByRole('button', { name: /Disconnect Slack/ }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Disconnect' }))
    expect(await screen.findByText('Only an active admin of this company can change Slack.')).toBeTruthy()
    expect(screen.getByText(/Connected as WILSON to Acme Studio/)).toBeTruthy()
    expect(screen.getByText(/Saved: ••••a1b2/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Disconnect Slack/ })).toBeTruthy()
  })
})
