// =============================================================================
// AssistantSlackCards — the Assistant section's two Slack cards: the
// connection (status, the company's Slack switch, the two secrets, the app's
// manifest, the sync, the People list in AssistantSlackPeople.jsx, and
// Disconnect) and the leads channel.
//
// 🚨 THE SECRETS. The bot token and the signing secret are typed here and sent
// once, to the server function `slack-settings` (slackSettingsApi.js). The
// fields are emptied the moment the request is made, whatever its answer, so
// no secret stays in this component after saving; the server never sends one
// back (the card shows its last four characters only). Nothing here logs.
//
// What an admin may do is decided by the function, not here: a refusal comes
// back in words and is shown as words.
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, Copy, RefreshCw, Unplug } from 'lucide-react'
import {
  slackStatus, slackSaveSecrets, slackTest, slackEnable, slackSync, slackChannels, slackSetLeadsChannel,
  slackDisconnect, SLACK_REASONS,
} from '../../cloud/slackSettingsApi'
import { copyTextToClipboard } from './CredentialsPopup'
import AssistantSlackPeople from './AssistantSlackPeople'
import Confirm from '../../ui/Confirm'
import Card from '../../ui/Card'
import Button from '../../ui/Button'
import Banner from '../../ui/Banner'
import Field from '../../ui/Field'
import Input from '../../ui/Input'
import Select from '../../ui/Select'
import Switch from '../../ui/Switch'
import Loading from '../../ui/Loading'

const when = (iso) => {
  const t = Date.parse(iso || '')
  if (!Number.isFinite(t)) return null
  return new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}
const hint = (h) => (h ? `••••${h}` : null)

/** The status line: one of four, in words (the Slack contract, 3.1). */
export function slackStatusLine(status) {
  switch (status?.state) {
    case 'connected': {
      const last = when(status.lastDeliveryAt)
      const to = status.teamName ? ` to ${status.teamName}` : ''
      return { tone: 'success', text: `Connected as WILSON${to}. ${last ? `Last message received ${last}.` : 'No message received yet.'}` }
    }
    case 'refusing':
      return { tone: 'danger', text: 'Slack is sending messages and WILSON is refusing them: the signing secret does not match. Paste it again.' }
    case 'unreachable':
      return {
        tone: 'warning',
        text: 'Could not reach Slack.',
        more: status.lastError?.code ? (SLACK_REASONS[status.lastError.code] || SLACK_REASONS.other) : null,
      }
    default:
      return { tone: 'info', text: 'Not connected.' }
  }
}

