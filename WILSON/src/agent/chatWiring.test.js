// The chat box's wiring, read from the source: the pet sends through the
// assistant's road when the switch is on, the old one-call R.A.B.B.I.T. agent
// and its blurb are gone, D.O.G. takes the hand-off, and every export the
// chat box added has a caller. Then the two small modules it leans on: the
// links in a reply, and the hand-off to D.O.G.
import { describe, it, expect, vi } from 'vitest'
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

vi.mock('../cloud/auth/supabaseClient', () => ({ supabase: {} }))

import { followAssistantLink, openItemFromEvent, OPEN_ITEM } from './chatLinks'
import { handOffToDog, takeDogHandOff, contextAfterHandOff, filesForDog, DOG_HANDOFF_EVENT } from './dogHandOff'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const read = (p) => readFileSync(join(ROOT, p), 'utf8')
const code = (t) => t.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
const walk = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n)
  if (n === 'node_modules' || n.startsWith('.')) return []
  return statSync(p).isDirectory() ? walk(p) : [p]
})
const SOURCES = [...walk(join(ROOT, 'src')), ...walk(join(ROOT, 'supabase', 'functions'))]
  .filter((p) => /\.(jsx?|tsx?)$/.test(p) && !/\.test\.[jt]sx?$/.test(p))

