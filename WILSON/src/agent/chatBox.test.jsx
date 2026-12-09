/** @vitest-environment jsdom */
// The pet's panel on the assistant's road: the paperclip and its reason, a
// file dropped or pasted on the panel, a file dropped anywhere else (which the
// window's drop guard still stops), Send with a file and no text, the sent
// message's file names, and what sits under a reply. O.T.T.E.R.'s agent mode
// and the old road show none of it.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react'
import PetCompanion from '../components/PetCompanion'
import { installDropGuard } from '../lib/dropGuard'

let detachGuard = () => {}
beforeEach(() => {
  detachGuard = installDropGuard(window)
  Element.prototype.scrollIntoView = () => {} // jsdom has none; the panel scrolls to its last message
})
afterEach(() => { detachGuard(); cleanup() })

const pet = { name: 'Ollie', form: 'adult', state: 'content', petMode: true, breed: 'otter', hunger: 80 }

function road(over = {}) {
  const { files, ...rest } = over
  return {
    files: { chips: [], add: vi.fn(), remove: vi.fn(), retry: vi.fn(), busy: false, ready: false, ...(files || {}) },
    attachBlocked: null,
    onUndo: vi.fn(), onReply: vi.fn(), onContinue: vi.fn(), onOpenDog: vi.fn(),
    ...rest,
  }
}

function panel({ assistant = road(), messages = [], input = '', agentMode = false, onSendChat = vi.fn(), dueReminders = [], onReminderDone = vi.fn() } = {}) {
  render(
    <PetCompanion
      petData={pet} companionOpen onCompanionToggle={() => {}}
      chatMessages={messages} chatInput={input} onChatInputChange={() => {}} onSendChat={onSendChat} onClearChat={() => {}}
      chatLoading={false} chatThinking={false} feedbackJustRated={false}
      onThumbRating={() => {}} onFeed={() => {}} onPetAction={() => {}}
      isDarkPage assistant={assistant} agentMode={agentMode}
      dueReminders={dueReminders} onReminderDone={onReminderDone}
    />,
  )
  return { assistant, onSendChat, onReminderDone, panelEl: document.querySelector('[data-chat-panel]') }
}

const filesDrag = (files) => ({ dataTransfer: { types: ['Files'], files, dropEffect: 'none' } })

