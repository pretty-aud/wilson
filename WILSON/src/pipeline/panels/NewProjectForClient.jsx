// =============================================================================
// "New project for Acme", in a client's panel: a project made the way every
// project is made (R.A.B.B.I.T.'s createProject, so its folders and its
// manager seat come with it), then linked to the client. Greyed with the
// reason for a person who may not create projects (admins and company
// managers may), and when R.A.B.B.I.T. is not on the cloud store, where the
// project would not be the company's.
//
// A leaf of its own: it reads R.A.B.B.I.T.'s provider, and only it is drawn
// again when that changes.
// =============================================================================

import { useEffect, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { Button, Input, useFocusBack, useOptionalToast } from '../../ui'
import GatedAction from '../../permissions/GatedAction'
import { usePermissions } from '../../permissions/usePermissions'
import { useRabbit } from '../../tools/rabbit_v0.1.0/state/RabbitProvider'
import { usePipelineData } from '../data/PipelineDataContext'
import { wordsOf } from '../data/errors'

export const NO_PROJECT_REASON = 'Only admins and company managers can create projects.'
export const NOT_CLOUD_REASON = 'R.A.B.B.I.T. is on this computer\'s store: a client\'s projects are made in the cloud.'

export function NewProjectForClient({ clientId, clientName, onCreated }) {
  const perms = usePermissions()
  const rabbit = useRabbit()
  const data = usePipelineData()
  const [naming, setNaming] = useState(false)
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(null)
  // One project per Create: a second Enter while the first is on its way is
  // not a second project.
  const busyRef = useRef(false)
  // Cancel, Escape or a project made: focus goes back to the button, never
  // to the page (the kit's focus-back).
  const backRef = useFocusBack(naming)
  // Gone before the link answered (the panel closed): the failure goes to
  // the app's toast, and no project's panel opens over what came next.
  const toast = useOptionalToast()
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  if (!perms.ready) return null
  const mayCreate = typeof perms.can === 'function' && perms.can('project.create')
  const cloud = rabbit?.adapterMode === 'supabase' && typeof rabbit?.createProject === 'function'
  const reason = !mayCreate ? NO_PROJECT_REASON : !cloud ? NOT_CLOUD_REASON : null

  async function create() {
    const t = title.trim()
    if (!t || reason || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setFailure(null)
    try {
      const created = await rabbit.createProject({ title: t, description: '', status: 'active', documents: [], visualAssets: [] })
      setTitle('')
      setNaming(false)
      try {
        await data.setProjectClient(created.id, clientId)
      } catch (err) {
        // Said here, in the client's panel, which stays open to say it.
        const words = `Made the project ${t}, but it was not linked to ${clientName}: ${wordsOf(err)}`
        if (mounted.current) setFailure(words)
        else toast?.push({ tone: 'danger', title: words, duration: 15000 })
        return
      }
      if (mounted.current) onCreated?.(created.id)
    } catch (err) {
      setFailure(`The project was not made: ${wordsOf(err)}`)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  return (
    <div className="pipe-new-project">
      {naming && !reason ? (
        <div className="pipe-new-project-form">
          <Input size="sm" value={title} onChange={setTitle} autoFocus placeholder="Project name" aria-label={`New project for ${clientName}`}
            onKeyDown={(e) => { if (e.key === 'Enter') create(); if (e.key === 'Escape') setNaming(false) }} />
          <Button size="sm" variant="primary" onClick={create} loading={busy} disabled={!title.trim()}>Create</Button>
          <Button size="sm" variant="ghost" onClick={() => setNaming(false)} disabled={busy}>Cancel</Button>
        </div>
      ) : (
        <GatedAction allowed={!reason} reason={reason}>
          <Button ref={backRef} size="sm" variant="ghost" Icon={Plus} onClick={() => setNaming(true)}>New project for {clientName}</Button>
        </GatedAction>
      )}
      {failure && <p className="pipe-field-error" role="alert">{failure}</p>}
    </div>
  )
}
