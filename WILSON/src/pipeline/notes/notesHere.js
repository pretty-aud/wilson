// =============================================================================
// notesHere — whether notes can be kept where a person is (the assistant's
// track, build 5): signed in, with R.A.B.B.I.T. on the cloud store, where
// the notes pages live with the project. A project kept on this computer has
// none. Kept apart from the notes screens so that the places that only ask
// this (a Summary card, a toolbar's button) load nothing else.
// =============================================================================

export function notesHere(rabbit, perms) {
  return !!perms?.userId && rabbit?.adapterMode === 'supabase'
}

export const NOTES_NEED_CLOUD = 'Notes need the cloud: they are kept in your company\'s workspace.'

/** The notes panel's module, loaded on its first opening (LazyPart's `load`). */
export const loadNotesPanel = () => import('./NotesPanel')
