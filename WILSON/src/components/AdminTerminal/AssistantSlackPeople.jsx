// =============================================================================
// AssistantSlackPeople — the Slack card's People list: each full member of the
// Slack workspace, their state in words, a link by hand, and Unlink.
//
// 🚨 READ AT THE CALL, NEVER KEPT. WILSON does not store Slack's names: the list
// is read from the server function `slack-settings` (action `people`) when the
// admin opens it or presses Refresh, lives in this component's state only, and
// is dropped when it is hidden. No local storage, no session storage, no
// module-level cache.
//
// What an admin may do is decided by the function: a refusal comes back in
// words, and the list stays as it was before the click.
// =============================================================================

import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Link2, RefreshCw, Unlink, Users } from 'lucide-react'
import { slackPeople, slackLink, slackUnlink } from '../../cloud/slackSettingsApi'
import Button from '../../ui/Button'
import Banner from '../../ui/Banner'
import Select from '../../ui/Select'
import Confirm from '../../ui/Confirm'
import Loading from '../../ui/Loading'
import Table, { Th, Td, Row } from '../../ui/Table'

const nameOf = (members, userId) => {
  const m = (members || []).find((x) => x.user_id === userId)
  return m ? (m.display_name || m.username || 'A member') : 'someone no longer in this company'
}

/** A person's state, in words. */
export function slackPersonState(p, members) {
  if (p?.state === 'linked') return `Linked to ${nameOf(members, p.userId)}.`
  if (p?.state === 'waiting') return `Waiting for ${nameOf(members, p.userId)} to confirm in WILSON.`
  return 'Not linked.'
}

