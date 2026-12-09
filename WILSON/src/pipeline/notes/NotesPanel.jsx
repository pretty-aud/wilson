// =============================================================================
// NotesPanel — the side panels that open notes (the assistant's track, build
// 5), kept light: each draws the kit's docked side panel at once and loads
// what it shows inside it, on first use, so "Opening notes…", or a failed
// load's Try again, sits in the panel and not at the foot of the page.
// Opening one moves focus to its Close; Escape or Close shuts it, and focus
// goes back to what opened it.
//
//   NotesPanel          a project's (or a client's) notes and history:
//                       R.A.B.B.I.T.'s "My notes" card on Summary and the
//                       "Notes" buttons where a project is edited open it.
//                       Its tabs are ItemNotesTabs, the same ones build 3's
//                       side panels on the Pipeline carry. `openKey`: a new
//                       number each time an opener is pressed, so pressing
//                       another opener on an open panel shows its own tab.
//   CompanyNotesPanel   the company's notes page, one of the Pipeline
//                       pane's panels (one drawer at a time there)
//   CompanyNotesButton  "Company notes" for the pane's bar; drawn only for
//                       admins and company managers
// =============================================================================

import { useEffect, useRef } from 'react'
import { X } from 'lucide-react'
import { Drawer } from '../../ui/Drawer'
import { IconButton } from '../../ui/IconButton'
import { Button } from '../../ui/Button'
import { LazyPart } from '../../components/LazyPageBoundary'
import { usePermissions } from '../../permissions/usePermissions'

const loadTabs = () => import('./ItemNotesTabs')
const loadCompanyNotes = () => import('./CompanyNotes')

/**
 * A side panel's focus: into it (its Close) when it opens, and back to the
 * control that opened it when it shuts, if focus fell with it. Returns the
 * ref for the Close button.
 */
export function usePanelFocus() {
  const closeRef = useRef(null)
  useEffect(() => {
    const opener = globalThis.document?.activeElement
    closeRef.current?.focus()
    return () => {
      const now = globalThis.document?.activeElement
      if (opener?.isConnected && (!now || now === globalThis.document.body || !now.isConnected)) opener.focus?.()
    }
  }, [])
  return closeRef
}

function SidePanel({ title, label, onClose, children }) {
  const closeRef = usePanelFocus()
  return (
    <Drawer
      open
      onClose={onClose}
      width="xl"
      title={title}
      label={label}
      actions={<IconButton ref={closeRef} size="sm" icon={X} title="Close" onClick={onClose} />}
    >
      {children}
    </Drawer>
  )
}

export function NotesPanel({ kind = 'project', id, name, initialTab = null, openKey = 0, onClose, api }) {
  const title = name || (kind === 'project' ? 'Project' : 'Client')
  return (
    <SidePanel title={title} label={`Notes: ${title}`} onClose={onClose}>
      <LazyPart load={loadTabs} title="Notes" waiting="Opening notes…">
        {({ ItemNotesTabs }) => (
          <ItemNotesTabs key={`${kind}:${id}:${openKey}`} kind={kind} id={id} initialTab={initialTab} {...(api ? { api } : {})} />
        )}
      </LazyPart>
    </SidePanel>
  )
}

export function CompanyNotesPanel({ onClose, api }) {
  return (
    <SidePanel title="Company notes" label="Company notes" onClose={onClose}>
      <LazyPart load={loadCompanyNotes} title="Company notes" waiting="Opening notes…">
        {({ CompanyNotes }) => <CompanyNotes {...(api ? { api } : {})} />}
      </LazyPart>
    </SidePanel>
  )
}

export function CompanyNotesButton({ onOpen }) {
  const perms = usePermissions()
  if (!perms?.ready || (perms.role !== 'admin' && perms.role !== 'manager')) return null
  return <Button variant="secondary" size="sm" onClick={onOpen}>Company notes</Button>
}
