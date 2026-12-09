// =============================================================================
// _shared/assistant/refusals.ts: every refusal a caller must be able to show,
// by code, with the sentence the screen or the assistant uses. The codes are
// the contract's (CONTRACT_ASSISTANT section 4); the chat box shows the
// sentences of the first group as they are.
// =============================================================================

/** Before a turn starts: an ordinary JSON answer with this status. */
export const BEFORE_TURN = Object.freeze({
  not_signed_in: { status: 401, sentence: 'Sign in to use the assistant.' },
  not_a_member: { status: 403, sentence: 'You are not an active member of this company.' },
  assistant_off: { status: 403, sentence: 'The assistant is switched off for this company. An admin can switch it on in Settings.' },
  no_model: { status: 503, sentence: 'No model is set for the assistant. An admin can set one in Settings.' },
  no_key: { status: 503, sentence: "The company's AI key is not working. An admin can check it in Settings." },
  bad_request: { status: 400, sentence: 'That message could not be sent.' },
  too_large: { status: 413, sentence: 'That is too much to send at once. Send fewer or smaller files.' },
  file_not_found: { status: 400, sentence: 'One of the files is no longer there. Attach it again.' },
  files_off: { status: 403, sentence: 'An admin has switched attached files off for the assistant.' },
  turn_not_found: { status: 404, sentence: 'There is nothing of yours to take back in that reply.' },
  already_undone: { status: 409, sentence: 'That was already taken back.' },
  server_error: { status: 500, sentence: 'Something went wrong on the server. Nothing was changed.' },
} as const)

export type BeforeTurnCode = keyof typeof BEFORE_TURN

/** A turn that ends early: `done.error`. Changes already made stay listed, with Undo. */
export const TURN_ERRORS = Object.freeze({
  model_unavailable: 'The AI service is busy. Try again in a minute.',
  model_refused: 'The assistant cannot help with that.',
  no_key: "The company's AI key stopped working during the reply.",
  server_error: 'Something went wrong on the server.',
  image_too_big: 'One of the pictures is larger than the AI service takes (8000 pixels on a side). Send a smaller copy.',
} as const)

export type TurnErrorCode = keyof typeof TURN_ERRORS

/** Inside a turn: handed to the model as a tool's result, and listed in `done.refusals`. */
export const TOOL_REFUSALS = Object.freeze({
  not_allowed: 'Your role does not allow that here.',
  not_yours: 'You can change only things assigned to you.',
  not_here: 'That is not shared in this place. Ask in a direct message, or in the app.',
  out_of_scope: 'This channel is linked to another project or client.',
  not_found: 'There is no such thing, or not one you can open.',
  bad_value: 'That value is not one of the allowed ones.',
  unknown_field: 'That is not a field the assistant can set.',
  duplicate: 'One with that name already exists there.',
  needs_yes: 'Deleting waits for a yes in your next message.',
  plan_first: 'More than ten changes from a file wait for a yes to the plan.',
  expired: 'That request expired. Ask again.',
  no_trash: 'Scenes, shots, levels and experiences have no Trash yet, so the assistant does not delete them.',
  not_yet: 'The assistant cannot do that yet. Do it in the app.',
  changed_meanwhile: 'It was changed by someone else meanwhile. Read it again first.',
  db_refused: 'WILSON refused that change.',
  switched_off: 'An admin has switched that kind of data off for the assistant.',
  not_ready: 'That part of WILSON is not on this server yet.',
} as const)

export type RefusalCode = keyof typeof TOOL_REFUSALS

/** Who can do a thing the person cannot, in words, by the kind of action. */
export const WHO_CAN = Object.freeze({
  money: 'An admin or this project\'s manager can.',
  manager: 'A project manager, a company manager or an admin can.',
  admin: 'An admin can.',
  staff: 'A reviewer, a project manager, a company manager or an admin can.',
} as const)
