// =============================================================================
// MyNotesTab — "My notes": one page per person per project (the assistant's
// track, build 5).
//
// The person reads and writes their own page. Above the text, always, word
// for word, her answer to the question of what a person is told:
//
//   "Admins of your company can read this page. Each time one does, it is logged."
//
// An admin also gets "Whose notes": the people who keep a page on the project
// (asked of the database with no text, and not logged). Choosing one in the
// list only chooses; "Read this page" is what calls the logged door,
// personal_note_read_as_admin, which writes a line in the company log before
// it hands the page over. That press is the ONLY thing that calls it: a list
// moved with the arrow keys opens nobody's page, reading your own page never
// calls it, and nobody but an admin is offered it. Another person's page is
// read, never written.
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import { Select } from '../../ui/Select'
import { Button } from '../../ui/Button'
import { Banner } from '../../ui/Banner'
import { Loading } from '../../ui/Loading'
import { EmptyState } from '../../ui/EmptyState'
import { NotesPage, MarkdownView, savedByLine } from './NotesPage'
import { notesApi } from './notesApi'

export const STANDING_LINE = 'Admins of your company can read this page. Each time one does, it is logged.'

function WhoseNotes({ projectId, api, me, opened, onRead, onMine, nameOf, namesReady }) {
  const [people, setPeople] = useState(null)
  const [error, setError] = useState(null)
  const [choice, setChoice] = useState(opened)

  useEffect(() => {
    let live = true
    setPeople(null)
    setError(null)
    api.listPagesForAdmin(projectId).then(
      (rows) => { if (live) setPeople(rows.filter((r) => r.userId && r.userId !== me)) },
      (err) => { if (live) setError(err?.absent ? null : (err?.message || String(err))) },
    )
    return () => { live = false }
  }, [api, projectId, me])

  if (error) {
    return <p className="text-caption" style={{ color: 'var(--color-ink-3)' }}>Could not list who else keeps a page here: {error}</p>
  }
  const options = (people || []).map((p) => ({ value: p.userId, label: nameOf(p.userId) || 'Former member' }))
  const pick = (value) => {
    setChoice(value)
    if (value == null) onMine()
  }
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <label className="flex items-center gap-2">
        <span className="text-label uppercase" style={{ color: 'var(--color-ink-3)' }}>Whose notes</span>
        <Select
          size="sm"
          value={choice}
          onChange={pick}
          options={options}
          placeholder="My notes"
          disabled={!people?.length || !namesReady}
          aria-label="Whose notes"
        />
      </label>
      {choice != null && choice !== opened && (
        <Button variant="secondary" size="sm" onClick={() => onRead(choice)}>Read this page</Button>
      )}
      {people && people.length === 0 && (
        <span className="text-caption" style={{ color: 'var(--color-ink-3)' }}>Nobody else keeps a page on this project.</span>
      )}
    </div>
  )
}

export function MyNotesTab({ projectId, perms, nameOf = () => null, namesReady = true, api = notesApi }) {
  const me = perms?.userId ?? null
  const isAdmin = perms?.role === 'admin'
  const [whose, setWhose] = useState(null)
  const [other, setOther] = useState(null)
  const readRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const backToMine = useCallback(() => {
    readRef.current++
    setWhose(null)
    setOther(null)
  }, [])

  // The admin's press of "Read this page": the one caller of the logged door.
  const readPage = useCallback(async (userId) => {
    if (!isAdmin || !userId || userId === me) return backToMine()
    const seq = ++readRef.current
    setWhose(userId)
    setOther({ loading: true })
    try {
      const page = await api.readPageAsAdmin(projectId, userId)
      if (mountedRef.current && seq === readRef.current) setOther({ page })
    } catch (err) {
      if (mountedRef.current && seq === readRef.current) setOther({ error: err?.message || String(err) })
    }
    return undefined
  }, [api, isAdmin, me, projectId, backToMine])

  if (!me) return null
  const name = whose ? (nameOf(whose) || 'This person') : null

  return (
    <div className="flex flex-col gap-3">
      <p className="text-dense" style={{ color: 'var(--color-ink-2)' }}>{STANDING_LINE}</p>
      {isAdmin && (
        <WhoseNotes
          projectId={projectId}
          api={api}
          me={me}
          opened={whose}
          onRead={readPage}
          onMine={backToMine}
          nameOf={nameOf}
          namesReady={namesReady}
        />
      )}
      {whose == null ? (
        <NotesPage
          key={`mine:${projectId}:${me}`}
          pageKey={`mine:${me}:${projectId}`}
          load={() => api.readMyPage(projectId, me)}
          save={(baseRevision, body) => api.saveMyPage({ projectId, baseRevision, body })}
          label="My notes"
          nameOf={nameOf}
        />
      ) : other?.loading ? (
        <Loading label="Opening notes" />
      ) : other?.error ? (
        <Banner tone="danger">Could not open {name}&apos;s page: {other.error}</Banner>
      ) : !other?.page ? (
        <EmptyState compact title={`${name} has no notes page on this project.`} />
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-caption" style={{ color: 'var(--color-ink-3)' }}>
            {`You are reading ${name}'s page. Your reading is in the company log.`}
          </p>
          {other.page.body ? <MarkdownView text={other.page.body} /> : <EmptyState compact title="Nothing written here yet." />}
          {savedByLine(other.page, nameOf, 'Last saved') && (
            <p className="text-caption" style={{ color: 'var(--color-ink-3)' }}>{savedByLine(other.page, nameOf, 'Last saved')}</p>
          )}
        </div>
      )}
    </div>
  )
}