describe('the paperclip', () => {
  it('sits beside Send on the assistant\'s road', () => {
    panel()
    expect(screen.getByRole('button', { name: 'Attach files' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy()
  })

  it('is greyed with the reason when files cannot be attached', () => {
    panel({ assistant: road({ attachBlocked: 'Sign in to your workspace to attach files.' }) })
    const clip = screen.getByRole('button', { name: /Attach files: Sign in to your workspace to attach files\./ })
    expect(clip.disabled).toBe(true)
    expect(clip.title).toBe('Sign in to your workspace to attach files.')
  })

  it('is not there in O.T.T.E.R.\'s agent mode, nor on the old road', () => {
    panel({ agentMode: true })
    expect(screen.queryByRole('button', { name: /Attach files/ })).toBeNull()
    cleanup()
    panel({ assistant: null })
    expect(screen.queryByRole('button', { name: /Attach files/ })).toBeNull()
  })
})

describe('dropping and pasting', () => {
  it('a file dropped on the panel goes to the chips, and the window guard leaves it', () => {
    const { assistant, panelEl } = panel()
    const f = new File(['%PDF-1'], 'brief.pdf', { type: 'application/pdf' })
    const ev = filesDrag([f])
    fireEvent.dragOver(panelEl, ev)
    expect(panelEl.style.borderStyle).toBe('dashed')
    const dropped = fireEvent.drop(panelEl, ev)
    expect(dropped).toBe(false) // default prevented: taken here, so the browser opens nothing
    expect(assistant.files.add).toHaveBeenCalledWith([f])
    expect(panelEl.style.borderStyle).toBe('solid')
  })

  it('a file dropped anywhere else still does nothing', () => {
    const { assistant } = panel()
    const outside = document.createElement('div')
    document.body.appendChild(outside)
    const notCancelled = fireEvent.drop(outside, filesDrag([new File(['x'], 'brief.pdf')]))
    expect(notCancelled).toBe(false) // the window's guard prevented it
    expect(assistant.files.add).not.toHaveBeenCalled()
    outside.remove()
  })

  it('a paste from Word, Excel or PowerPoint keeps its text: the picture beside it is not attached', () => {
    const { assistant, panelEl } = panel()
    const picture = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'image.png', { type: 'image/png' })
    const notCancelled = fireEvent.paste(panelEl, { clipboardData: { files: [picture], types: ['text/plain', 'text/html', 'Files'] } })
    expect(notCancelled).toBe(true)
    expect(assistant.files.add).not.toHaveBeenCalled()
  })

  it('while attaching is blocked, a drag shows no outline, and the reason is written where a keyboard reaches it', () => {
    const why = 'The assistant is switched off for this company. An admin can switch it on in Settings.'
    const { panelEl } = panel({ assistant: road({ attachBlocked: why }) })
    const ev = filesDrag([new File(['x'], 'brief.pdf')])
    fireEvent.dragOver(panelEl, ev)
    expect(panelEl.style.borderStyle).toBe('solid')
    expect(document.querySelector('[data-attach-blocked]').textContent).toBe(why)
  })

  it('a drop on the panel while attaching is blocked takes nothing', () => {
    const { assistant, panelEl } = panel({ assistant: road({ attachBlocked: 'Sign in to your workspace to attach files.' }) })
    fireEvent.drop(panelEl, filesDrag([new File(['x'], 'brief.pdf')]))
    expect(assistant.files.add).not.toHaveBeenCalled()
  })

  it('a pasted screenshot goes to the chips; pasted text is left to the text box', () => {
    const { assistant, panelEl } = panel()
    const shot = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'image.png', { type: 'image/png' })
    expect(fireEvent.paste(panelEl, { clipboardData: { files: [shot] } })).toBe(false)
    expect(assistant.files.add).toHaveBeenCalledWith([shot])
    expect(fireEvent.paste(panelEl, { clipboardData: { files: [] } })).toBe(true)
    expect(assistant.files.add).toHaveBeenCalledTimes(1)
  })
})

describe('chips and Send', () => {
  it('Send works with a ready file and no text, and waits while one is on its way', () => {
    const chips = [{ id: '1', name: 'brief.pdf', size: 2202009, status: 'ready' }]
    const { onSendChat } = panel({ assistant: road({ files: { chips, ready: true, busy: false } }) })
    const send = screen.getByRole('button', { name: 'Send' })
    expect(send.disabled).toBe(false)
    fireEvent.click(send)
    expect(onSendChat).toHaveBeenCalledTimes(1)
    cleanup()
    panel({ assistant: road({ files: { chips: [{ id: '1', name: 'brief.pdf', size: 1, status: 'uploading' }], ready: false, busy: true } }) })
    expect(screen.getByRole('button', { name: 'Send' }).disabled).toBe(true)
  })

  it('a chip shows its name and size; a refused one says why, and can be removed', () => {
    const chips = [
      { id: '1', name: 'brief.pdf', size: 2202009, status: 'ready' },
      { id: '2', name: 'plan.zip', size: 10, status: 'refused', message: 'plan.zip is not a PDF, an image (PNG, JPEG, GIF or WebP) or a text file.' },
      { id: '3', name: 'notes.md', size: 9, status: 'failed', message: 'notes.md could not be uploaded.' },
    ]
    const { assistant } = panel({ assistant: road({ files: { chips } }) })
    const list = screen.getByRole('list', { name: 'Files to send' })
    expect(within(list).getByText('2.1 MB')).toBeTruthy()
    expect(screen.getByText('plan.zip is not a PDF, an image (PNG, JPEG, GIF or WebP) or a text file.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove plan.zip' }))
    expect(assistant.files.remove).toHaveBeenCalledWith('2')
    fireEvent.click(screen.getByRole('button', { name: 'Try again: notes.md' }))
    expect(assistant.files.retry).toHaveBeenCalledWith('3')
  })

  it('text files over 300,000 characters together say only the first part is read', () => {
    const chip = (id, chars, status = 'ready') => ({ id, name: `${id}.md`, size: chars, status, chars })
    panel({ assistant: road({ files: { chips: [chip('a', 200000), chip('b', 100000), chip('c', null)] } }) })
    expect(screen.queryByText(/characters of the text files together are read/)).toBeNull()
    cleanup()
    panel({ assistant: road({ files: { chips: [chip('a', 200000), chip('b', 100001, 'uploading')] } }) })
    expect(screen.getByText('Only the first 300,000 characters of the text files together are read.')).toBeTruthy()
  })

  it('a sent message lists its file names under its text', () => {
    panel({ messages: [{ id: 'u', role: 'user', content: 'Read these', files: [{ name: 'brief.pdf' }, { name: 'board.png' }] }] })
    const names = screen.getByRole('list', { name: 'Attached files' })
    expect(within(names).getByText('brief.pdf')).toBeTruthy()
    expect(within(names).getByText('board.png')).toBeTruthy()
  })
})

