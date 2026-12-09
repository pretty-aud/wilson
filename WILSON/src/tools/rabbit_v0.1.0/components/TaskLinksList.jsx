// =============================================================================
// TaskLinksList — build 6 (0150/0151): a task's web links, in its window.
//
// task_links (0000: id, task_id, label, url, created_at) holds the web
// addresses a task points at. The provider loads them as ctx.taskLinks and
// writes them through ctx.addTaskLink / ctx.removeTaskLink, an undo step each,
// and until now no screen showed them. The task window draws this list under
// the heading "Web links", so it is never taken for M.O.T.H.'s "Links" beside
// it (a thing's typed links to other things), which are a different table.
//
// What it draws:
//   · each link by its label, or by its address when it has none. An http://
//     or https:// address is a link that opens in a new browser tab with
//     rel="noopener noreferrer", as the app's other external links do (on the
//     desktop the window guard hands a new window for a web address to the
//     system browser). Any other address — a row from before 0150's check —
//     is its words only, never a live anchor: javascript: and data: included.
//   · a Remove per link, and a form to add one: an address (required) and a
//     label (optional). The form says plainly what is wrong before anything is
//     sent, by the database's own rule (0150's task_links_url_chk: starts with
//     http:// or https://, no space anywhere, at most 2000 characters), and a
//     label of at most 200 characters.
//   · `canChange` false: every Remove and the form stay on screen, greyed,
//     with `reason` (Session 29: "keep button gray and explain why"). Who may
//     is the task window's rule (canWorkOnTask): a reviewer's own task takes
//     links too.
// A refused write is said under the form, in the provider's words.
// =============================================================================

import { useMemo, useState } from 'react'
import { Plus, X } from 'lucide-react'
import { Button, Field, IconButton, Input } from '../../../ui'
import GatedAction from '../../../permissions/GatedAction'
import '../views/rabbitTasks.css'
import './mentions/mentions.css'

/** At most this many characters in an address (0150's task_links_url_chk). */
export const WEB_LINK_URL_MAX = 2000
/** At most this many characters in a label. */
export const WEB_LINK_LABEL_MAX = 200

// Characters, as the database counts them (char_length): an emoji is one.
const charCount = (s) => [...String(s)].length

/**
 * What is wrong with an address and a label typed for a new web link, in
 * plain words, or null when nothing is. Both are read trimmed, as they are
 * sent. The address rule is the database's, so nothing the form lets through
 * is refused there for its shape.
 */
export function webLinkProblem(url, label = '') {
  const address = String(url ?? '').trim()
  if (!address) return 'Type the address of the page, starting with https:// or http://.'
  if (/\s/.test(address)) return 'An address cannot have spaces in it.'
  const scheme = /^https?:\/\//i.exec(address)
  if (!scheme) return 'The address must start with https:// or http://.'
  if (address.length === scheme[0].length) return `Type the rest of the address after ${scheme[0]}`
  if (charCount(address) > WEB_LINK_URL_MAX) return `The address is too long: it can have at most ${WEB_LINK_URL_MAX} characters.`
  if (charCount(String(label ?? '').trim()) > WEB_LINK_LABEL_MAX) return `The label is too long: it can have at most ${WEB_LINK_LABEL_MAX} characters.`
  return null
}

/** The address a stored link opens, or null when it is not an http:// or https:// one (drawn as words). */
export function webLinkHref(url) {
  const address = typeof url === 'string' ? url : ''
  return /^https?:\/\/\S/i.test(address) ? address : null
}

// Oldest first; a link just added (no created_at yet) after the rest, in the
// order it was added.
function byAdded(links) {
  return (links || [])
    .filter(l => l && l.id != null)
    .map((l, i) => ({ l, i }))
    .sort((a, b) => {
      const ta = a.l.created_at || null
      const tb = b.l.created_at || null
      if (ta && tb && ta !== tb) return ta < tb ? -1 : 1
      if (!ta !== !tb) return ta ? -1 : 1
      return a.i - b.i
    })
    .map(x => x.l)
}

/**
 * @param {object} p
 * @param {Array<{id: string, label?: string|null, url?: string, created_at?: string}>} p.links  this task's links
 * @param {boolean} p.canChange    may add and remove (greyed with `reason` otherwise)
 * @param {string|null} [p.reason]
 * @param {(link: {url: string, label: string|null}) => Promise<unknown>} p.onAdd
 * @param {(id: string) => Promise<unknown>} p.onRemove
 */
export default function TaskLinksList({ links, canChange, reason = null, onAdd, onRemove }) {
  const rows = useMemo(() => byAdded(links), [links])
  const [draft, setDraft] = useState({ url: '', label: '' })
  const [problem, setProblem] = useState(null)
  const [busy, setBusy] = useState(false)

  async function add() {
    if (!canChange || busy) return
    const url = draft.url.trim()
    const label = draft.label.trim()
    const wrong = webLinkProblem(url, label)
    if (wrong) { setProblem(wrong); return }
    setProblem(null)
    setBusy(true)
    try {
      await onAdd({ url, label: label || null })
      setDraft({ url: '', label: '' })
    } catch (err) {
      setProblem(`The link was not added: ${err?.message || err}`)
    } finally {
      setBusy(false)
    }
  }

  async function remove(link) {
    if (!canChange) return
    setProblem(null)
    try {
      await onRemove(link.id)
    } catch (err) {
      setProblem(`The link was not removed: ${err?.message || err}`)
    }
  }

  return (
    <>
      {rows.length === 0 ? (
        <p className="rb-mentioned-in-label">No web links yet</p>
      ) : (
        <ul className="rb-mentioned-in-list">
          {rows.map(link => {
            const name = link.label || link.url || 'Untitled link'
            const href = webLinkHref(link.url)
            return (
              <li key={link.id} className="rb-mentioned-in-row">
                {/* Cut short on one line (an address has no space to wrap
                    at), the whole address on hover. */}
                {href ? (
                  <a href={href} target="_blank" rel="noopener noreferrer" className="rb-mention-link min-w-0 truncate" title={link.url}>
                    {name}
                  </a>
                ) : (
                  <span className="min-w-0 truncate" title={link.url || undefined}>{name}</span>
                )}
                <GatedAction allowed={canChange} reason={reason}>
                  <IconButton size="sm" Icon={X} title={`Remove the link ${name}`} onClick={() => remove(link)} />
                </GatedAction>
              </li>
            )
          })}
        </ul>
      )}
      <GatedAction allowed={canChange} reason={reason} display="block">
        <div className="rb-task-prop-grid">
          <Field label="Address">
            <Input size="sm" value={draft.url} placeholder="https://"
              onChange={(v) => { setDraft(d => ({ ...d, url: v })); setProblem(null) }}
              onKeyDown={(e) => { if (e.key === 'Enter') add() }} />
          </Field>
          <Field label="Label (optional)">
            <Input size="sm" value={draft.label} placeholder="Shown in place of the address"
              onChange={(v) => { setDraft(d => ({ ...d, label: v })); setProblem(null) }}
              onKeyDown={(e) => { if (e.key === 'Enter') add() }} />
          </Field>
          <div>
            <Button size="sm" Icon={Plus} onClick={add} disabled={busy}>Add link</Button>
          </div>
        </div>
      </GatedAction>
      {problem && <p className="rb-item-tags-error" role="alert">{problem}</p>}
    </>
  )
}
