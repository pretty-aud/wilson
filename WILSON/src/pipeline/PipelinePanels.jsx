// =============================================================================
// The Pipeline pane's side panels and live changes, for everything inside it:
//   usePipelinePanels()  { openClient(id), openProject(id), closePanel() }
//                        a name anywhere in the pane opens its panel
//   usePipelineLive()    a number per table that moves at each live change
//                        (ids only, never an amount): a reader puts it in its
//                        effect's dependencies and reads again
// =============================================================================

import { createContext, useContext } from 'react'

export const PipelinePanelsContext = createContext(null)
export const PipelineLiveContext = createContext(null)

const NO_PANELS = Object.freeze({ openClient: () => {}, openProject: () => {}, closePanel: () => {} })
const NO_LIVE = Object.freeze({})

export function usePipelinePanels() {
  return useContext(PipelinePanelsContext) || NO_PANELS
}

/** `{ clients, client_links, project_deals, project_payments, project_links, workspace_table_views, ... }` */
export function usePipelineLive() {
  return useContext(PipelineLiveContext) || NO_LIVE
}
