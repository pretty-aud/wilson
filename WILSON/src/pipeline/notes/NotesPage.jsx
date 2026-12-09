// =============================================================================
// NotesPage — one plain-markdown notes page: read through the app's markdown
// renderer, written in the kit's text area (the assistant's track, build 5).
//
// A page that may be written opens as it reads, with Edit; an empty one opens
// ready to write ("Write here"). While writing, the line under the box says
// Saved, Not saved yet, Saving or Not saved; a failed save keeps the text and
// offers Try again. Done, leaving the box, or Escape saves and returns to the
// page as it reads. Escape never throws away what was typed: the kit's text
// area puts back the text it had when focused, which here would undo minutes
// of autosaved writing, so this page answers Escape itself.
//
// The caller gives each page its own React key (useNotesPage: one page per
// instance).
// =============================================================================

import { memo, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import AnswerLink from '../../components/AnswerLink'
import { TextArea } from '../../ui/TextArea'
import { Button } from '../../ui/Button'
import { Banner } from '../../ui/Banner'
import { Loading } from '../../ui/Loading'
import { EmptyState } from '../../ui/EmptyState'
import { formatHistoryTimestamp } from '../../tools/rabbit_v0.1.0/components/editHistoryFormat'
import { useNotesPage, SAVE_WORDS } from './useNotesPage'
import { caretAfter } from './notesMerge'

// A picture in a page is drawn as its link: an image would load its address
// from outside each time anyone reads the page. A line break typed inside a
// paragraph stays a line break (markdown alone would fold it into a space):
// people write notes a line at a time.
const PARAGRAPH = { whiteSpace: 'pre-wrap' }
const MD_COMPONENTS = {
  a: AnswerLink,
  img: ({ node: _node, src, alt }) => <AnswerLink href={src}>{alt || src || 'image'}</AnswerLink>,
  p: ({ node: _node, ...props }) => <p style={PARAGRAPH} {...props} />,
}

/**
 * A page's text as it reads: markdown, links through AnswerLink, pictures as
 * links. Parsed again only when the text changes, and then when there is
 * time: a key typed in another view of the page never waits on it.
 */
export const MarkdownView = memo(function MarkdownView({ text }) {
  const shown = useDeferredValue(text)
  return useMemo(() => (
    <div className="lesson-content">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={MD_COMPONENTS}>{shown}</ReactMarkdown>
    </div>
  ), [shown])
})

/** "Saved by Dana, Dec 9, 2026, 9:04 AM": the verb, the name when it is known, the time. */
export function savedByLine(meta, nameOf, verb = 'Saved') {
  if (!meta?.updatedAt) return null
  const who = meta.updatedBy ? nameOf?.(meta.updatedBy) : null
  return `${verb}${who ? ` by ${who}` : ''}, ${formatHistoryTimestamp(meta.updatedAt)}`
}

// The line under a page that may be written. "Saved" carries who and when once
// the page has been saved at all; a page nobody saved yet says nothing.
function SaveLine({ state, error, onRetry, meta, nameOf }) {
  if (state === 'failed') {
    return (
      <div role="alert" className="flex items-center gap-2 flex-wrap">
        <span className="text-dense font-semibold" style={{ color: 'var(--color-danger)' }}>
          {SAVE_WORDS.failed}{error ? `: ${error}` : ''}
        </span>
        <Button variant="secondary" size="sm" onClick={onRetry}>Try again</Button>
      </div>
    )
  }
  const words = state === 'saved' ? savedByLine(meta, nameOf) : SAVE_WORDS[state]
  if (!words) return null
  return <p className="text-caption" style={{ color: 'var(--color-ink-3)' }}>{words}</p>
}

export function NotesPage({
  pageKey,
  load,
  save,
  canWrite = true,
  label = 'Notes',
  emptyTitle = 'Nothing written here yet.',
  readVerb = 'Last saved',
  nameOf = null,
  // A number that moves when the page may have changed elsewhere (a live
  // event): the page is read again, quietly, if nothing here is unsaved.
  live = 0,
}) {
  const areaRef = useRef(null)
  const editRef = useRef(null)
  const caretRef = useRef(null)
  const [editing, setEditing] = useState(false)
  const [returnFocus, setReturnFocus] = useState(false)

  const page = useNotesPage({
    pageKey,
    load,
    save,
    // A merge replaced the text under the caret: keep the caret beside what it was beside.
    onReplace: (before, after) => {
      const el = areaRef.current
      if (el && globalThis.document?.activeElement === el) caretRef.current = caretAfter(before, after, el.selectionStart)
    },
  })

  useLayoutEffect(() => {
    const at = caretRef.current
    if (at == null || !areaRef.current) return
    caretRef.current = null
    areaRef.current.setSelectionRange(at, at)
  }, [page.text])

  useEffect(() => {
    if (!returnFocus) return
    setReturnFocus(false)
    editRef.current?.focus()
  }, [returnFocus])

  const { refresh } = page
  useEffect(() => {
    if (live) refresh()
  }, [live]) // eslint-disable-line react-hooks/exhaustive-deps

  if (page.status === 'loading') return <Loading label="Opening notes" />
  if (page.status === 'absent') {
    return <EmptyState compact title={page.loadError} body="This page opens once the database has the notes pages." />
  }
  if (page.status === 'error') {
    return (
      <Banner tone="danger" action={<Button variant="secondary" size="sm" onClick={page.reload}>Try again</Button>}>
        Could not open this page: {page.loadError}
      </Banner>
    )
  }

  const writing = canWrite && (editing || page.text === '')
  const readLine = savedByLine(page.meta, nameOf, readVerb)

  const done = () => {
    page.flush()
    setEditing(false)
    setReturnFocus(true)
    // An empty page stays a box to write in: leave it, so the next Escape
    // reaches the panel.
    if (page.text === '') areaRef.current?.blur()
  }

  if (!writing) {
    return (
      <div className="flex flex-col gap-2">
        {canWrite && (
          <div className="flex items-center justify-end">
            <Button ref={editRef} variant="secondary" size="sm" onClick={() => setEditing(true)}>Edit</Button>
          </div>
        )}
        {page.text ? <MarkdownView text={page.text} /> : <EmptyState compact title={emptyTitle} />}
        {canWrite
          ? <SaveLine state={page.saveState} error={page.saveError} onRetry={page.retry} meta={page.meta} nameOf={nameOf} />
          : (readLine && <p className="text-caption" style={{ color: 'var(--color-ink-3)' }}>{readLine}</p>)}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      {editing && (
        <div className="flex items-center justify-end">
          <Button variant="secondary" size="sm" onClick={done}>Done</Button>
        </div>
      )}
      {/* Escape is the page's own while writing (see the head of this file):
          it saves and closes the box, and never reaches the kit's put-back.
          Not writing (an empty page nobody started), it is left alone. */}
      <div
        onKeyDownCapture={(e) => {
          if (e.key !== 'Escape' || !editing) return
          e.preventDefault()
          e.stopPropagation()
          done()
        }}
      >
        <TextArea
          ref={areaRef}
          value={page.text}
          onChange={(value) => { setEditing(true); page.setText(value) }}
          onFocus={() => setEditing(true)}
          onBlur={page.flush}
          rows={14}
          placeholder="Write here"
          aria-label={label}
          autoFocus={editing}
        />
      </div>
      <SaveLine state={page.saveState} error={page.saveError} onRetry={page.retry} meta={page.meta} nameOf={nameOf} />
    </div>
  )
}
