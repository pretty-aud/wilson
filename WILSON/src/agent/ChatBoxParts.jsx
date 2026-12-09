// =============================================================================
// ChatBoxParts — what the assistant adds to the pet's chat panel: the
// paperclip, the chips of the files waiting to go, the file names under a sent
// message, and what sits under a reply (the Undo line, the card that waits for
// a yes, Continue, What changed?, Open D.O.G. with this). Built from the kit
// (Button, IconButton) on the type scale; the panel's own colours come in as
// `theme`.
//
// Nothing here imports the client of the server or the database: the panel
// that draws these parts loads with the pet, on every page.
// =============================================================================

import { useRef } from 'react'
import { Paperclip, X, RotateCw, FileText } from 'lucide-react'
import { Button, IconButton } from '../ui'
import { CHAT_FILE_ACCEPT, CHAT_FILE_LIMITS, chatFileSize, chatFileWords } from '../../supabase/functions/_shared/chatFileLimits.ts'

/** What the "What changed?" button asks, after a reply the server cut off. */
export const ASK_WHAT_CHANGED = 'What did you change in the reply that stopped?'

/** "1 change saved." / "3 changes saved." */
export function savedWords(n) {
  return `${n} ${n === 1 ? 'change' : 'changes'} saved.`
}

const DANGER = (dark) => (dark ? '#fca5a5' : '#991b1b')
const surfaceOf = (theme) => (theme?.isDarkPage ? 'dark' : 'light')

/** The paperclip beside Send, with its hidden picker. Greyed, with the reason, when files cannot be attached. */
export function AttachButton({ onFiles, blocked, disabled, theme }) {
  const input = useRef(null)
  const why = blocked || ''
  return (
    <>
      <IconButton
        Icon={Paperclip}
        title={why || 'Attach files'}
        aria-label={why ? `Attach files: ${why}` : 'Attach files'}
        surface={surfaceOf(theme)}
        disabled={!!blocked || disabled}
        onClick={() => input.current?.click()}
      />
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
  // The turn reads the text files of one message only up to a length together.
  const textChars = chips
    .filter((c) => (c.status === 'uploading' || c.status === 'ready') && Number.isFinite(c.chars))
    .reduce((n, c) => n + c.chars, 0)
  const textCut = textChars > CHAT_FILE_LIMITS.textCharsTogether
  const surface = surfaceOf(theme)
  return (
    <div className="px-2 pt-2 shrink-0" data-chat-chips="">
      <div className="flex gap-1.5 overflow-x-auto pb-1" role="list" aria-label="Files to send">
        {chips.map((c) => {
          const bad = c.status === 'refused' || c.status === 'failed'
          return (
            <div
              key={c.id}
              role="listitem"
              className="flex items-center gap-1 pl-2 border rounded-control text-caption font-mono whitespace-nowrap shrink-0"
              style={{ borderColor: bad ? DANGER(theme.isDarkPage) : `${theme.accent}60`, color: bad ? DANGER(theme.isDarkPage) : theme.accent }}
              title={c.message || c.name}
            >
              <FileText className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span className="max-w-[9rem] truncate">{c.name}</span>
              <span>{chipState(c)}</span>
              {c.status === 'failed' && (
                <IconButton Icon={RotateCw} size="sm" surface={surface} title="Try again" aria-label={`Try again: ${c.name}`} onClick={() => onRetry(c.id)} />
              )}
              <IconButton Icon={X} size="sm" surface={surface} title="Remove" aria-label={`Remove ${c.name}`} onClick={() => onRemove(c.id)} />
            </div>
          )
        })}
      </div>
      <div aria-live="polite" className="text-caption font-mono">
        {problems.map((c) => (
          <div key={c.id} className="flex flex-wrap items-center gap-x-1.5" style={{ color: DANGER(theme.isDarkPage) }}>
            <span>{c.message}</span>
            {c.status === 'failed' && (
              <Button variant="ghost" size="sm" surface={surface} onClick={() => onRetry(c.id)}>Try again</Button>
            )}
          </div>
        ))}
        {textCut && (
          <div style={{ color: theme.accent }}>{chatFileWords().textCutTogether}</div>
        )}
      </div>
    </div>
  )
}

/** The file names a sent message carried, under its text. */
export function SentFiles({ files }) {
  if (!files?.length) return null
  return (
    <ul className="mt-1 text-caption space-y-0.5" aria-label="Attached files">
      {files.map((f, i) => (
        <li key={i} className="flex items-center gap-1"><FileText className="w-3 h-3 shrink-0" aria-hidden="true" />{f.name}</li>
      ))}
    </ul>
  )
}

/** What sits under one reply of the assistant. */
export function ReplyExtras({ msg, live, busy, onUndo, onReply, onContinue, onOpenDog, theme }) {
  const surface = surfaceOf(theme)
  const n = msg.changes?.length || 0
  const u = msg.undoState
  return (
    <div className="mt-1.5 space-y-1.5 text-caption">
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
            <Button variant="ghost" size="sm" surface={surface} onClick={() => onUndo(msg.id)}>Undo</Button>
          )}
        </div>
      )}
      {msg.undoError && !u && (
        <div style={{ color: DANGER(theme.isDarkPage) }}>{msg.undoError}</div>
      )}
      {u && (
        <div aria-live="polite" style={u.failed ? { color: DANGER(theme.isDarkPage) } : undefined}>{u.text}</div>
      )}
      {msg.pending && live && (
        <div className="border rounded-control px-2 py-1.5" style={{ borderColor: `${theme.accent}60` }}>
          <div className="mb-1">
            {msg.pending.kind === 'plan'
              ? `The plan${msg.pending.label ? `: ${msg.pending.label}` : ''}. Go ahead?`
              : `Delete ${msg.pending.label || 'this'}${msg.pending.count > 1 ? ` (${msg.pending.count})` : ''}?`}
          </div>
          <div className="flex gap-1.5">
            <Button variant="secondary" size="sm" surface={surface} disabled={busy} onClick={() => onReply('yes')}>
              {msg.pending.kind === 'plan' ? 'Yes, go ahead' : 'Yes, delete'}
            </Button>
            <Button variant="ghost" size="sm" surface={surface} disabled={busy} onClick={() => onReply('no')}>No</Button>
          </div>
        </div>
      )}
      {/* Only with the cut turn's id: without it the server cannot find the turn, and would say nothing changed. */}
      {msg.checkChanges && live && msg.turn && (
        <Button variant="ghost" size="sm" surface={surface} disabled={busy} onClick={() => onReply(ASK_WHAT_CHANGED)}>What changed?</Button>
      )}
      {msg.more && live && (
        <Button variant="ghost" size="sm" surface={surface} disabled={busy} onClick={() => onContinue()}>Continue</Button>
      )}
      {(msg.actions || []).map((a, i) => (
        <Button key={i} variant="secondary" size="sm" surface={surface} onClick={() => onOpenDog(a)}>
          Open D.O.G. with this{a.files?.length ? ` and ${a.files.length === 1 ? 'its file' : `its ${a.files.length} files`}` : ''}
        </Button>
      ))}
    </div>
  )
}
