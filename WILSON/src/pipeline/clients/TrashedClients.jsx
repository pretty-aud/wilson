// =============================================================================
// The clients in the trash (admins): each with Restore. A trashed client's
// projects keep their link and its name; after 30 days the link empties and
// the name stays on the project as text.
// =============================================================================

import { useEffect, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import { Banner, Button, EmptyState, Loading, Row, Table, Td, Th } from '../../ui'
import { usePipelineData } from '../data/PipelineDataContext'
import { wordsOf } from '../data/errors'

const when = (iso) => {
  const t = Date.parse(iso || '')
  return Number.isFinite(t) ? new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''
}

export function TrashedClients({ shown = true, onRestored }) {
  const data = usePipelineData()
  const [state, setState] = useState({ status: 'loading', rows: [], error: null })
  const [reloads, setReloads] = useState(0)
  const [failure, setFailure] = useState(null)

  useEffect(() => {
    if (!shown) return undefined
    let alive = true
    data.listTrashedClients().then(
      (rows) => { if (alive) setState({ status: 'ready', rows, error: null }) },
      (err) => { if (alive) setState({ status: 'failed', rows: [], error: wordsOf(err) }) },
    )
    return () => { alive = false }
  }, [data, shown, reloads])

  async function restore(row) {
    setFailure(null)
    try {
      await data.restoreClient(row.id)
      setState(s => ({ ...s, rows: s.rows.filter(r => r.id !== row.id) }))
      onRestored?.()
    } catch (err) {
      setFailure(`${row.name} was not restored: ${wordsOf(err)}`)
    }
  }

  if (state.status === 'loading') return <Loading rows={3} columns={3} label="Loading the trash" />
  if (state.status === 'failed') {
    return (
      <Banner tone="danger" action={<Button size="sm" onClick={() => setReloads(n => n + 1)}>Try again</Button>}>
        The trash could not be read: {state.error}
      </Banner>
    )
  }
  if (state.rows.length === 0) return <EmptyState compact title="The trash is empty" />
  return (
    <>
      {failure && <Banner tone="danger">{failure}</Banner>}
      <Table head={<Row><Th>Name</Th><Th width="160px">Moved to the trash</Th><Th width="120px"><span className="sr-only">Actions</span></Th></Row>}>
        {state.rows.map(row => (
          <Row key={row.id}>
            <Td>{row.name}</Td>
            <Td>{when(row.deleted_at)}</Td>
            <Td><Button size="sm" variant="ghost" Icon={RotateCcw} onClick={() => restore(row)}>Restore</Button></Td>
          </Row>
        ))}
      </Table>
    </>
  )
}
