// ============================================================
// Settings — agentSkillRegistry
// ============================================================
//
// From RABBIT v0.6 onward, all tool agent system prompts live in
// this registry. (R.A.B.B.I.T.'s planned entry is gone: the assistant on
// the server works on projects, and its prompt lives there.) When adding a new tool with an agent, create an
// `{toolname}AgentPrompt.js` file in the tool's `agent/` folder
// and import it here. Do NOT inline agent prompts inside tool
// components or AgentProvider.jsx.
//
// The registry has two layers:
//
//   1. AGENT_SKILL_REGISTRY  — per-tool { displayName, systemPrompt,
//      toolSchema, skills: [...] }. The Agent Skills section reads
//      from here for both the prompt editor (top) and the per-skill
//      checkbox grid (bottom).
//
//   2. Effective prompts — `getEffectivePrompt(toolName, overrides)`
//      merges baked-in defaults with the user's edits stored in
//      `userData/otter-data/agent-skills.json` (loaded by SettingsPage
//      via /api/agent-skills). The agent runtime uses this getter so
//      future skills can be added without hardcoding.

import { otterAgentPrompt } from '../../tools/otter_v0.3.1/agent/otterAgentPrompt'

export const AGENT_SKILL_REGISTRY = {
  otter: {
    label: otterAgentPrompt.displayName,
    description: 'Lesson editing, subject generation, and course generation.',
    systemPrompt: otterAgentPrompt.systemPrompt,
    toolSchema:   otterAgentPrompt.toolSchema,
    skills: [
      {
        id: 'edit',
        label: 'Edit lesson content',
        description: 'Apply small text-level edits to a lesson with diff review.',
        defaultEnabled: true,
      },
      {
        id: 'bulk_edit',
        label: 'Bulk edits across lessons',
        description: 'Walk multiple lessons in one pass — reviewed one diff at a time.',
        defaultEnabled: true,
      },
      {
        id: 'generate_subject',
        label: 'Generate a new subject',
        description: 'Create a brand-new subject card with full lessons + hotkeys.',
        defaultEnabled: true,
      },
      {
        id: 'generate_course',
        label: 'Generate a new course',
        description: 'Create a software/language course with 5-10 subject stubs.',
        defaultEnabled: true,
      },
    ],
  },
}

export const AGENT_SKILL_TOOLS = Object.keys(AGENT_SKILL_REGISTRY)

/**
 * The shape stored in `userData/otter-data/agent-skills.json`:
 *
 *   {
 *     [toolName]: {
 *       systemPromptOverride: string | null,
 *     }
 *   }
 *
 * The user toggles for individual skill IDs continue to live under
 * `otter-settings.json -> agentSkills` (separate concern, separate file).
 */

/**
 * Compute the default enabled-skill set for every tool. Used as the
 * fallback when settings are missing the `agentSkills` block.
 */
export function defaultAgentSkillsState() {
  const out = {}
  for (const toolName of AGENT_SKILL_TOOLS) {
    out[toolName] = AGENT_SKILL_REGISTRY[toolName].skills
      .filter(s => s.defaultEnabled)
      .map(s => s.id)
  }
  return out
}

/**
 * `state` shape: `{ otter: ['edit', ...], rabbit: ['create_phase', ...] }`.
 */
export function isSkillEnabled(state, toolName, skillId) {
  if (!state?.[toolName]) {
    return AGENT_SKILL_REGISTRY[toolName]?.skills.find(s => s.id === skillId)?.defaultEnabled ?? false
  }
  return state[toolName].includes(skillId)
}

/**
 * Resolve the effective system prompt for a given tool, layering
 * the user's persisted override on top of the baked-in default.
 *
 * @param {string} toolName
 * @param {{ [k: string]: { systemPromptOverride?: string|null } } | null} overrides
 * @returns {string}
 */
export function getEffectivePrompt(toolName, overrides) {
  const entry = AGENT_SKILL_REGISTRY[toolName]
  if (!entry) return ''
  const override = overrides?.[toolName]?.systemPromptOverride
  if (typeof override === 'string' && override.trim().length > 0) {
    return override
  }
  return entry.systemPrompt
}

/**
 * Convenience flat array (per §9.2 spec) for any UI that wants to
 * iterate prompt entries directly without keying by name.
 */
export const agentSkillRegistry = AGENT_SKILL_TOOLS.map(toolName => ({
  toolName,
  displayName: AGENT_SKILL_REGISTRY[toolName].label,
  systemPrompt: AGENT_SKILL_REGISTRY[toolName].systemPrompt,
  toolSchema:   AGENT_SKILL_REGISTRY[toolName].toolSchema,
}))
