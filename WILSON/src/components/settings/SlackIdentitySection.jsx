// =============================================================================
// SlackIdentitySection — a person's own Slack account, on the Profile tab.
//
// When Slack is connected, an email match only PROPOSES that a Slack account
// is this person's. WILSON acts for someone in Slack only after that person
// says yes here, once, signed in (or after an admin links them by hand). "No"
// removes the proposal.
//
// For every signed-in person, not only admins. It draws nothing at all while
// there is no proposal (no Slack, nothing matched, or a server without Slack
// yet), so a person who never meets Slack never sees it.
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import { usePermissions } from '../../permissions/usePermissions'
import { slackIdentityMine, slackIdentityAnswer } from '../../cloud/slackSettingsApi'
import './settings.css'
import { Section, Row, Note } from './SettingsChrome'
import { Button } from '../../ui'

export default function SlackIdentitySection() {
  const perms = usePermissions()
  const userId = perms.ready ? perms.userId : null
  const [rows, setRows] = useState([])
  const [words, setWords] = useState(null)
  const [busy, setBusy] = useState(null)
  const [said, setSaid] = useState(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  // An answer that arrives after the person changed is dropped.
  const userRef = useRef(userId)
  userRef.current = userId
  const load = useCallback(async () => {
    const asked = userRef.current
    const r = await slackIdentityMine()
    if (!mounted.current || asked !== userRef.current) return
    if (r.ok) setRows(r.rows.filter((x) => x.state === 'waiting'))
  }, [])

  // A new person in the same window starts from nothing: no proposal or answer of the last one stays.
  useEffect(() => {
    setRows([]); setSaid(null); setWords(null)
    if (userId) load()
  }, [userId, load])

  async function answer(row, yes) {
    const asked = userRef.current
    setBusy(row.slack_user_id)
    setWords(null)
    const r = await slackIdentityAnswer(row.slack_user_id, yes)
    if (!mounted.current || asked !== userRef.current) return
    setBusy(null)
    if (!r.ok) { setWords(r.words); return }
    setSaid(r.answer === 'linked'
      ? 'Linked. WILSON now acts for you in Slack, with your own rights.'
      : 'Removed. WILSON will not act for that Slack account.')
    load()
  }

  if (!userId || (!rows.length && !said && !words)) return null

  return (
    <Section title="Slack">
      {rows.map((row) => (
        <Row
          key={row.slack_user_id}
          label={row.team_name || 'Slack'}
          description={`Your Slack account in ${row.team_name || 'your company’s Slack'} was matched to you by your email. Is it yours? WILSON will then act for you in Slack, with your own rights.`}
        >
          <Button onClick={() => answer(row, true)} disabled={!!busy} loading={busy === row.slack_user_id}>Yes, it is mine</Button>
          <Button onClick={() => answer(row, false)} disabled={!!busy} aria-label={`No, the Slack account in ${row.team_name || 'Slack'} is not mine`}>No</Button>
        </Row>
      ))}
      <div role="status">
        {words && <Note>{words}</Note>}
        {said && <Note>{said}</Note>}
      </div>
    </Section>
  )
}
