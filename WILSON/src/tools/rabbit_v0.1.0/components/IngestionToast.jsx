// ============================================================
// RABBIT — IngestionToast
// ============================================================
//
// Bottom-left status popup for the background intake pipeline.
// Always rendered at the Rabbit shell level; reads its state
// from `useRabbit().ingestionRun`. The toast persists across
// view switches so the user can navigate while the breakdown
// is running and still see what's happening.
//
// Inspired by Otter's queue window — small, dismissible, with
// a progress bar and a "Jump to review" CTA when the run finishes.
//
// F14 (2026-11-30; OUTSTANDING F13-02): the toast names every core file
// intake got no text from, each with why, in a kit Banner between the
// header and the body: while the run is going, when it is ready, and
// when it failed. The pipeline tells the run's files as each is done
// (`run.files`: intake/pipeline.js, `unread_reason`), and the finished
// run's result carries the same list. The Banner is mounted only when
// there is such a file, so a run that read everything draws what it
// drew before.

import { Sparkles, Loader2, X, Check, AlertCircle, ArrowRight, FileWarning } from 'lucide-react'
import { Banner } from '../../../ui/Banner'
import { useRabbit } from '../state/RabbitProvider'
import { useRabbitLive } from '../state/rabbitLive'

export default function IngestionToast({ onJumpToReview }) {
  const ctx = useRabbit()
  // F4 (2026-11-13): the run from a context of its own, not off the value
  // (state/rabbitLive.js): a step of the breakdown draws this toast and the
  // wizard's progress step, and no other reader of the provider.
  const run = useRabbitLive('ingestionRun', ctx)
  if (!run) return null

  const { phase, chunksDone, chunksTotal, lastLabel, fileCount, error } = run
  const pct = chunksTotal > 0 ? Math.round((chunksDone / chunksTotal) * 100) : 0
  // F14: the core files no text came from, each with its sentence.
  const unread = (run.files || run.result?.files || []).filter(f => f?.unread_reason)

  const headline =
    phase === 'running' ? 'Breaking down…' :
    phase === 'done'    ? 'Breakdown ready' :
    phase === 'error'   ? 'Breakdown failed' : 'Intake'

  const Icon =
    phase === 'done'  ? Check :
    phase === 'error' ? AlertCircle : Sparkles

  const accent =
    phase === 'done'  ? '#15803d' :
    phase === 'error' ? '#7f1d1d' : '#ea580c'

  function handleClose() {
    if (phase === 'running') {
      ctx?.cancelBackgroundIngestion?.()
    } else {
      ctx?.dismissBackgroundIngestion?.()
    }
  }

  // The kit Toast's layer (index.css `.ui-toast-stack`, 90), over the kit
  // Dialog's backdrop (70), as the Undo toast's (B5b review round one,
  // R1-01): at z-50 a run finishing behind an open popup was under its
  // backdrop, its "Review breakdown" unreachable.
  return (
    <div
      className="fixed bottom-4 left-4 z-90 flex flex-col rounded-float shadow-float"
      style={{
        backgroundColor: '#292524',
        border: `1px solid ${accent}`,
        minWidth: 300,
        // F14 review: no wider than the window allows, down to a window of 320 px. A clean toast is 300 wide; the
        // Banner's sentences widen it to the full 360, which at a phone's width put its right edge, and Dismiss, off
        // the window. Under 316 px the 300 px minimum still wins, as it did before the Banner.
        maxWidth: 'min(360px, calc(100vw - 32px))',
      }}
    >
      {/* Header */}
      <div
        className="flex items-center gap-2 px-3 py-2"
        style={{ borderBottom: '1px solid #44403c', backgroundColor: '#1c1917' }}
      >
        <Icon className="w-3.5 h-3.5 flex-shrink-0" style={{ color: accent === '#ea580c' ? '#fb923c' : accent === '#15803d' ? '#86efac' : '#fca5a5' }} />
        <span
          className="flex-1 text-label uppercase font-semibold truncate"
          style={{ color: '#fb923c' }}
        >
          {headline}
        </span>
        {phase === 'running' && (
          <Loader2 className="w-3 h-3 animate-spin flex-shrink-0" style={{ color: '#fb923c' }} />
        )}
        <button
          type="button"
          onClick={handleClose}
          className="p-0.5 rounded-control hover:bg-stone-700"
          title={phase === 'running' ? 'Cancel' : 'Dismiss'}
          style={{ color: '#a8a29e' }}
        >
          <X className="w-3 h-3" />
        </button>
      </div>

      {/* F14: the files intake could not read, each named with why. The kit
          Banner (the Dense step in the sans, its warning tone, an alert to a
          screen reader); `px-3` lines its text up with the header's. The list
          scrolls past about eight lines so a long one never pushes the
          toast's own controls off the window. `aria-atomic="false"`: the
          files are told one by one as the run reads them, and an alert is
          atomic unless told otherwise, so each new file would have a screen
          reader read the whole list again; it is asked for what changed
          (review round 1; inferred from the role, not heard on a screen
          reader). The count is one string, and atomic by itself, so that
          what changed there is the whole line and not its one digit
          (round 2: written in pieces, only the "1" became a "2"). */}
      {unread.length > 0 && (
        <Banner tone="warning" Icon={FileWarning} className="px-3 items-start" aria-atomic="false" data-unread-files>
          <div className="font-semibold" aria-atomic="true" data-unread-count>
            {`${unread.length} file${unread.length === 1 ? '' : 's'} could not be read`}
          </div>
          <div className="max-h-40 overflow-y-auto wilson-dark-scroll">
            {unread.map((f, i) => (
              <div key={f.file_id || `${f.file_name}:${i}`} className="mt-1 break-words">
                <bdi>{f.file_name}</bdi>: {f.unread_reason}
              </div>
            ))}
          </div>
        </Banner>
      )}

      {/* Body */}
      <div className="px-3 py-2 flex flex-col gap-2">
        {/* Progress bar */}
        {phase !== 'error' && (
          <div
            className="h-2 w-full rounded-control overflow-hidden"
            style={{ backgroundColor: '#1c1917', border: '1px solid #44403c' }}
          >
            <div
              className="h-full transition-[width] duration-200"
              style={{
                width: `${phase === 'done' ? 100 : pct}%`,
                backgroundColor: accent,
              }}
            />
          </div>
        )}

        {/* Status line. P1 review R2-07: a progress readout that is often a
            sentence ("Extracting 3 files…", an error), so the sans with
            tabular figures, as IntakeProgress's status line (Q4). */}
        <div className="flex items-center justify-between text-dense tabular-nums" style={{ color: '#a8a29e' }}>
          <span className="truncate">
            {phase === 'running' && (chunksTotal > 0
              ? `${chunksDone}/${chunksTotal} chunks · ${pct}%`
              : `Extracting ${fileCount} file${fileCount === 1 ? '' : 's'}…`)}
            {phase === 'done'  && `${chunksDone}/${chunksTotal} chunks · complete`}
            {phase === 'error' && (error || 'Unknown error')}
          </span>
        </div>

        {/* Last chunk label */}
        {phase === 'running' && lastLabel && (
          <div className="text-dense italic truncate" style={{ color: '#78716c' }}>
            {lastLabel}
          </div>
        )}

        {/* Done CTA */}
        {phase === 'done' && (
          <button
            type="button"
            onClick={() => {
              onJumpToReview?.()
            }}
            className="mt-1 flex items-center justify-center gap-1.5 px-3 py-1.5 text-dense rounded-control transition-colors"
            style={{
              color: '#fff7ed',
              backgroundColor: '#ea580c',
              border: '1px solid #c2410c',
            }}
          >
            Review breakdown
            <ArrowRight className="w-3 h-3" />
          </button>
        )}
      </div>
    </div>
  )
}
