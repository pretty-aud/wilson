// =============================================================================
// The Pipeline's data over the app's one signed-in cloud client.
//
// Every request carries the person's own token: the database's rules decide
// what they read and change. Signed out, every call says so in words.
//
// The client is reached on the first request, not when this module loads:
// the Dashboard and the project screens import the Pipeline's parts, and
// importing them must not build a cloud client (a test that mounts those
// screens, or a build with no cloud settings, has none to build).
// =============================================================================

import { createPipelineData } from './pipelineData'

async function signedInClient() {
  try {
    const { supabase } = await import('../../cloud/auth/supabaseClient')
    const { data } = await supabase.auth.getSession()
    return data?.session ? supabase : null
  } catch {
    return null
  }
}

export const cloudPipelineData = createPipelineData({ getClient: signedInClient })
