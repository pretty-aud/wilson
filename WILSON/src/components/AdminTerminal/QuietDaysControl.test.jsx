/** @vitest-environment jsdom */
// =============================================================================
// QuietDaysControl.test.jsx — 1 week, 2 weeks, 1 month, or a whole number of
// days from 1 to 90. 0, 91, a fraction and a word never leave the control.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {} }))

const { default: QuietDaysControl } = await import('./QuietDaysControl.jsx')

afterEach(cleanup)

function typeDays(text) {
  const box = screen.getByLabelText('Days')
  fireEvent.focus(box)
  fireEvent.change(box, { target: { value: text } })
  fireEvent.blur(box)
}

describe('QuietDaysControl', () => {
  it('the presets choose 7, 14 and 30 days', () => {
    const onChange = vi.fn()
    render(<QuietDaysControl value={14} onChange={onChange} />)
    const pick = screen.getByLabelText('Quiet after')
    fireEvent.change(pick, { target: { value: '7' } })
    fireEvent.change(pick, { target: { value: '30' } })
    expect(onChange.mock.calls).toEqual([[7], [30]])
  })

  it('refuses 0 and 91, says why, and sends nothing', () => {
    const onChange = vi.fn()
    render(<QuietDaysControl value={14} onChange={onChange} />)
    fireEvent.change(screen.getByLabelText('Quiet after'), { target: { value: 'custom' } })
    for (const bad of ['0', '91', '2.5', 'ten', '']) {
      typeDays(bad)
      expect(screen.getByRole('alert').textContent).toBe('Enter a whole number of days from 1 to 90.')
    }
    expect(onChange).not.toHaveBeenCalled()
  })

  it('takes 1, 45 and 90', () => {
    const onChange = vi.fn()
    render(<QuietDaysControl value={14} onChange={onChange} />)
    fireEvent.change(screen.getByLabelText('Quiet after'), { target: { value: 'custom' } })
    for (const ok of ['1', '45', '90']) typeDays(ok)
    expect(onChange.mock.calls).toEqual([[1], [45], [90]])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a saved number that is not a preset opens as a number', () => {
    render(<QuietDaysControl value={21} onChange={() => {}} />)
    expect(screen.getByLabelText('Days').value).toBe('21')
  })

  it('🚨 a number equal to a stale value but not to what the server last answered is sent', () => {
    const onChange = vi.fn()
    // The screen still shows 21; the server has 30 (changed from the Pipeline). The admin wants 21 back.
    render(<QuietDaysControl value={21} saved={30} onChange={onChange} />)
    typeDays('21')
    fireEvent.change(screen.getByLabelText('Quiet after'), { target: { value: '7' } })
    expect(onChange.mock.calls).toEqual([[21], [7]])
    cleanup()
    // With no `saved`, the value is the comparison, as before.
    const quiet = vi.fn()
    render(<QuietDaysControl value={21} onChange={quiet} />)
    typeDays('21')
    expect(quiet).not.toHaveBeenCalled()
  })

  it('🚨 inside a Popover, Escape in an edited field reverts the field and leaves the Popover open', async () => {
    const { Popover } = await import('../../ui/Popover.jsx')
    const onClose = vi.fn()
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    render(
      <Popover anchor={anchor} label="Quiet after" onClose={onClose}>
        <QuietDaysControl value={21} onChange={() => {}} />
      </Popover>,
    )
    const box = screen.getByLabelText('Days')
    fireEvent.focus(box)
    fireEvent.change(box, { target: { value: '45' } })
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Days').value).toBe('21')
    // A field with nothing to revert lets Escape close the Popover.
    fireEvent.keyDown(screen.getByLabelText('Days'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
    anchor.remove()
  })
})
