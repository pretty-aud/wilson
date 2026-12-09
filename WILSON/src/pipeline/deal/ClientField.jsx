// =============================================================================
// A project's Client: the Client pill, where a project is edited (the
// Pipeline's project panel, Resources > Projects, R.A.B.B.I.T.'s Control
// panel), in place of the free-text box.
//
//   * Everyone who can open the project sees its client's name.
//   * Its money audience changes it: the pill lists the clients this person
//     can see (an admin sees every client) and, for those who may create a
//     project, a last row "New client 'Acme'", which makes the client, links
//     it, and offers "Fill in client" in a toast.
//   * Not in the list: one line says to ask an admin. A name another client
//     already has is refused in words (the database's).
//   * The old typed text stays as a hint until a client is picked.
//   * On a server without clients yet, the host's own box (`fallback`).
// =============================================================================

import { useCallback, useEffect, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { Button, IconButton, useOptionalToast } from '../../ui'
import { usePermissions } from '../../permissions/usePermissions'
import { usePipelineData } from '../data/PipelineDataContext'
import { wordsOf } from '../data/errors'
import { openPipeline } from '../openPipeline'
import { Pill } from '../ui/Pill'
import { CLIENT_STAGE_REASON, moneyReason } from './useMoneyAccess'
import { useProjectSales } from './useProjectSales'

export const NOT_LISTED_WORDS = 'Not here? Ask an admin of your company to link the client.'

/**
 * @param {object} p
 * @param {string} p.projectId
 * @param {{ ready: boolean, allowed: boolean }} p.money   useMoneyAccess's answer
 * @param {import('react').ReactNode} [p.fallback]        the host's own box, on a server without clients
 * @param {(row: object) => void} [p.onChanged]            the project's new client (its row)
 */
export function ClientField({ projectId, money, fallback = null, onChanged }) {
  const data = usePipelineData()
  const perms = usePermissions()
  const toast = useOptionalToast()
  // A failed read can be read again (Try again); a message said about one
  // project is not left on the next.
  const [retry, setRetry] = useState(0)
  const { status, sales, setSales, error } = useProjectSales(projectId, { refreshKey: retry })
  const [clients, setClients] = useState({ status: 'idle', rows: [], error: null })
  const [failure, setFailure] = useState(null)
  useEffect(() => { setFailure(null) }, [projectId])
  const isAdmin = perms.ready && perms.role === 'admin'
  const mayCreate = perms.ready && typeof perms.can === 'function' && perms.can('project.create')

  const loadClients = useCallback(() => {
    setClients(c => ({ ...c, status: 'loading', error: null }))
    data.listClients().then(
      (rows) => setClients({ status: 'ready', rows, error: null }),
      (err) => setClients({ status: 'failed', rows: [], error: wordsOf(err) }),
    )
  }, [data])

  const linked = useCallback((row) => {
    setSales(row)
    onChanged?.(row)
  }, [setSales, onChanged])

  async function choose(clientId) {
    setFailure(null)
    try {
      linked(await data.setProjectClient(projectId, clientId))
    } catch (err) {
      setFailure(`The client was not changed: ${wordsOf(err)}`)
    }
  }

  async function createAndLink(name) {
    setFailure(null)
    let client
    try {
      client = await data.createClient({ name })
    } catch (err) {
      setFailure(wordsOf(err))
      return
    }
    setClients(c => ({ ...c, rows: [...c.rows, client] }))
    try {
      linked(await data.setProjectClient(projectId, client.id))
    } catch (err) {
      setFailure(`Made the client ${client.name}, but this project was not linked to it: ${wordsOf(err)}`)
      return
    }
    toast?.push({
      tone: 'success',
      title: `Made the client ${client.name}.`,
      action: <Button size="sm" variant="ghost" onClick={() => openPipeline({ clientId: client.id })}>Fill in client</Button>,
    })
  }

  if (status === 'unavailable') return fallback
  // A read that failed is said, never drawn as "No client".
  if (status === 'failed') {
    return (
      <span className="pipe-field-error" role="alert">
        The client could not be read: {error}{' '}
        <Button size="sm" variant="ghost" onClick={() => setRetry(n => n + 1)}>Try again</Button>
      </span>
    )
  }
  const clientId = sales?.client_id || null
  const typedName = sales?.client_name || null
  const options = clients.rows.map(c => ({ value: c.id, label: c.name }))
  return (
    <span className="pipe-client-field">
      <Pill
        value={clientId}
        options={options}
        shownLabel={typedName}
        hint={!clientId && typedName ? typedName : null}
        label="Client"
        placeholder="No client"
        readOnly={!money.ready || status !== 'ready'}
        allowed={money.allowed}
        reason={moneyReason(money, CLIENT_STAGE_REASON)}
        clearLabel={clientId ? 'No client' : null}
        loading={clients.status === 'loading' || clients.status === 'idle'}
        error={clients.error}
        onOpen={loadClients}
        onChange={choose}
        create={mayCreate ? { words: (text) => `New client "${text}"`, onCreate: createAndLink } : null}
        footer={isAdmin ? null : NOT_LISTED_WORDS}
      />
      {clientId && money.allowed && (
        <IconButton size="sm" Icon={ArrowUpRight} title={`Open ${typedName || 'the client'} on the Pipeline`}
          onClick={() => openPipeline({ clientId })} />
      )}
      {failure && <span className="pipe-field-error" role="alert">{failure}</span>}
    </span>
  )
}
