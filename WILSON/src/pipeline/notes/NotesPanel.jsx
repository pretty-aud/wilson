// =============================================================================
// NotesPanel — a project's (or a client's) notes and history in the kit's
// side panel (the assistant's track, build 5): R.A.B.B.I.T.'s "My notes" card
// on Summary and the "Notes" buttons where a project is edited open it.
// Docked on the right, not modal, so the screen beside it stays usable;
// Escape or Close shuts it, and focus goes back to what opened it. The tabs
// are ItemNotesTabs, the same ones build 3's side panels on the Pipeline
// carry.
// =============================================================================

import { useEffect } from 'react'
import { X } from 'lucide-react'
import { Drawer } from '../../ui/Drawer'
import { IconButton } from '../../ui/IconButton'
import { ItemNotesTabs } from './ItemNotesTabs'

export function NotesPanel({ kind = 'project', id, name, initialTab = null, onClose, api }) {
  const title = name || (kind === 'project' ? 'Project' : 'Client')

  // The control that opened the panel has focus when it mounts; when the
  // panel goes and focus fell with it, it goes back there.
  useEffect(() => {
    const opener = globalThis.document?.activeElement
    return () => {
      const now = globalThis.document?.activeElement
      if (opener?.isConnected && (!now || now === globalThis.document.body)) opener.focus?.()
    }
  }, [])

  return (
    <Drawer
      open
      onClose={onClose}
      width="xl"
      title={title}
      label={`Notes: ${title}`}
      actions={<IconButton size="sm" icon={X} title="Close" onClick={onClose} />}
    >
      <ItemNotesTabs key={`${kind}:${id}`} kind={kind} id={id} initialTab={initialTab} {...(api ? { api } : {})} />
    </Drawer>
  )
}

export default NotesPanel
