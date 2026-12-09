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
//
// Dev fixtures (dev builds only): the fixtures' in-memory stand-in (build
// 3's pipelineFixtures.js, under the dev folder) answers every call in place of the
// database, so the Pipeline can be seen with no database and nothing leaves
// the page. A production build drops it with DEV.
// =============================================================================

import { createPipelineData } from './pipelineData'
import { devFixtures } from '../../dev/devFixtures'

async function signedInClient() {
  try {
    const { supabase } = await import('../../cloud/auth/supabaseClient')
    const { data } = await supabase.auth.getSession()
    return data?.session ? supabase : null
  } catch {
    return null
  }
}

const live = createPipelineData({ getClient: signedInClient })

const fixturePipeline = () => (import.meta.env.DEV ? devFixtures()?.pipeline?.api ?? null : null)

/** The app's Pipeline calls: the database, as the signed-in person. */
export const cloudPipelineData = Object.fromEntries(Object.keys(live).map((name) => [
  name,
  (...args) => (fixturePipeline() || live)[name](...args),
]))
