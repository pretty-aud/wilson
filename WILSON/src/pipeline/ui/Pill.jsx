// =============================================================================
// Pill — one choice of a property (a client, a stage, an industry): a rounded
// label with a chevron, at most 22 characters wide, that opens the kit Popover
// holding a search box, the choices and, where the property allows it, a last
// row "New ...". The Tasks table's item picker's shape (views/TaskItemCells.jsx),
// for one value instead of a set.
//
// Keyboard: the pill is a button; in the card, the search box first, ↓ into the
// list, ↑ ↓ Home End move, Enter or Space chooses; Escape closes and gives focus
// back to the pill (the Popover's rules).
//
// Not allowed to change it: the pill is shown, greyed, with the reason
// (GatedAction). Nothing to show and nothing to change: the placeholder words.
// =============================================================================

import { useId, useMemo, useRef, useState } from 'react'
import { ChevronDown, Plus, Search, X } from 'lucide-react'
import { Popover } from '../../ui'
import GatedAction from '../../permissions/GatedAction'
import '../pipeline.css'

const fold = (s) => String(s ?? '').trim().toLowerCase()

/**
 * @param {object} p
 * @param {string|null} p.value          the chosen option's value
 * @param {Array<{value: string, label: string, tone?: string}>} p.options
 * @param {(value: string|null) => void} p.onChange
 * @param {string} p.label               what the property is ("Client"): the pill's and the card's name
 * @param {string} [p.placeholder]       the words with no value ("No client")
 * @param {string|null} [p.shownLabel]   the words for a value not among the options (a name not loaded yet)
 * @param {string|null} [p.hint]         shown with no value, as a hint (old free text)
 * @param {boolean} [p.allowed]          may change it; otherwise greyed with `reason`
 * @param {string} [p.reason]
 * @param {string|null} [p.clearLabel]   a first row that clears the value ("No stage")
 * @param {object|null} [p.create]       `{ words: (text) => string, onCreate: (text) => void }`: the last row "New ..."
 * @param {string|null} [p.footer]       one line under the list
 * @param {boolean} [p.loading]          the choices are on their way
 * @param {string|null} [p.error]        the choices could not be read
 * @param {() => void} [p.onOpen]        the card opened (read the choices then)
 */
export function Pill({
  value = null, options = [], onChange, label, placeholder = 'None', shownLabel = null, hint = null,
  allowed = true, reason = null, readOnly = false, clearLabel = null, create = null, footer = null,
  loading = false, error = null, onOpen = null, className = '',
}) {
  const [open, setOpen] = useState(false)
  const anchorRef = useRef(null)
  const chosen = options.find(o => o.value === value) || null
  const words = chosen?.label || (value ? shownLabel : null)
  const tone = chosen?.tone || null

  // Not known yet whether this person may change it (permissions on their
  // way): the words alone, not greyed. Grey says "not allowed", never "wait".
  if (readOnly) {
    return (
      <span className={`pipe-pill ${className}`.trim()} data-static="true" data-empty={words ? undefined : 'true'}
        data-tone={tone || undefined} title={words || hint || placeholder}>
        <span className="pipe-pill-words">{words || hint || placeholder}</span>
        <span className="sr-only">{label}</span>
      </span>
    )
  }

  const pill = (
    <button
      ref={anchorRef}
      type="button"
      className={`pipe-pill ${className}`.trim()}
      data-empty={words ? undefined : 'true'}
      data-hint={!words && hint ? 'true' : undefined}
      data-tone={tone || undefined}
      aria-haspopup="dialog"
      aria-expanded={open ? 'true' : 'false'}
      aria-label={`${label}: ${words || placeholder}`}
      title={words || hint || placeholder}
      onClick={() => {
        if (!allowed) return
        setOpen(o => !o)
        if (!open) onOpen?.()
      }}
    >
      <span className="pipe-pill-words">{words || (hint ? hint : placeholder)}</span>
      <ChevronDown aria-hidden="true" className="pipe-pill-chevron" />
    </button>
  )

  return (
    <>
      <GatedAction allowed={allowed} reason={reason}>{pill}</GatedAction>
      {open && allowed && (
        <Popover
          anchor={anchorRef.current}
          label={label}
          width={280}
          onClose={() => setOpen(false)}
        >
          <PillChoices
            label={label}
            value={value}
            options={options}
            clearLabel={clearLabel}
            create={create}
            footer={footer}
            loading={loading}
            error={error}
            onChoose={(v) => { setOpen(false); if (v !== value) onChange?.(v) }}
            onCreate={(text) => { setOpen(false); create?.onCreate(text) }}
          />
        </Popover>
      )}
    </>
  )
}