export default function AssistantSlackCards({ isActive, members }) {
  const [status, setStatus] = useState(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(null)

  const [botToken, setBotToken] = useState('')
  const [signingSecret, setSigningSecret] = useState('')
  const [busy, setBusy] = useState(null) // 'save' | 'test' | 'enable' | 'sync' | 'leads'
  const [result, setResult] = useState(null) // { ok, words }
  const [copied, setCopied] = useState(false)
  // Bumped at each save: the two secret fields mount afresh, so no copy of a secret survives in a field's
  // own memory (the kit Input keeps the value it had on focus, for Escape).
  const [fieldsKey, setFieldsKey] = useState(0)

  const [channels, setChannels] = useState(null)
  const [channelsError, setChannelsError] = useState(null)
  const [leadsError, setLeadsError] = useState(null)
  const [askingDisconnect, setAskingDisconnect] = useState(false)
  const [peopleBusy, setPeopleBusy] = useState(false)

  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  // Only the newest channels read may write; Disconnect drops one in flight.
  const channelsSeq = useRef(0)
  const loadChannels = useCallback(async () => {
    const seq = ++channelsSeq.current
    setChannelsError(null)
    const r = await slackChannels()
    if (!mounted.current || seq !== channelsSeq.current) return
    if (r.ok) setChannels(r.channels)
    else { setChannels(null); setChannelsError(r.words) }
  }, [])

  // Only the newest read and the newest leads choice may write the status: an older answer is dropped.
  const statusSeq = useRef(0)
  const load = useCallback(async () => {
    const seq = ++statusSeq.current
    setLoading(true)
    setLoadError(null)
    const r = await slackStatus()
    if (!mounted.current || seq !== statusSeq.current) return
    setLoading(false)
    if (!r.ok) { setLoadError(r.words); return }
    setStatus(r.data)
    if (r.data?.state && r.data.state !== 'not_connected') loadChannels()
  }, [loadChannels])

  // First activation only: every Admin terminal section stays mounted.
  const loadedRef = useRef(false)
  useEffect(() => {
    if (!isActive || loadedRef.current) return
    loadedRef.current = true
    load()
  }, [isActive, load])

  /** One action at a time; its answer is said in words, then the status is read again. */
  async function act(kind, run, saidOnSuccess) {
    setBusy(kind)
    setResult(null)
    const r = await run()
    if (!mounted.current) return
    if (!r.ok) {
      setResult({ ok: false, words: r.words })
      // The server marks the card when Test or Sync could not reach Slack: read the status again so the line says so.
      if (kind === 'test' || kind === 'sync') await load()
      if (mounted.current) setBusy(null)
      return
    }
    setResult({ ok: true, words: saidOnSuccess(r.data) })
    // Read again before anything else may be chosen, so a late answer never overwrites a newer choice.
    await load()
    if (mounted.current) setBusy(null)
  }

  function save() {
    const token = botToken.trim()
    const secret = signingSecret.trim()
    if ((!token && !secret) || busy) return
    // Emptied BEFORE the request: from here on the only copy is in flight.
    setBotToken('')
    setSigningSecret('')
    setFieldsKey((k) => k + 1)
    act('save', () => slackSaveSecrets({ botToken: token || undefined, signingSecret: secret || undefined }), () => 'Tested and saved.')
  }

  function sync() {
    act('sync', slackSync, (d) => {
      const n = (k) => Number(d?.[k]) || 0
      const parts = [
        `${n('channels')} channel${n('channels') === 1 ? '' : 's'}`,
        `${n('linked')} linked`,
        `${n('waiting')} waiting for their own yes`,
        `${n('notMatched')} not matched`,
      ]
      return `Synced: ${parts.join(', ')}.${d?.cut ? ' Only the first 2,000 people were read.' : ''}`
    })
  }

  async function chooseLeads(id) {
    const before = status?.leads ?? null
    if ((id ?? null) === (before?.channelId ?? null)) return
    setLeadsError(null)
    setBusy('leads')
    statusSeq.current += 1
    const name = channels?.find((c) => c.slack_channel_id === id)?.name ?? null
    setStatus((s) => ({ ...(s || {}), leads: id ? { channelId: id, name, open: null, notAdmins: null } : null }))
    const r = await slackSetLeadsChannel(id ?? null)
    if (!mounted.current) return
    setBusy(null)
    if (!r.ok) {
      // The old value goes back, and the card says why.
      setStatus((s) => ({ ...(s || {}), leads: before }))
      setLeadsError(r.words)
      return
    }
    setStatus((s) => ({ ...(s || {}), leads: r.data?.leads ?? null }))
  }

  /** After the yes only. On success nothing of the old connection stays on screen; a refusal changes nothing. */
  async function disconnect() {
    setAskingDisconnect(false)
    setBusy('clear')
    setResult(null)
    const r = await slackDisconnect()
    if (!mounted.current) return
    if (!r.ok) { setBusy(null); setResult({ ok: false, words: r.words }); return }
    statusSeq.current += 1
    channelsSeq.current += 1
    setStatus(null)
    setBotToken('')
    setSigningSecret('')
    setFieldsKey((k) => k + 1)
    setChannels(null)
    setChannelsError(null)
    setLeadsError(null)
    setResult({ ok: true, words: 'Slack is disconnected.' })
    await load()
    if (mounted.current) setBusy(null)
  }

  async function copyManifest() {
    const ok = await copyTextToClipboard(JSON.stringify(status?.manifest ?? {}, null, 2))
    if (!ok || !mounted.current) return
    setCopied(true)
    setTimeout(() => { if (mounted.current) setCopied(false) }, 1500)
  }

  const connected = !!status && status.state !== 'not_connected'
  const line = status ? slackStatusLine(status) : null
  const leads = status?.leads ?? null
  // "Open": every member is a linked admin. The flag's name may still be the contract's first one.
  const leadsOpen = leads ? (leads.open ?? leads.moneyAllowed ?? null) : null

  return (
    <>
      <Card title="Slack">
        <p className="at-card-desc">
          People can ask WILSON in Slack, and WILSON can post there. Connecting Slack sends content out of WILSON
          to Slack. A company that needs TPN keeps Slack off; WILSON does not call it TPN-compliant.
        </p>

        {loading && !status && <Loading rows={2} columns={2} label="Reading Slack’s connection" />}
        {loadError && (
          <Banner tone="danger" Icon={AlertTriangle} action={<Button Icon={RefreshCw} onClick={load}>Try again</Button>}>
            {loadError}
          </Banner>
        )}
        {line && (
          <Banner
            tone={line.tone}
            live={false}
            action={status.state === 'unreachable'
              ? <Button Icon={RefreshCw} onClick={() => act('test', slackTest, () => 'Slack answered.')} disabled={!!busy} loading={busy === 'test'} loadingLabel="Testing…">Test again</Button>
              : null}
          >
            {line.text}
            {line.more && <><br />{line.more}</>}
          </Banner>
        )}

        {status && (
          <>
            {status.live === false && <p className="at-note">Slack is switched off on this server.</p>}
            {status.cryptoConfigured === false && <p className="at-note">This server has no key to seal Slack’s secrets with.</p>}

            <Switch
              checked={!!status.enabled}
              onChange={(on) => act('enable', () => slackEnable(on), (d) => (d?.enabled ? 'Slack is on for this company.' : 'Slack is off for this company.'))}
              disabled={!!busy}
              label="Slack for this company"
            />
            <p className="at-note">While it is off, WILSON acts on no Slack message and posts nothing.</p>

            {status.manifestUrl && (
              <div className="at-confirm-strip">
                <a href={status.manifestUrl} target="_blank" rel="noopener noreferrer">
                  Create Slack app
                </a>
                {status.manifest && (
                  <Button Icon={copied ? Check : Copy} onClick={copyManifest}>
                    {copied ? 'Copied' : 'Copy manifest'}
                  </Button>
                )}
              </div>
            )}
            {status.eventsUrl && (
              <Field label="Request URL for Slack’s Event Subscriptions">
                <code className="at-code at-break">{status.eventsUrl}</code>
              </Field>
            )}

            <Banner tone="warning" live={false}>
              When Slack shows you the bot token, do not take a screenshot of it and do not paste it anywhere but here.
            </Banner>
            <Field
              label="Bot token"
              hint={status.tokenHint ? `Saved: ${hint(status.tokenHint)}. It is never shown again.` : 'Slack shows it under OAuth & Permissions after you install the app. It starts with xoxb-.'}
            >
              <Input
                key={`token-${fieldsKey}`}
                type="password"
                value={botToken}
                onChange={setBotToken}
                autoComplete="off"
                spellCheck={false}
                disabled={!!busy}
                aria-label="Bot token"
              />
            </Field>
            <Field
              label="Signing secret"
              hint={status.signingSecretHint ? `Saved: ${hint(status.signingSecretHint)}. It is never shown again.` : 'Slack shows it under Basic Information, App Credentials.'}
            >
              <Input
                key={`secret-${fieldsKey}`}
                type="password"
                value={signingSecret}
                onChange={setSigningSecret}
                autoComplete="off"
                spellCheck={false}
                disabled={!!busy}
                aria-label="Signing secret"
              />
            </Field>
            <p className="at-note">A permission added later needs the app reinstalled in Slack, with the same token.</p>

            {result && (
              <Banner tone={result.ok ? 'success' : 'danger'} Icon={result.ok ? Check : AlertTriangle}>
                {result.words}
              </Banner>
            )}
            <div className="at-confirm-strip">
              <Button
                onClick={save}
                disabled={!!busy || (!botToken.trim() && !signingSecret.trim())}
                loading={busy === 'save'}
                loadingLabel="Testing…"
              >
                Test and save
              </Button>
              <Button
                Icon={RefreshCw}
                onClick={sync}
                disabled={!connected || !!busy}
                loading={busy === 'sync'}
                loadingLabel="Syncing…"
                title={connected ? undefined : 'Connect Slack first.'}
              >
                Sync people and channels
              </Button>
            </div>
            {status.syncedAt && <p className="at-note">Last synced {when(status.syncedAt)}.</p>}

            {connected && (
              <section aria-labelledby="at-slack-people">
                <h4 id="at-slack-people" className="ui-field-label">People</h4>
                <AssistantSlackPeople members={members} disabled={!!busy} onBusy={setPeopleBusy} />
              </section>
            )}

            {(connected || status.tokenHint || status.signingSecretHint) && (
              <div className="at-danger-zone">
                <span className="at-danger-label">Danger zone</span>
                <Button
                  variant="danger"
                  Icon={Unplug}
                  onClick={() => setAskingDisconnect(true)}
                  disabled={!!busy || peopleBusy}
                  loading={busy === 'clear'}
                  loadingLabel="Disconnecting…"
                >
                  Disconnect Slack
                </Button>
              </div>
            )}
          </>
        )}
        {/* After a disconnect whose next read failed, the card still says it worked. */}
        {!status && result?.ok && <Banner tone="success" Icon={Check}>{result.words}</Banner>}
        {askingDisconnect && (
          <Confirm
            title="Disconnect Slack"
            confirmLabel="Disconnect"
            onCancel={() => setAskingDisconnect(false)}
            onConfirm={() => { disconnect() }}
          >
            Disconnect Slack from this company? The bot token and the signing secret are deleted, and the
            company’s Slack switch goes off. The links of people and of channels are kept.
          </Confirm>
        )}
      </Card>

      <Card title="Leads channel">
        <p className="at-card-desc">
          The brief and deal details appear in this channel only while everyone in it is a linked admin. Otherwise
          WILSON still takes new leads here, answers by direct message, and sends the brief to each admin directly.
        </p>
        {loading && !status && <Loading rows={1} columns={2} label="Reading the channels" />}
        {status && !connected && <p className="at-none">Connect Slack first, then sync people and channels.</p>}
        {connected && channelsError && (
          <Banner tone="danger" Icon={AlertTriangle} action={<Button Icon={RefreshCw} onClick={loadChannels}>Try again</Button>}>
            {channelsError}
          </Banner>
        )}
        {connected && !channels && !channelsError && <Loading rows={1} columns={2} label="Reading the channels" />}
        {connected && channels && channels.length === 0 && (
          <p className="at-none">No channels yet. Invite WILSON to a channel in Slack, then sync people and channels.</p>
        )}
        {connected && channels && leads?.channelId && !channels.some((c) => c.is_private && c.slack_channel_id === leads.channelId) && (
          <p className="at-none">The chosen leads channel is not a private channel WILSON is in, so it never shows deals. Choose a private channel.</p>
        )}
        {connected && channels && channels.length > 0 && !channels.some((c) => c.is_private) && !leads?.channelId && (
          <p className="at-none">WILSON is in no private channel yet. The leads channel must be private: create a private channel in Slack, invite WILSON to it, then sync.</p>
        )}
        {connected && channels && channels.length > 0 && (
          <Field label="Channel">
            <Select
              value={leads?.channelId ?? null}
              onChange={chooseLeads}
              placeholder="No leads channel"
              options={[
                // Private channels only: the server refuses a public one, which anyone could join and read back later.
                ...channels.filter((c) => c.is_private).map((c) => ({ value: c.slack_channel_id, label: `#${c.name} (private)` })),
                // A saved channel the picker would not offer (the last sync did not see it, or it is public) still shows as chosen.
                ...(leads?.channelId && !channels.some((c) => c.is_private && c.slack_channel_id === leads.channelId)
                  ? [{ value: leads.channelId, label: `#${leads.name || 'unknown channel'}` }] : []),
              ]}
              disabled={!!busy}
              aria-label="Leads channel"
            />
          </Field>
        )}
        {leadsOpen === false && leads.notAdmins > 0 && (
          <p className="at-note">
            {leads.notAdmins} {leads.notAdmins === 1 ? 'person in this channel is not an admin' : 'people in this channel are not admins'}, so the brief goes to each admin by direct message.
          </p>
        )}
        {leadsError && <Banner tone="danger" Icon={AlertTriangle}>{leadsError}</Banner>}
      </Card>
    </>
  )
}
