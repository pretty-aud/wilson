// =============================================================================
// The links of a client or a project: rows of a label and an address, added
// and removed in place. Removing one is an edit (history keeps it 90 days;
// Undo in the toast puts it back under its own id). Who may change them is the
// database's: for a project, its money audience (everyone who can open it
// reads them); for a client, its audience.
// =============================================================================

import { useEffect, useState } from 'react'
import { ExternalLink, Plus, X } from 'lucide-react'
import { Button, IconButton, Input, useOptionalToast } from '../../ui'
import GatedAction from '../../permissions/GatedAction'
import { usePipelineData } from '../data/PipelineDataContext'
import { wordsOf } from '../data/errors'

const safeHref = (url) => (/^https?:\/\//i.test(String(url || '')) ? url : null)

/**
 * @param {object} p
 * @param {'client'|'project'} p.kind
 * @param {string} p.parentId
 * @param {boolean} [p.ready]       whether `allowed` is known yet: until then no control is drawn (grey never means "wait")
 * @param {boolean} p.allowed        may add and remove (greyed with `reason` otherwise)
 * @param {string} [p.reason]
 * @param {number} [p.refreshKey]    a live change of the links moved it
 */
export function LinksEditor({ kind, parentId, ready = true, allowed, reason = null, refreshKey = 0 }) {
  const data = usePipelineData()
  const toast = useOptionalToast()
  const [state, setState] = useState({ status: 'loading', rows: [], error: null })
  const [draft, setDraft] = useState({ label: '', url: '' })
  const [failure, setFailure] = useState(null)

  useEffect(() => {
    if (!parentId) return undefined
    let alive = true
    data.listLinks(kind, parentId).then(
      (rows) => { if (alive) setState({ status: 'ready', rows, error: null }) },
      (err) => { if (alive) setState({ status: err?.code === 'pipeline_unavailable' ? 'unavailable' : 'failed', rows: [], error: wordsOf(err) }) },
    )
    return () => { alive = false }
  }, [data, kind, parentId, refreshKey])

  async function add() {
    const url = draft.url.trim()
    if (!url) return
    setFailure(null)
    try {
      const next = Math.max(-1, ...state.rows.map(r => Number(r.sort_order) || 0)) + 1
      const row = await data.addLink(kind, parentId, { label: draft.label.trim(), url, sort_order: next })
      setState(s => ({ ...s, rows: [...s.rows, row] }))
      setDraft({ label: '', url: '' })
    } catch (err) {
      setFailure(`The link was not added: ${wordsOf(err)}`)
    }
  }

  async function remove(row) {
    setFailure(null)
    try {
      const gone = await data.removeLink(kind, row.id)
      setState(s => ({ ...s, rows: s.rows.filter(r => r.id !== row.id) }))
      toast?.push({
        tone: 'info',
        title: `Removed the link ${gone.label || gone.url}.`,
        action: (
          <Button size="sm" variant="ghost" onClick={async () => {
            try {
              const back = await data.addLink(kind, parentId, { id: gone.id, label: gone.label, url: gone.url, sort_order: gone.sort_order })
              setState(s => ({ ...s, rows: [...s.rows, back] }))
            } catch (err) {
              setFailure(`The link was not put back: ${wordsOf(err)}`)
            }
          }}>Undo</Button>
        ),
      })
    } catch (err) {
      setFailure(`The link was not removed: ${wordsOf(err)}`)
    }
  }

  if (state.status === 'unavailable') return null
  return (
    <div className="pipe-links">
      {state.status === 'loading' ? (
        <p className="pipe-muted">Loading links…</p>
      ) : state.status === 'failed' ? (
        <p className="pipe-field-error" role="alert">The links could not be read: {state.error}</p>
      ) : state.rows.length === 0 ? (
        <p className="pipe-muted">No links yet</p>
      ) : (
        <ul className="pipe-links-list">
          {[...state.rows].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)).map(row => {
            const href = safeHref(row.url)
            return (
              <li key={row.id} className="pipe-link">
                {href ? (
                  <a href={href} target="_blank" rel="noopener noreferrer" className="pipe-link-a">
                    <ExternalLink aria-hidden="true" className="pipe-link-glyph" />
                    {row.label || row.url}
                  </a>
                ) : <span>{row.label || row.url}</span>}
                {ready && (
                  <GatedAction allowed={allowed} reason={reason}>
                  <IconButton size="sm" Icon={X} title={`Remove the link ${row.label || row.url}`} onClick={() => remove(row)} />
                  </GatedAction>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {ready && (
      <GatedAction allowed={allowed} reason={reason} display="flex">
        <div className="pipe-link-add">
          <Input size="sm" value={draft.label} onChange={(v) => setDraft(d => ({ ...d, label: v }))} placeholder="Label" aria-label="New link's label" />
          <Input size="sm" value={draft.url} onChange={(v) => setDraft(d => ({ ...d, url: v }))} placeholder="https://" aria-label="New link's address"
            onKeyDown={(e) => { if (e.key === 'Enter') add() }} />
          <Button size="sm" Icon={Plus} onClick={add} disabled={!draft.url.trim()}>Add link</Button>
        </div>
      </GatedAction>
      )}
      {failure && <p className="pipe-field-error" role="alert">{failure}</p>}
    </div>
  )
}
