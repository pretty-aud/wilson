// =============================================================================
// Where a side panel's notes tabs mount (Notes, AI memory, My notes, History):
// the client's panel and the project's panel each draw this at their foot.
// Each tab is drawn only for the people who may read it, and asks for nothing
// otherwise (build 5's ItemNotesTabs). The company's pipeline topic moves a
// number per table; a notes page open here reads itself again when its
// table's number moves and nothing on it is unsaved.
// =============================================================================

import { usePipelineLive } from '../PipelinePanels'
import { ItemNotesTabs } from '../notes/ItemNotesTabs'

/**
 * @param {object} p
 * @param {'client'|'project'} p.kind
 * @param {string} p.id   the client's or the project's id
 */
export function NotesSlot({ kind, id }) {
  const live = usePipelineLive()
  if (!id) return null
  return (
    <div className="pipe-section">
      <ItemNotesTabs
        key={`${kind}:${id}`}
        kind={kind}
        id={id}
        live={(kind === 'project' ? live.project_notes : live.client_notes) || 0}
      />
    </div>
  )
}
