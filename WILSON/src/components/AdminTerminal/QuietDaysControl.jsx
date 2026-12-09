// =============================================================================
// QuietDaysControl — how many days without a change make a current project
// "quiet". 1 week, 2 weeks, 1 month, or a whole number from 1 to 90.
//
// Shared on purpose: the Admin terminal's Assistant section draws it, and the
// Pipeline's Quiet caption opens the same control. It only chooses a number;
// the caller saves it (saveAssistantSettings) and puts the old value back if
// the database refuses. `onChange` is called with a valid number only: 0, 91,
// a fraction or a word never leaves this control.
// =============================================================================

import { useEffect, useId, useRef, useState } from 'react'
import Select from '../../ui/Select'
import Input from '../../ui/Input'
import { QUIET_DAYS_MIN, QUIET_DAYS_MAX, validQuietDays } from '../../cloud/assistantSettingsApi'

const PRESETS = [
  { value: '7', label: '1 week' },
  { value: '14', label: '2 weeks' },
  { value: '30', label: '1 month' },
  { value: 'custom', label: 'Another number of days' },
]
const isPreset = (n) => PRESETS.some((p) => p.value === String(n))

// `saved`: what the server last answered, when the caller knows it. A number that differs from it is
// sent, even when it equals a `value` that has gone stale (a change made elsewhere since).
export function QuietDaysControl({ value, saved, onChange, disabled = false }) {
  const [custom, setCustom] = useState(() => !isPreset(value))
  const [draft, setDraft] = useState(String(value ?? ''))
  const [problem, setProblem] = useState(null)
  const hintId = useId()
  const base = saved ?? value

  // A value saved elsewhere (or put back after a refusal) shows here.
  useEffect(() => {
    setDraft(String(value ?? ''))
    if (!isPreset(value)) setCustom(true)
  }, [value])

  // Escape in a field with an unsaved edit reverts the field and goes no further: a Popover around this
  // control hears Escape in the capture phase at the document, before the field, and would close first.
  // Marked handled here, at the window (earlier still), the Popover leaves it; the field then reverts.
  const field = useRef(null)
  const dirty = useRef(false)
  dirty.current = custom && draft !== String(value ?? '')
  useEffect(() => {
    const key = (e) => {
      if (e.key === 'Escape' && dirty.current && field.current && e.target === field.current) {
        e.preventDefault()
        setProblem(null)
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [])

  function choose(v) {
    setProblem(null)
    if (v === 'custom') { setCustom(true); return }
    setCustom(false)
    const n = Number(v)
    if (n !== base) onChange?.(n)
  }

  function commit() {
    const text = draft.trim()
    const n = /^\d+$/.test(text) ? Number(text) : NaN
    if (!validQuietDays(n)) {
      setProblem(`Enter a whole number of days from ${QUIET_DAYS_MIN} to ${QUIET_DAYS_MAX}.`)
      return
    }
    setProblem(null)
    if (n !== base) onChange?.(n)
  }

  return (
    <span className="at-field-row">
      <Select
        value={custom ? 'custom' : String(value)}
        onChange={choose}
        options={PRESETS}
        disabled={disabled}
        aria-label="Quiet after"
      />
      {custom && (
        <Input
          ref={field}
          value={draft}
          onChange={setDraft}
          onCommit={commit}
          inputMode="numeric"
          disabled={disabled}
          aria-label="Days"
          aria-invalid={problem ? 'true' : undefined}
          aria-describedby={problem ? hintId : undefined}
        />
      )}
      {custom && problem && <span id={hintId} className="at-none" role="alert">{problem}</span>}
    </span>
  )
}

export default QuietDaysControl