// `disabled`: the card is busy (a save, a sync, a disconnect). `onBusy` tells the card while a read or a
// change of this list is in flight, so Disconnect waits for it.
export default function AssistantSlackPeople({ members, disabled = false, onBusy }) {
  const [open, setOpen] = useState(false)
  const [people, setPeople] = useState(null) // null: not read (or hidden)
  const [cut, setCut] = useState(false)
  const [reading, setReading] = useState(false)
  const [words, setWords] = useState(null) // the last refusal, in words
  const [busy, setBusy] = useState(null) // slackUserId being changed
  const [choice, setChoice] = useState({}) // slackUserId -> chosen WILSON user_id
  const [asking, setAsking] = useState(null) // the person Unlink asks about

  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  // Only the newest read may draw the list.
  const seq = useRef(0)
  // Bumped when the list is hidden: a change that ends after it reads nothing back.
  const shown = useRef(0)

  const inFlight = reading || !!busy
  useEffect(() => { onBusy?.(inFlight) }, [inFlight, onBusy])
  useEffect(() => () => onBusy?.(false), [onBusy])
  const locked = inFlight || disabled

  async function read() {
    const mine = ++seq.current
    setReading(true)
    const r = await slackPeople()
    if (!mounted.current || mine !== seq.current) return
    setReading(false)
    if (r.ok) {
      setPeople(Array.isArray(r.data?.people) ? r.data.people : [])
      setCut(!!r.data?.cut)
      setWords(null)
      return
    }
    // While the server may not talk to Slack there is no list to draw.
    if (r.code === 'not_live') { setPeople(null); setCut(false) }
    setWords(r.words)
  }

  function show() {
    setOpen(true)
    read()
  }
  function hide() {
    seq.current += 1
    shown.current += 1
    setOpen(false)
    setPeople(null)
    setCut(false)
    setWords(null)
    setReading(false)
    setChoice({})
  }

  /** One change at a time; a refusal leaves the list as it was, with the sentence. */
  async function change(slackUserId, run) {
    const view = shown.current
    setBusy(slackUserId)
    setWords(null)
    const r = await run()
    if (!mounted.current) return
    setBusy(null)
    if (view !== shown.current) return
    if (!r.ok) { setWords(r.words); return }
    setChoice((c) => { const n = { ...c }; delete n[slackUserId]; return n })
    await read()
  }

  // Offered: active members not already linked, nor waiting on another Slack person (both end in already_linked).
  const active = (members || []).filter((m) => m.is_active)
  // Built once per render, not once per row: a list can hold 2,000 people.
  const linked = new Set()
  const waitingOn = new Map()
  for (const p of people || []) {
    if (p.state === 'linked') linked.add(p.userId)
    else if (p.state === 'waiting') waitingOn.set(p.userId, p.slackUserId)
  }
  const optionsFor = (slackUserId) => active
    .filter((m) => !linked.has(m.user_id) && (!waitingOn.has(m.user_id) || waitingOn.get(m.user_id) === slackUserId))
    .map((m) => ({ value: m.user_id, label: m.display_name || m.username || 'A member' }))

  return (
    <div>
      <div className="at-confirm-strip">
        {!open ? (
          <Button Icon={Users} onClick={show} disabled={disabled}>Show people</Button>
        ) : (
          <>
            <Button Icon={RefreshCw} onClick={read} disabled={locked} loading={reading} loadingLabel="Reading…">Refresh</Button>
            <Button onClick={hide} disabled={!!busy}>Hide people</Button>
          </>
        )}
      </div>
      {open && (
        <>
          <p className="at-note">Read from Slack now; WILSON does not keep Slack’s names.</p>
          {words && <Banner tone="danger" Icon={AlertTriangle}>{words}</Banner>}
          {reading && !people && <Loading rows={3} columns={3} label="Reading Slack’s people" />}
          {people && people.length === 0 && <p className="at-none">Slack lists no people yet.</p>}
          {people && people.length > 0 && (
            <Table
              head={(
                <Row>
                  <Th>Slack person</Th>
                  <Th>In WILSON</Th>
                  <Th>Change</Th>
                </Row>
              )}
            >
              {people.map((p) => (
                <Row key={p.slackUserId}>
                  <Td>{p.slackName || 'A Slack person'}</Td>
                  <Td>{slackPersonState(p, members)}</Td>
                  <Td>
                    {p.state === 'linked' ? (
                      <Button size="sm" Icon={Unlink} onClick={() => setAsking(p)} disabled={locked} aria-label={`Unlink ${p.slackName || 'this person'}`} loading={busy === p.slackUserId} loadingLabel="Unlinking…">
                        Unlink
                      </Button>
                    ) : (
                      <span className="at-confirm-strip">
                        <Select
                          size="sm"
                          value={choice[p.slackUserId] ?? null}
                          onChange={(v) => setChoice((c) => ({ ...c, [p.slackUserId]: v }))}
                          placeholder="Choose a member"
                          options={optionsFor(p.slackUserId)}
                          disabled={locked}
                          aria-label={`WILSON member for ${p.slackName || 'this Slack person'}`}
                        />
                        <Button
                          size="sm"
                          Icon={Link2}
                          onClick={() => change(p.slackUserId, () => slackLink(p.slackUserId, choice[p.slackUserId]))}
                          disabled={locked || !choice[p.slackUserId]}
                          aria-label={`Link ${p.slackName || 'this Slack person'}`}
                          loading={busy === p.slackUserId}
                          loadingLabel="Linking…"
                        >
                          Link
                        </Button>
                      </span>
                    )}
                  </Td>
                </Row>
              ))}
            </Table>
          )}
          {cut && <p className="at-note">Only the first 2,000 people were read.</p>}
        </>
      )}
      {asking && (
        <Confirm
          title="Unlink from Slack"
          confirmLabel="Unlink"
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            const p = asking
            setAsking(null)
            change(p.slackUserId, () => slackUnlink(p.slackUserId))
          }}
        >
          Unlink {asking.slackName || 'this person'} from Slack? WILSON will stop acting for them in Slack.
        </Confirm>
      )}
    </div>
  )
}
