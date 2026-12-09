// =============================================================================
// ChatBoxParts — what the assistant adds to the pet's chat panel: the
// paperclip, the chips of the files waiting to go, the file names under a sent
// message, and what sits under a reply (the Undo line, the card that waits for
// a yes, Continue, Open D.O.G. with this). Drawn in the panel's own colours,
// which PetCompanion hands in as `theme`.
// =============================================================================

import { useRef } from 'react'
import { Paperclip, X, RotateCw, FileText } from 'lucide-react'
import { CHAT_FILE_ACCEPT, chatFileSize, chatFileWords } from '../../supabase/functions/_shared/chatFileLimits.ts'

// Nothing here imports the client of the server or the database: the panel
// that draws these parts loads with the pet, on every page.

/** What the "What changed?" button asks, after a reply the server cut off. */
export const ASK_WHAT_CHANGED = 'What did you change in the reply that stopped?'

/** "1 change saved." / "3 changes saved." */
export function savedWords(n) {
  return `${n} ${n === 1 ? 'change' : 'changes'} saved.`
}

const DANGER = (dark) => (dark ? '#fca5a5' : '#991b1b')

/** The paperclip beside Send, with its hidden picker. Greyed, with the reason, when files cannot be attached. */
export function AttachButton({ onFiles, blocked, disabled, theme }) {
  const input = useRef(null)
  const why = blocked || ''
  return (
    <>
      <button
        type="button"
        onClick={() => input.current?.click()}
        disabled={!!blocked || disabled}
        className="p-2 rounded-sm border-2 hover:opacity-80 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        style={{ borderColor: `${theme.accent}40`, color: theme.accent }}
        title={why || 'Attach files'}
        aria-label={why ? `Attach files: ${why}` : 'Attach files'}
      >
        <Paperclip className="w-4 h-4" />
      </button>
      <input
        ref={input}
        type="file"
        multiple
        accept={CHAT_FILE_ACCEPT}
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => { onFiles(e.target.files); e.target.value = '' }}
      />
    </>
  )
}

function chipState(c) {
  if (c.status === 'reading') return 'reading'
  if (c.status === 'uploading') return 'uploading'
  if (c.status === 'refused') return 'not sent'
  if (c.status === 'failed') return 'failed'
  return chatFileSize(c.size)
}

/** The files waiting to go, above the text box. Problems are spelled out under the row. */
export function FileChips({ chips, onRemove, onRetry, theme }) {
  if (!chips?.length) return null
  const problems = chips.filter((c) => c.status === 'refused' || c.status === 'failed')
  const notes = chips.filter((c) => c.status === 'ready' && c.cut)
  return (
    <div className="px-2 pt-2 shrink-0" data-chat-chips="">
      <div className="flex gap-1.5 overflow-x-auto pb-1" role="list" aria-label="Files to send">
        {chips.map((c) => {
          const bad = c.status === 'refused' || c.status === 'failed'
          return (
            <div
              key={c.id}
              role="listitem"
              className="flex items-center gap-1 pl-2 pr-1 py-0.5 border rounded-sm text-[11px] font-mono whitespace-nowrap shrink-0"
              style={{ borderColor: bad ? DANGER(theme.isDarkPage) : `${theme.accent}60`, color: bad ? DANGER(theme.isDarkPage) : theme.accent }}
              title={c.message || c.name}
            >
              <FileText className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span className="max-w-[9rem] truncate">{c.name}</span>
              <span className="opacity-70">{chipState(c)}</span>
              {c.status === 'failed' && (
                <button type="button" onClick={() => onRetry(c.id)} className="p-0.5 hover:opacity-70" aria-label={`Try again: ${c.name}`} title="Try again">
                  <RotateCw className="w-3 h-3" />
                </button>
              )}
              <button type="button" onClick={() => onRemove(c.id)} className="p-0.5 hover:opacity-70" aria-label={`Remove ${c.name}`} title="Remove">
                <X className="w-3 h-3" />
              </button>
            </div>
          )
        })}
      </div>
      <div aria-live="polite" className="text-[11px] font-mono leading-snug">
        {problems.map((c) => (
          <div key={c.id} style={{ color: DANGER(theme.isDarkPage) }}>
            {c.message}
            {c.status === 'failed' && (
              <button type="button" onClick={() => onRetry(c.id)} className="ml-1 underline underline-offset-2 hover:opacity-70">Try again</button>
            )}
          </div>
        ))}
        {notes.map((c) => (
          <div key={c.id} style={{ color: theme.accent, opacity: 0.7 }}>{c.name}: {chatFileWords().textCut}</div>
        ))}
      </div>
    </div>
  )
}