function PillChoices({ label, value, options, clearLabel, create, footer, loading, error, onChoose, onCreate }) {
  const [search, setSearch] = useState('')
  const [active, setActive] = useState(0)
  const listRef = useRef(null)
  const searchRef = useRef(null)
  const listId = useId()

  const q = fold(search)
  const rows = useMemo(() => {
    const list = []
    if (clearLabel && !q) list.push({ kind: 'clear', value: null, label: clearLabel })
    for (const o of options) if (!q || fold(o.label).includes(q)) list.push({ kind: 'option', ...o })
    // "New ..." only for words no choice already has (capitals and outer spaces ignored).
    if (create && q && !options.some(o => fold(o.label) === q)) {
      list.push({ kind: 'create', value: null, label: create.words(search.trim()) })
    }
    return list
  }, [options, q, search, clearLabel, create])
  const at = Math.min(active, Math.max(0, rows.length - 1))

  const rowAt = (i) => listRef.current?.querySelectorAll('[role="option"]')[i] || null
  const moveTo = (i) => {
    const n = Math.max(0, Math.min(rows.length - 1, i))
    setActive(n)
    rowAt(n)?.focus()
  }
  const pick = (row) => {
    if (row.kind === 'create') onCreate(search.trim())
    else onChoose(row.value)
  }
  // Enter in the search box takes the first row only once something is
  // typed (that row is drawn as the one Enter takes). With nothing typed it
  // does nothing: the first row may be the clear row, and an Enter that
  // opened the card must not unlink a client or drop a stage.
  function onSearchKey(e) {
    if (e.key === 'ArrowDown' && rows.length) { e.preventDefault(); moveTo(at) }
    else if (e.key === 'Enter') { e.preventDefault(); if (q && rows.length) pick(rows[at]) }
  }
  function onRowKey(e, i) {
    if (e.key === 'ArrowDown') { e.preventDefault(); moveTo(i + 1) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (i === 0) searchRef.current?.focus(); else moveTo(i - 1) }
    else if (e.key === 'Home') { e.preventDefault(); moveTo(0) }
    else if (e.key === 'End') { e.preventDefault(); moveTo(rows.length - 1) }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(rows[i]) }
  }

  return (
    <div className="pipe-pick">
      <div className="pipe-pick-search">
        <Search aria-hidden="true" className="pipe-pick-search-icon" />
        <input
          ref={searchRef}
          type="text"
          value={search}
          onChange={e => { setSearch(e.target.value); setActive(0) }}
          onKeyDown={onSearchKey}
          placeholder="Search…"
          aria-label={`Search ${label.toLowerCase()}`}
          aria-controls={listId}
          className="ui-input pipe-pick-input"
          data-size="sm"
        />
      </div>
      {error ? (
        <p className="pipe-pick-note" data-tone="danger" role="alert">{error}</p>
      ) : loading ? (
        <p className="pipe-pick-note">Loading…</p>
      ) : (
        <div ref={listRef} id={listId} className="pipe-pick-list" role="listbox" aria-label={label}>
          {rows.length === 0 ? (
            <p className="pipe-pick-note">{q ? 'No matches' : 'Nothing to choose yet'}</p>
          ) : rows.map((row, i) => (
            <div
              key={`${row.kind}:${row.value ?? row.label}`}
              role="option"
              aria-selected={row.kind === 'option' && row.value === value ? 'true' : 'false'}
              tabIndex={i === at ? 0 : -1}
              className="pipe-pick-row"
              data-kind={row.kind}
              data-tone={row.tone || undefined}
              data-enter={q && i === at ? 'true' : undefined}
              onClick={() => { setActive(i); pick(row) }}
              onKeyDown={(e) => onRowKey(e, i)}
            >
              {row.kind === 'create' && <Plus aria-hidden="true" className="pipe-pick-glyph" />}
              {row.kind === 'clear' && <X aria-hidden="true" className="pipe-pick-glyph" />}
              <span className="pipe-pick-name">{row.label}</span>
            </div>
          ))}
        </div>
      )}
      {footer && <p className="pipe-pick-foot">{footer}</p>}
    </div>
  )
}

export default Pill
