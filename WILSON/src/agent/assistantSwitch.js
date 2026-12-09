// =============================================================================
// assistantSwitch — the one switch between the pet's two roads, for as long as
// both exist.
//
// On: the chat box talks to the assistant on the server (assistant-chat), with
// files, Undo and the rest (src/agent/useAssistantChat.js).
// Off: the old talk-only road, the model called through ai-proxy with the
// companion prompt (App.jsx's sendChat).
//
// The old road goes, with this switch, in the change that follows the server's
// endpoint onto every environment. Until then it is off unless a build says
// VITE_ASSISTANT_CHAT=on.
// =============================================================================

export const ASSISTANT_CHAT = import.meta.env.VITE_ASSISTANT_CHAT === 'on'
