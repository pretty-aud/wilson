// =============================================================================
// Where a side panel's notes tabs mount (Notes, AI memory, My notes, History):
// the client's panel and the project's panel each draw this at their foot.
// It draws nothing until those tabs are mounted here; each tab is drawn only
// for the people who may read it, and asks for nothing otherwise.
// =============================================================================

/**
 * @param {object} p
 * @param {'client'|'project'} p.kind
 * @param {string} p.id   the client's or the project's id
 */
export function NotesSlot({ kind, id }) {
  void kind
  void id
  return null
}