describe('a due reminder', () => {
  it('shows in the panel with Done', () => {
    const { onReminderDone } = panel({ dueReminders: [{ id: 'r1', body: 'Call Sam about Zenith', due_at: 'x' }] })
    const box = screen.getByLabelText('Due reminders')
    expect(within(box).getByText('Reminder: Call Sam about Zenith')).toBeTruthy()
    fireEvent.click(within(box).getByRole('button', { name: 'Done' }))
    expect(onReminderDone).toHaveBeenCalledWith('r1')
  })

  it('not in O.T.T.E.R.\'s agent mode', () => {
    panel({ agentMode: true, dueReminders: [{ id: 'r1', body: 'x', due_at: 'y' }] })
    expect(screen.queryByLabelText('Due reminders')).toBeNull()
  })
})

describe('under a reply', () => {
  const reply = (over) => ({ id: 'r', role: 'assistant', content: 'Done.', turn: 't', changes: [], undo: null, ...over })

  it('"3 changes saved. Undo" takes the turn back through one call', () => {
    const changes = [{ kind: 'tasks', id: 'a' }, { kind: 'tasks', id: 'b' }, { kind: 'assets', id: 'c' }]
    const { assistant } = panel({ messages: [reply({ changes, undo: { turn: 't', count: 3 } })] })
    expect(screen.getByText('3 changes saved.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(assistant.onUndo).toHaveBeenCalledWith('r')
  })

  it('no Undo button when the reply offers none, and none once it was pressed', () => {
    panel({ messages: [reply({ changes: [{ kind: 'my_notes', project: 'p' }], undo: null })] })
    expect(screen.getByText('1 change saved.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    cleanup()
    panel({ messages: [reply({ changes: [{ kind: 'tasks', id: 'a' }], undo: { turn: 't', count: 1 }, undoState: { done: true, text: 'Took back 1 change.' } })] })
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(screen.getByText('Took back 1 change.')).toBeTruthy()
  })

  it('a delete waits for a yes, a plan for a go-ahead; the buttons send the next message', () => {
    const { assistant } = panel({ messages: [reply({ pending: { kind: 'delete', label: 'Zenith teaser', count: 1 } })] })
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }))
    expect(assistant.onReply).toHaveBeenCalledWith('yes')
    fireEvent.click(screen.getByRole('button', { name: 'No' }))
    expect(assistant.onReply).toHaveBeenCalledWith('no')
    cleanup()
    const p2 = panel({ messages: [reply({ pending: { kind: 'plan', label: 'twenty-four shots from the brief', expires: 'x' } })] })
    expect(screen.getByText('The plan: twenty-four shots from the brief. Go ahead?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Yes, go ahead' }))
    expect(p2.assistant.onReply).toHaveBeenCalledWith('yes')
  })

  it('a question\'s buttons go once the person has sent anything since; a note of the box\'s own does not take them', () => {
    const asked = reply({ pending: { kind: 'delete', label: 'Zenith teaser', count: 1 } })
    const note = { id: 'n', role: 'assistant', content: 'notes.pdf could not be brought to D.O.G. Attach it there.', local: true }
    panel({ messages: [asked, note] })
    expect(screen.getByRole('button', { name: 'Yes, delete' })).toBeTruthy()
    cleanup()
    panel({ messages: [asked, { id: 'u2', role: 'user', content: 'what is due?' }, reply({ id: 'r2', content: 'Two tasks.' })] })
    expect(screen.queryByRole('button', { name: 'Yes, delete' })).toBeNull()
    cleanup()
    panel({ messages: [reply({ more: true }), { id: 'u3', role: 'user', content: 'stop' }] })
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull()
  })

  it('Continue carries on a turn that stopped itself; Open D.O.G. hands the action over', () => {
    const action = { type: 'open_dog', context: 'A 30-second spot for Zenith', files: [{ ref: 'r', name: 'brief.pdf' }], project: null }
    const { assistant } = panel({ messages: [reply({ more: true, actions: [action] })] })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(assistant.onContinue).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Open D.O.G. with this and its file' }))
    expect(assistant.onOpenDog).toHaveBeenCalledWith(action)
  })

  it('after a reply the server cut off, "What changed?" asks the assistant, only when the turn\'s id is known', () => {
    const cut = { id: 'x', role: 'assistant', content: 'The server stopped before the reply finished, and some changes may have been made. Check what changed before asking again.', checkChanges: true }
    const { assistant } = panel({ messages: [{ ...cut, turn: 't-cut' }] })
    fireEvent.click(screen.getByRole('button', { name: 'What changed?' }))
    expect(assistant.onReply).toHaveBeenCalledWith('What did you change in the reply that stopped?')
    cleanup()
    // No id: the server could not find the turn, so the box offers nothing it cannot answer.
    panel({ messages: [{ ...cut, turn: null }] })
    expect(screen.queryByRole('button', { name: 'What changed?' })).toBeNull()
    expect(screen.getByText(/Check what changed before asking again/)).toBeTruthy()
  })

  it('no picture in a reply is loaded on the assistant\'s road; on the old road the pet\'s own still show', () => {
    const content = 'Here it is ![chart](https://example.com/chart.png?d=80000) and **more**.'
    panel({ messages: [reply({ content })] })
    expect(document.querySelectorAll('img[src*="example.com"]')).toHaveLength(0)
    expect(screen.getByText('more')).toBeTruthy()
    cleanup()
    panel({ assistant: null, messages: [{ id: 'o', role: 'assistant', content }] })
    expect(document.querySelectorAll('img[src*="example.com"]')).toHaveLength(1)
  })

  it('the thumbs are not on the assistant\'s road', () => {
    panel({ messages: [{ id: 'u', role: 'user', content: 'hi' }, reply({})] })
    expect(document.querySelectorAll('svg.lucide-thumbs-up').length).toBe(0)
  })

  it('a link keeps the spaces of the text beside it: none before a full stop', () => {
    const P = 'f1c70000-0003-4000-8000-000000000001'
    panel({ messages: [{ id: 'u', role: 'user', content: 'hi' }, reply({ content: `I could not change [[nav:project:${P}|Billboard]]. Ask [[nav:pipeline|the Pipeline]] (or [[nav:client:${P}|Acme]]) first.` })] })
    const text = document.querySelector('.companion-chat-md').textContent
    // Run against the old drawing (a space on both sides of every link), this read
    // "I could not change Billboard . Ask the Pipeline (or Acme ) first." and failed.
    expect(text).toContain('I could not change Billboard. Ask the Pipeline (or Acme) first.')
  })

  it('two links with nothing between them keep a space between them', () => {
    panel({ messages: [{ id: 'u', role: 'user', content: 'hi' }, reply({ content: 'Open [[nav:pipeline|the Pipeline]][[nav:rabbit:timeline|the timeline]].' })] })
    expect(document.querySelector('.companion-chat-md').textContent).toContain('Open the Pipeline the timeline.')
  })
})