describe('the pet sends through the assistant\'s road when the switch is on', () => {
  const APP = code(read('src/App.jsx'))

  it('App takes the switch and the conversation from src/agent', () => {
    expect(APP).toMatch(/import \{ ASSISTANT_CHAT \} from '\.\/agent\/assistantSwitch'/)
    expect(APP).toMatch(/import \{ useAssistantChat \} from '\.\/agent\/useAssistantChat'/)
    expect(APP).toMatch(/const assistant = useAssistantChat\(\{\s*\n\s*enabled: ASSISTANT_CHAT && !!authed,/)
  })

  it('Send, New session, the list and the spinner follow the switch; the panel gets the road', () => {
    expect(APP).toContain('onSendChat={ASSISTANT_CHAT ? sendAssistant : sendChat}')
    expect(APP).toContain('onClearChat={ASSISTANT_CHAT ? assistant.clear : () => setChatMessages([])}')
    expect(APP).toContain('chatMessages={ASSISTANT_CHAT ? assistant.messages : chatMessages}')
    expect(APP).toContain('chatLoading={ASSISTANT_CHAT ? assistant.busy : chatLoading}')
    expect(APP).toContain('assistant={assistantView}')
    expect(APP).toMatch(/const sendAssistant = useCallback\(\(\) => \{\s*\n\s*assistantRef\.current\.send\(chatInputRef\.current,/)
  })

  it('a sign-out or a change of person drops the conversation (the answer is the asker\'s)', () => {
    const at = APP.indexOf('if (next === null) {')
    const blank = APP.slice(at, APP.indexOf('setPetData(next);', at))
    expect(at).toBeGreaterThan(0)
    expect(blank).toContain('personChangesRef.current += 1;')
    expect(blank).toContain('assistantRef.current.reset();')
  })

  it('Open D.O.G. hands nothing over once its asker has gone', () => {
    const at = APP.indexOf('const handOverToDog = async (action) => {')
    const fn = APP.slice(at, APP.indexOf('handOffToDog({ context: action?.context, files });', at))
    expect(at).toBeGreaterThan(0)
    expect(fn).toContain('const asked = personChangesRef.current;')
    expect(fn.indexOf('if (personChangesRef.current !== asked) return;')).toBeGreaterThan(fn.indexOf('await filesForDog('))
  })

  it('the pet shows the person\'s due reminders on the assistant\'s road only', () => {
    expect(APP).toContain('const reminders = useDueReminders({ enabled: ASSISTANT_CHAT && !!authed, userId: perms?.userId || null });')
    expect(APP).toContain('dueReminders={reminders.due}')
    expect(APP).toContain('onReminderDone={reminders.done}')
  })

  it('the assistant\'s links are followed before the pet\'s own', () => {
    expect(APP).toContain('if (followAssistantLink(parts)) { setCompanionOpen(false); return; }')
  })

  it('a button\'s answer (yes, no, continue, what changed) never takes the files waiting in the box', () => {
    expect(APP).toContain("onReply: (text) => assistantRef.current.send(text, { withFiles: false }),")
    expect(APP).toContain("onContinue: () => assistantRef.current.send('continue', { withFiles: false }),")
  })

  it('Open D.O.G. runs once at a time, through the latest helper', () => {
    expect(APP).toContain('if (openDogBusyRef.current) return;')
    expect(APP).toContain('try { await handOverRef.current(action); } finally { openDogBusyRef.current = false; }')
    expect(APP).toContain('handOverRef.current = handOverToDog;')
  })

  it('the paperclip knows the store\'s mode as state', () => {
    expect(APP).toContain("cloud: rabbitMode == null || rabbitMode === 'supabase',")
    expect(APP).toContain('<AssistantScreenProbe into={assistantCtxRef} onMode={setRabbitMode} />')
  })

  it('what is on screen reaches the conversation only on the assistant\'s road', () => {
    expect(APP).toContain('{ASSISTANT_CHAT && <AssistantScreenProbe into={assistantCtxRef} onMode={setRabbitMode} />}')
    expect(APP).toMatch(/window\.addEventListener\(OPEN_ITEM, onOpen\)/)
  })
})

describe('retired in the same change', () => {
  it('the old one-call R.A.B.B.I.T. agent and its prompt file are gone, and nothing names them', () => {
    expect(existsSync(join(ROOT, 'src/tools/rabbit_v0.1.0/agent/rabbitAgentTools.js'))).toBe(false)
    expect(existsSync(join(ROOT, 'src/tools/rabbit_v0.1.0/agent/rabbitAgentPrompt.js'))).toBe(false)
    const naming = SOURCES.filter((p) => /rabbitAgent(Tools|Prompt)/.test(readFileSync(p, 'utf8'))).map((p) => relative(ROOT, p))
    expect(naming).toEqual([])
  })

  it('Settings > Agent skills has no "Planned" R.A.B.B.I.T. entry', () => {
    const reg = code(read('src/components/settings/agentSkillRegistry.js'))
    expect(reg).not.toMatch(/^\s*rabbit:\s*\{/m)
    expect(reg).not.toContain('Planned')
  })

  it('the pet\'s R.A.B.B.I.T. blurb is gone from its prompt', () => {
    expect(read('src/App.jsx')).not.toContain('RABBIT KNOWLEDGE')
  })

  it('O.T.T.E.R.\'s agent keeps its approve-first view: the panel gives it no road', () => {
    expect(read('src/components/PetCompanion.jsx')).toContain('const road = assistant && !agentMode ? assistant : null')
  })
})

describe('the workspace teardown names the chat-files bucket', () => {
  it('its certificate says where chat files rest and when they go', () => {
    const t = code(read('supabase/functions/operator-workspaces/index.ts'))
    expect(t).toContain("assistant_files_note: 'not swept here: chat files rest in assistant-files under each person\\'s own folder")
  })
})

describe('D.O.G. takes the hand-off', () => {
  const DOG = code(read('src/tools/deck-outline-generator_v0.514/DeckOutlineGenerator.jsx'))
  it('on mount and on the event, into its context box and its files, generating nothing', () => {
    expect(DOG).toMatch(/import \{ takeDogHandOff, contextAfterHandOff, DOG_HANDOFF_EVENT \} from '\.\.\/\.\.\/agent\/dogHandOff'/)
    const effect = DOG.slice(DOG.indexOf('const handleFileUploadRef = useRef(handleFileUpload)'), DOG.indexOf('}, []);', DOG.indexOf('const handleFileUploadRef')))
    expect(effect).toContain('const handOff = takeDogHandOff();')
    expect(effect).toContain('setSystemPrompt(prev => contextAfterHandOff(prev, handOff.context))')
    expect(effect).toContain('await handleFileUploadRef.current({ target: { files: [file] } });')
    expect(effect).toContain('window.addEventListener(DOG_HANDOFF_EVENT, take);')
    expect(effect).not.toMatch(/generate|callAI/i)
  })
})

describe('every export the chat box added has a caller', () => {
  const MODULES = [
    'supabase/functions/_shared/chatFileLimits.ts',
    'supabase/functions/_shared/chatFilesSweep.ts',
    'src/agent/chatFiles.js',
    'src/agent/assistantClient.js',
    'src/agent/useAssistantChat.js',
    'src/agent/ChatBoxParts.jsx',
    'src/agent/dogHandOff.js',
    'src/agent/chatLinks.js',
    'src/agent/assistantSwitch.js',
  ]
  // Called by the assistant's server (build 2's assistant-chat), not by anything on this branch yet.
  const FOR_THE_SERVER = new Set(['CHAT_FILE_KINDS'])
  const ALL = SOURCES.map((p) => code(readFileSync(p, 'utf8'))).join('\n')

  for (const mod of MODULES) {
    const names = [...code(read(mod)).matchAll(/^export (?:async )?(?:function|const|let) ([A-Za-z_$][\w$]*)/gm)].map((m) => m[1])
    it(`${mod}: ${names.length} exports, each used beyond its definition`, () => {
      expect(names.length).toBeGreaterThan(0)
      const unused = names.filter((n) => !FOR_THE_SERVER.has(n) && (ALL.match(new RegExp(`\\b${n.replace('$', '\\$')}\\b`, 'g')) || []).length < 2)
      expect(unused).toEqual([])
    })
  }

  it('CONTROL: the count sees an export nobody uses', () => {
    const text = 'export function lonely() {}\nexport function used() {}\nused()'
    const count = (n) => (text.match(new RegExp(`\\b${n}\\b`, 'g')) || []).length
    expect(count('lonely')).toBe(1)
    expect(count('used')).toBe(2)
  })
})

describe('links in a reply', () => {
  const target = () => ({ events: [], dispatchEvent(e) { this.events.push({ type: e.type, detail: e.detail }) } })
  const P = 'B0C5E2C4-6F0E-4F7A-9A51-1F2D3C4B5A69'

  it('the Pipeline and a client open through the Pipeline\'s own opener; a project in R.A.B.B.I.T.', () => {
    const t = target()
    const open = vi.fn()
    expect(followAssistantLink(['pipeline'], { target: t, open })).toBe(true)
    expect(followAssistantLink(['client', P], { target: t, open })).toBe(true)
    expect(followAssistantLink(['project', P], { target: t, open })).toBe(true)
    expect(open.mock.calls).toEqual([[{}, t], [{ clientId: P.toLowerCase() }, t]])
    expect(t.events).toEqual([
      { type: 'wilson:open-rabbit-item', detail: { projectId: P.toLowerCase(), kind: 'project', id: P.toLowerCase() } },
    ])
  })

  it('the real opener leaves the client for the pane to take, under its own key', async () => {
    const { takePendingPipeline } = await import('../pipeline/openPipeline')
    const t = target()
    followAssistantLink(['client', P], { target: t })
    expect(takePendingPipeline()).toEqual({ view: null, clientId: P.toLowerCase(), projectId: null })
    expect(t.events[0].type).toBe('wilson:open-pipeline')
  })

  it('anything else is left to the pet\'s own links, and a made-up id opens nothing', () => {
    const t = target()
    expect(followAssistantLink(['lesson', 'x'], { target: t })).toBe(false)
    expect(followAssistantLink(['project', '../x'], { target: t })).toBe(false)
    expect(t.events).toEqual([])
  })

  it('a panel says what is open; anything else is nothing', () => {
    expect(OPEN_ITEM).toBe('wilson:open-item')
    expect(openItemFromEvent({ detail: { kind: 'clients', id: P } })).toEqual({ kind: 'clients', id: P.toLowerCase() })
    expect(openItemFromEvent({ detail: { kind: 'tasks', id: P } })).toBeNull()
    expect(openItemFromEvent({ detail: null })).toBeNull()
  })
})

describe('the hand-off to D.O.G.', () => {
  it('the text goes after what the box holds, and a hand-off is taken once', () => {
    expect(contextAfterHandOff('', 'Zenith spot')).toBe('Zenith spot')
    expect(contextAfterHandOff('Our house style.  ', 'Zenith spot')).toBe('Our house style.\n\nZenith spot')
    expect(contextAfterHandOff('Kept', '  ')).toBe('Kept')
    const seen = []
    globalThis.window = { dispatchEvent: (e) => seen.push(e.type) }
    handOffToDog({ context: 'c', files: [] })
    delete globalThis.window
    expect(seen).toEqual([DOG_HANDOFF_EVENT])
    expect(takeDogHandOff()).toEqual({ context: 'c', files: [] })
    expect(takeDogHandOff()).toBeNull()
  })

  it('brings down only files in the person\'s own folder, and names the rest', async () => {
    const U = '0f8a4c2e-1b3d-4e5f-8a9b-0c1d2e3f4a5b'
    const OTHER = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
    const C = 'b0c5e2c4-6f0e-4f7a-9a51-1f2d3c4b5a69'
    const F = '6d3a1e2f-7b8c-4d9e-8f0a-1b2c3d4e5f60'
    const fetched = []
    const client = { storage: { from: () => ({ download: async (ref) => { fetched.push(ref); return ref.includes('gone') ? { data: null, error: { message: 'not found' } } : { data: new Blob(['%PDF-1']), error: null } } }) } }
    const { files, missing } = await filesForDog([
      { ref: `${U}/${C}/${F}.pdf`, name: 'brief.pdf' },
      { ref: `${OTHER}/${C}/${F}.pdf`, name: 'theirs.pdf' },
      { ref: '../etc/passwd', name: 'odd.txt' },
    ], { userId: U, client })
    expect(fetched).toEqual([`${U}/${C}/${F}.pdf`])
    expect(files.map((f) => [f.name, f.type])).toEqual([['brief.pdf', 'application/pdf']])
    expect(missing).toEqual(['theirs.pdf', 'odd.txt'])
  })
})