/** The file names a sent message carried, under its text. */
export function SentFiles({ files }) {
  if (!files?.length) return null
  return (
    <ul className="mt-1 text-[11px] opacity-80 space-y-0.5" aria-label="Attached files">
      {files.map((f, i) => (
        <li key={i} className="flex items-center gap-1"><FileText className="w-3 h-3 shrink-0" aria-hidden="true" />{f.name}</li>
      ))}
    </ul>
  )
}

/** What sits under one reply of the assistant. */
export function ReplyExtras({ msg, last, busy, onUndo, onReply, onContinue, onOpenDog, theme }) {
  const linkStyle = { color: theme.isDarkPage ? '#fb923c' : '#7c2d12' }
  const n = msg.changes?.length || 0
  const u = msg.undoState
  return (
    <div className="mt-1.5 space-y-1.5 text-xs">
      {msg.errorText && (
        <div style={{ color: DANGER(theme.isDarkPage) }}>{msg.errorText}</div>
      )}
      {(msg.warnings || []).map((w, i) => {
        const label = (msg.changes || []).find((c) => c.id === w.id)?.label
        return <div key={`w${i}`}>{label ? `${label}: a` : 'A'} task it depends on is not finished.</div>
      })}
      {n > 0 && (
        <div className="flex flex-wrap items-center gap-x-1.5">
          <span>{savedWords(n)}</span>
          {msg.undo && !u && (
            <button type="button" onClick={() => onUndo(msg.id)} className="underline underline-offset-2 font-bold hover:opacity-70" style={linkStyle}>
              Undo
            </button>
          )}
        </div>
      )}
      {msg.undoError && !u && (
        <div style={{ color: DANGER(theme.isDarkPage) }}>{msg.undoError}</div>
      )}
      {u && (
        <div aria-live="polite" style={u.failed ? { color: DANGER(theme.isDarkPage) } : undefined}>{u.text}</div>
      )}
      {msg.pending && last && (
        <div className="border rounded-sm px-2 py-1.5" style={{ borderColor: `${theme.accent}60` }}>
          <div className="mb-1">
            {msg.pending.kind === 'plan'
              ? `The plan: ${msg.pending.count ?? ''} ${msg.pending.count === 1 ? 'change' : 'changes'}${msg.pending.label ? `, ${msg.pending.label}` : ''}. Go ahead?`
              : `Delete ${msg.pending.label || 'this'}${msg.pending.count > 1 ? ` (${msg.pending.count})` : ''}?`}
          </div>
          <div className="flex gap-1.5">
            <button type="button" disabled={busy} onClick={() => onReply('yes')} className="px-2 py-0.5 border-2 rounded-sm font-bold disabled:opacity-40" style={{ borderColor: theme.accent }}>
              {msg.pending.kind === 'plan' ? 'Yes, go ahead' : 'Yes, delete'}
            </button>
            <button type="button" disabled={busy} onClick={() => onReply('no')} className="px-2 py-0.5 border rounded-sm disabled:opacity-40" style={{ borderColor: `${theme.accent}60` }}>
              No
            </button>
          </div>
        </div>
      )}
      {msg.checkChanges && last && (
        <button type="button" disabled={busy} onClick={() => onReply(ASK_WHAT_CHANGED)} className="underline underline-offset-2 font-bold hover:opacity-70 disabled:opacity-40" style={linkStyle}>
          What changed?
        </button>
      )}
      {msg.more && last && (
        <button type="button" disabled={busy} onClick={() => onContinue()} className="underline underline-offset-2 font-bold hover:opacity-70 disabled:opacity-40" style={linkStyle}>
          Continue
        </button>
      )}
      {(msg.actions || []).map((a, i) => (
        <button key={i} type="button" onClick={() => onOpenDog(a)} className="block underline underline-offset-2 font-bold hover:opacity-70 text-left" style={linkStyle}>
          Open D.O.G. with this{a.files?.length ? ` and ${a.files.length === 1 ? 'its file' : `its ${a.files.length} files`}` : ''}
        </button>
      ))}
    </div>
  )
}
