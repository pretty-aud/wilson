// =============================================================================
// Which data module the Pipeline's screens use: the cloud's, unless a
// provider above hands them another (a test's fake that records its calls).
// =============================================================================

import { createContext, useContext } from 'react'
import { cloudPipelineData } from './cloudPipelineData'

const PipelineDataContext = createContext(null)

export function PipelineDataProvider({ value, children }) {
  return <PipelineDataContext.Provider value={value}>{children}</PipelineDataContext.Provider>
}

/** The data module for this screen: the provider's, else the cloud's. */
export function usePipelineData() {
  return useContext(PipelineDataContext) || cloudPipelineData
}
