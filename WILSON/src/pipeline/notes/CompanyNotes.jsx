// =============================================================================
// CompanyNotes — the one notes page for the company as a whole, which the
// assistant reads (the assistant's track, build 5). Read and changed by
// admins and company managers (her answer Q9, "Managers too"); the database
// decides on the live membership row, this only presents.
//
//   CompanyNotes        the page itself; the Admin terminal's Assistant
//                       section (build 9) embeds it
//   CompanyNotesButton  "Company notes" for the Pipeline pane (build 3's),
//                       opening the page in a side panel; drawn only for
//                       admins and company managers
// =============================================================================

import { useRef, useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '../../ui/Button'
import { Drawer } from '../../ui/Drawer'
import { IconButton } from '../../ui/IconButton'
import { EmptyState } from '../../ui/EmptyState'
import { useRabbit } from '../../tools/rabbit_v0.1.0/state/RabbitProvider'
import { usePermissions } from '../../permissions/usePermissions'
import { NotesPage } from './NotesPage'
import { notesHere, NOTES_NEED_CLOUD } from './notesHere'
import { notesApi } from './notesApi'

const mayKeep = (perms) => !!perms?.ready && (perms.role === 'admin' || perms.role === 'manager')

export function CompanyNotes({ api = notesApi, nameOf = null, describe = true }) {
  const perms = usePermissions()
  const rabbit = useRabbit()
  if (!mayKeep(perms) || !perms.workspaceId) return null
  if (!notesHere(rabbit, perms)) return <EmptyState compact title={NOTES_NEED_CLOUD} />
  const ws = perms.workspaceId
  return (
    <div className="flex flex-col gap-2">
      {describe && (
        <p className="text-dense" style={{ color: 'var(--color-ink-2)' }}>
          The assistant reads this page in every conversation. Admins and company managers can change it.
        </p>
      )}
      <NotesPage
        key={`company:${ws}`}
        pageKey={`company:${perms.userId}:${ws}`}
        load={() => api.readPage({ page: 'company', id: ws })}
        save={(baseRevision, body) => api.savePage({ page: 'company', id: ws, kind: 'shared', baseRevision, body })}
        label="Company notes"
        nameOf={nameOf}
      />
    </div>
  )
}

export function CompanyNotesButton({ api }) {
  const perms = usePermissions()
  const [open, setOpen] = useState(false)
  const openerRef = useRef(null)
  if (!mayKeep(perms)) return null
  const close = () => {
    setOpen(false)
    openerRef.current?.focus()
  }
  return (
    <>
      <Button ref={openerRef} variant="secondary" size="sm" onClick={() => setOpen(true)}>Company notes</Button>
      {open && (
        <Drawer
          open
          onClose={close}
          width="xl"
          title="Company notes"
          label="Company notes"
          actions={<IconButton size="sm" icon={X} title="Close" onClick={close} />}
        >
          <CompanyNotes {...(api ? { api } : {})} />
        </Drawer>
      )}
    </>
  )
}

export default CompanyNotes
