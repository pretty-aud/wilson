// =============================================================================
// "Make clients from project names" (admins): the one button that turns the
// client names already typed on projects into client records. One client per
// name (capitals and outer spaces ignored), spelled as most projects spell
// it; only the projects that spell it exactly that way are linked; no
// project's name changes; private projects and personal spaces are left
// alone. Safe to press again. The odd spellings are listed to link by hand.
// =============================================================================

import { useState } from 'react'
import { Wand2 } from 'lucide-react'
import { Button, Dialog } from '../../ui'
import { usePipelineData } from '../data/PipelineDataContext'
import { wordsOf } from '../data/errors'

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`

/** The result in words: "Made 3 clients and linked 7 projects." */
export function fromNamesWords({ created, linked }) {
  if (!created && !linked) return 'Every typed client name already has its client: nothing was made or linked.'
  return `Made ${count(created, 'client', 'clients')} and linked ${count(linked, 'project', 'projects')}.`
}

export function ClientsFromNames({ onDone }) {
  const data = usePipelineData()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [result, setResult] = useState(null)

  function close() {
    if (busy) return
    setOpen(false)
    setError(null)
    setResult(null)
  }

  async function run() {
    setBusy(true)
    setError(null)
    try {
      const res = await data.clientsFromProjectNames()
      setResult(res)
      onDone?.()
    } catch (err) {
      setError(wordsOf(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Button size="sm" variant="ghost" Icon={Wand2} onClick={() => setOpen(true)}>Make clients from project names</Button>
      {open && (
        <Dialog
          title="Make clients from project names"
          onClose={close}
          busy={busy}
          error={error}
          footer={result ? (
            <Button variant="primary" onClick={close}>Done</Button>
          ) : (
            <>
              <Button variant="ghost" onClick={close} disabled={busy}>Cancel</Button>
              <Button variant="primary" onClick={run} loading={busy} loadingLabel="Making clients">Make clients</Button>
            </>
          )}
        >
          {result ? (
            <div className="pipe-from-names">
              <p>{fromNamesWords(result)}</p>
              {result.toLinkByHand.length > 0 && (
                <>
                  <p>These names are spelled another way on some projects. Link those projects to their client by hand, from each project's Client field:</p>
                  <ul className="pipe-from-names-list">
                    {result.toLinkByHand.map(x => (
                      <li key={x.name}>{x.name} <span className="pipe-muted">({count(x.projects, 'project', 'projects')})</span></li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          ) : (
            <div className="pipe-from-names">
              <p>WILSON makes one client for each client name typed on your company's projects, spelled as most projects spell it, and links the projects that spell it exactly that way.</p>
              <p>No project's name changes. Private projects and personal spaces are left alone. You can press this again later.</p>
            </div>
          )}
        </Dialog>
      )}
    </>
  )
}
