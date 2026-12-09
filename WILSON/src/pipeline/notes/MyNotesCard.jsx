// =============================================================================
// MyNotesCard — the body of the "My notes" card on R.A.B.B.I.T.'s Summary
// (the assistant's track, build 5). Summary is the one project screen every
// seat can open, so this is where everyone reaches their own page; the card
// opens the project's notes panel on My notes. Cloud only, and it says so.
// =============================================================================

import { Button } from '../../ui/Button'
import { useRabbit } from '../../tools/rabbit_v0.1.0/state/RabbitProvider'
import { useRabbitProjects } from '../../tools/rabbit_v0.1.0/state/rabbitLive'
import { usePermissions } from '../../permissions/usePermissions'
import { notesHere, NOTES_NEED_CLOUD } from './notesHere'

export function MyNotesCard({ onOpen }) {
  const rabbit = useRabbitProjects(useRabbit)
  const perms = usePermissions()
  if (!notesHere(rabbit, perms)) {
    return <p className="text-dense" style={{ color: 'var(--color-ink-3)' }}>{NOTES_NEED_CLOUD}</p>
  }
  return (
    <div className="flex items-center justify-between gap-3 flex-wrap">
      <p className="text-dense" style={{ color: 'var(--color-ink-2)' }}>Your own page of notes on this project.</p>
      <Button variant="secondary" size="sm" onClick={onOpen}>Open my notes</Button>
    </div>
  )
}
