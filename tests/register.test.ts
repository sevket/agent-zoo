import { expect, test, mock } from 'claude-code/testing'
import type { CommandRunInput, On, SessionStartInput, TurnCompleteInput } from 'claude-code'

const session: SessionStartInput = { surface: null, isInteractive: false, cwd: '/w' }
const run = (args: string): CommandRunInput => ({ command: 'zoo', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } })
const done = (agentId: string): TurnCompleteInput => ({ answer: 'done', durationMs: 5, isAborted: false, turnId: 't-' + agentId, reason: 'answer', agentId, usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 15000, cache_creation_input_tokens: 0, model: 'claude-haiku-5-5' } })

function world(on: On, o: { placed?: boolean; fixedId?: string } = {}) {
  mock.store(on, {})
  const opened: string[] = []
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  const up = new Set<string>()
  on('ui.open', ($, e) => { opened.push(e.id); if (o.placed ?? true) up.add(e.id); return { value: { isPlaced: o.placed ?? true } } })
  on('ui.panes', () => ({ value: [...up].map(id => ({ id, title: id, isShown: true, isFocused: false, isPlaced: true })) }))
  on('command.run', () => ({ text: '' }))
  on('ui.close', ($, e) => { up.delete(e.id); return { value: undefined } })
  on('ui.invalidate', () => ({ value: undefined }))
  const clock = mock.clock(on)
  let n = 0
  on('agent.spawn', ($, e) => ({ model: 'haiku', agentId: o.fixedId ?? `a${++n}` }))
  on('tool.call', ($, e) => ({ result: 'ok', text: 'ok' }))
  on('turn.complete', ($, e) => ({ text: e.reason === 'answer' ? e.answer : '' }))
  return { opened, clock }
}

const spawn = ($: any, type: string, description: string) =>
  $.agent.spawn({ tool_use_id: 'tu-' + description, prompt: 'do it', description, subagentType: type, provider: { plugin: 'engine', tier: 'core' } })

test('a subagent birth opens the pane and shows up in the list', async ($, on) => {
  const w = world(on)
  await $.session.start(session)
  await spawn($, 'Explore', 'scan the code')
  expect(w.opened).toContain('agent-zoo')
  const r = await $.command.run(run('text'))
  expect(r.text).toContain('🔍 scan the code [Explore] — working')
  expect(r.text).toContain('1 working · 0 sleeping')
})

test('a tool call is recorded on the agent, it sleeps when the turn ends', async ($, on) => {
  world(on)
  await $.session.start(session)
  const s = await $.agent.spawn({ tool_use_id: 'tu1', prompt: 'do it', description: 'read a file', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' } })
  await $.tool.call({ tool: 'Read', file_path: '/w/src/app.ts', agentId: s.agentId })
  let r = await $.command.run(run('text'))
  expect(r.text).toContain('1 tools, last: Read app.ts')
  await $.turn.complete(done(s.agentId!))
  r = await $.command.run(run('text'))
  expect(r.text).toContain('sleeping 💤')
  expect(r.text).toContain('0 working · 1 sleeping · 1 born so far')
})

test('an unknown type still gets an avatar; the main loop turn.complete puts nobody to sleep', async ($, on) => {
  world(on)
  await $.session.start(session)
  await spawn($, 'my-custom-agent', 'custom job')
  await $.turn.complete({ answer: 'main', durationMs: 1, isAborted: false, turnId: 'main', reason: 'answer' })
  const r = await $.command.run(run('text'))
  expect(r.text).toContain('custom job [my-custom-agent] — working')
  expect(r.text).not.toContain('sleeping 💤')
})

test('/zoo close closes the pane, /zoo reopens it (not a toggle)', async ($, on) => {
  const w = world(on)
  await $.session.start(session)
  let r = await $.command.run(run(''))
  expect(r.text).toContain('pane is open')
  r = await $.command.run(run(''))
  expect(r.text).toContain('pane is open')
  r = await $.command.run(run('close'))
  expect(r.text).toContain('closed')
  expect(w.opened.length).toBe(2)
})

test('a birth while the pane is open does not reopen it; a birth after /zoo close does not open it (person closed it)', async ($, on) => {
  const w = world(on)
  await $.session.start(session)
  await spawn($, 'Explore', 'one')
  await spawn($, 'Plan', 'two')
  expect(w.opened.filter(id => id === 'agent-zoo').length).toBe(1)
  await $.command.run(run('close'))
  await spawn($, 'Explore', 'three')
  expect(w.opened.filter(id => id === 'agent-zoo').length).toBe(1)
  await $.command.run(run(''))
  expect(w.opened.filter(id => id === 'agent-zoo').length).toBe(2)
})

test('token usage is written when the turn ends', async ($, on) => {
  world(on)
  await $.session.start(session)
  const s = await $.agent.spawn({ tool_use_id: 'tu9', prompt: 'do it', description: 'token job', subagentType: 'Explore', provider: { plugin: 'engine', tier: 'core' } })
  await $.turn.complete(done(s.agentId!))
  const r = await $.command.run(run('text'))
  expect(r.text).toContain('tokens ↑1.2k ↓300 ⟳15k')
})

test('/zoo falls back to text when the pane cannot be placed', async ($, on) => {
  world(on, { placed: false })
  await $.session.start(session)
  const r = await $.command.run(run(''))
  expect(r.text).toContain('nobody here')
})

test('a permission request for a subagent tool call shows it as waiting; the state clears when the call ends', async ($, on) => {
  world(on)
  on('classic.PermissionRequest', () => ({}))
  await $.session.start(session)
  const s = await $.agent.spawn({ tool_use_id: 'tu-w', prompt: 'do it', description: 'inspect clones', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' } })
  await $.classic.PermissionRequest({ hook_event_name: 'PermissionRequest', session_id: 's', transcript_path: '/t', cwd: '/w', agent_id: s.agentId, tool_name: 'Bash', tool_input: { command: 'git status' } })
  let r = await $.command.run(run('text'))
  expect(r.text).toContain('waiting ⏳ for permission (Bash git status)')
  expect(r.text).toContain('1 working (1 waiting)')
  await $.tool.call({ tool: 'Bash', command: 'git status', agentId: s.agentId })
  r = await $.command.run(run('text'))
  expect(r.text).not.toContain('waiting')
  expect(r.text).toContain('1 working · 0 sleeping')
})

test('a person who closed the pane gets it back at the next party: a birth while nobody works reopens it', async ($, on) => {
  const w = world(on)
  await $.session.start(session)
  const a = await spawn($, 'Explore', 'one')
  expect(w.opened.filter(id => id === 'agent-zoo').length).toBe(1)
  await $.command.run(run('close'))
  const b = await spawn($, 'Plan', 'two') // same party: one is still working
  expect(w.opened.filter(id => id === 'agent-zoo').length).toBe(1)
  await $.turn.complete(done(a.agentId!))
  await $.turn.complete(done(b.agentId!))
  await spawn($, 'Explore', 'three') // nobody works any more: a new party, the pane comes back
  expect(w.opened.filter(id => id === 'agent-zoo').length).toBe(2)
})

test('a resumed subagent is the same critter: a second spawn with its id and tool calls after sleep wake it, born stays 1', async ($, on) => {
  world(on, { fixedId: 'a1' })
  await $.session.start(session)
  const s = await $.agent.spawn({ tool_use_id: 'tu1', prompt: 'do it', description: 'long job', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' } })
  await $.turn.complete(done(s.agentId!))
  let r = await $.command.run(run('text'))
  expect(r.text).toContain('0 working · 1 sleeping · 1 born so far')
  // the engine reports the resume as another spawn under the same id
  await $.agent.spawn({ tool_use_id: 'tu1', prompt: 'do it', description: 'long job', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' } })
  r = await $.command.run(run('text'))
  expect(r.text).toContain('1 working · 0 sleeping · 1 born so far')
  expect(r.text).not.toContain('sleeping 💤')
  // ...or only as tool calls after its turn.complete
  await $.turn.complete(done(s.agentId!))
  await $.tool.call({ tool: 'Read', file_path: '/w/src/app.ts', agentId: s.agentId })
  r = await $.command.run(run('text'))
  expect(r.text).toContain('long job [general-purpose] — working')
  expect(r.text).toContain('1 tools, last: Read app.ts')
  expect(r.text).toContain('1 working · 0 sleeping · 1 born so far')
})

test('a critter that already went poof comes back as itself when its subagent resumes', { options: { sleepSeconds: 0.1 } }, async ($, on) => {
  const w = world(on)
  await $.session.start(session)
  const s = await $.agent.spawn({ tool_use_id: 'tu1', prompt: 'do it', description: 'long job', subagentType: 'Explore', provider: { plugin: 'engine', tier: 'core' } })
  await $.turn.complete(done(s.agentId!))
  await new Promise(res => setTimeout(res, 1800)) // past sleepSeconds and the poof animation
  await w.clock.advance(350) // sleeping -> vanishing
  await w.clock.advance(350) // vanishing -> gone
  let r = await $.command.run(run('text'))
  expect(r.text).toContain('nobody here')
  await $.tool.call({ tool: 'Grep', pattern: 'x', agentId: s.agentId })
  r = await $.command.run(run('text'))
  expect(r.text).toContain('long job [Explore] — working')
  expect(r.text).toContain('1 working · 0 sleeping · 1 born so far')
})

// A subagent that ends its turn to wait for its own background work (a long test run) is not done: the engine still
// lists it as waiting. It must stay in sight until its report, or until the engine no longer lists it as busy.
function statuses(on: On, s: Record<string, string>) {
  on('agent.list', () => ({ value: Object.entries(s).map(([id, status]) => ({ id, description: id, type: 'general-purpose', status })) }))
  return s
}

test('a subagent whose turn ends while its background work runs stays working (waiting) until its report', async ($, on) => {
  world(on)
  const st = statuses(on, {})
  on('agent.report', ($, e) => ({ text: e.text }))
  await $.session.start(session)
  const s = await spawn($, 'general-purpose', 'release job')
  st[s.agentId!] = 'waiting'
  await $.turn.complete(done(s.agentId!))
  let r = await $.command.run(run('text'))
  expect(r.text).toContain('release job [general-purpose] — waiting ⌛ on its background work')
  expect(r.text).toContain('1 working (1 waiting) · 0 sleeping')
  expect(r.text).not.toContain('sleeping 💤')
  st[s.agentId!] = 'completed'
  await $.agent.report({ agentId: s.agentId!, subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' }, status: 'completed', text: 'report' })
  r = await $.command.run(run('text'))
  expect(r.text).toContain('sleeping 💤')
  expect(r.text).toContain('0 working · 1 sleeping')
})

test('a waiting subagent falls asleep when the engine stops listing it as busy (no report seen)', async ($, on) => {
  const w = world(on)
  const st = statuses(on, {})
  await $.session.start(session)
  const s = await spawn($, 'general-purpose', 'e2e job')
  st[s.agentId!] = 'waiting'
  await $.turn.complete(done(s.agentId!))
  await w.clock.advance(3000)
  let r = await $.command.run(run('text'))
  expect(r.text).toContain('waiting ⌛ on its background work')
  st[s.agentId!] = 'completed'
  await w.clock.advance(3000)
  r = await $.command.run(run('text'))
  expect(r.text).toContain('0 working · 1 sleeping')
})

test('a waiting subagent that resumes with tool calls is plain working again', async ($, on) => {
  world(on)
  const st = statuses(on, {})
  await $.session.start(session)
  const s = await spawn($, 'general-purpose', 'build job')
  st[s.agentId!] = 'waiting'
  await $.turn.complete(done(s.agentId!))
  await $.tool.call({ tool: 'Read', file_path: '/w/build.log', agentId: s.agentId })
  const r = await $.command.run(run('text'))
  expect(r.text).toContain('build job [general-purpose] — working')
  expect(r.text).not.toContain('background work')
  expect(r.text).toContain('1 working · 0 sleeping')
})

test('a subagent the engine lists as completed at turn end sleeps at once', async ($, on) => {
  world(on)
  const st = statuses(on, {})
  await $.session.start(session)
  const s = await spawn($, 'Explore', 'quick look')
  st[s.agentId!] = 'completed'
  await $.turn.complete(done(s.agentId!))
  const r = await $.command.run(run('text'))
  expect(r.text).toContain('sleeping 💤')
})

test('a subagent waiting on long background work is not dropped as lost while the engine lists it busy', { options: { staleMinutes: 0.005 } }, async ($, on) => {
  const w = world(on)
  const st = statuses(on, {})
  await $.session.start(session)
  const s = await spawn($, 'general-purpose', 'long e2e')
  st[s.agentId!] = 'waiting'
  await $.turn.complete(done(s.agentId!))
  await new Promise(res => setTimeout(res, 450)) // stale window is 300 ms
  await w.clock.advance(3000) // the poll refreshes it from the engine's list
  await w.clock.advance(350)
  const r = await $.command.run(run('text'))
  expect(r.text).toContain('long e2e')
  expect(r.text).not.toContain('lost')
})

test('subagents are tagged with the current session and stay visible across /zoo mine and /zoo all', async ($, on) => {
  world(on)
  on('session.id', () => ({ value: 'sess-1' }))
  await $.session.start(session)
  await spawn($, 'Explore', 'session work')
  let r = await $.command.run(run('text'))
  expect(r.text).toContain('session work [Explore] — working')
  r = await $.command.run(run('all'))
  expect(r.text).toContain('showing all sessions')
  expect(r.text).toContain('1 working')
  r = await $.command.run(run('mine'))
  expect(r.text).toContain('showing this session only')
  expect(r.text).toContain('1 working')
})

// A finished agent is not a zoo resident: late events (a delayed notification after a session resume or compaction)
// must not bring its critter back, and a working critter whose agent the engine lists as finished must go to sleep.
const gone = async (w: ReturnType<typeof world>) => {
  await new Promise(res => setTimeout(res, 1800)) // past sleepSeconds and the poof animation
  await w.clock.advance(350)
  await w.clock.advance(350)
}

test('a late tool call from an agent the engine lists as completed does not revive a critter that went poof', { options: { sleepSeconds: 0.1 } }, async ($, on) => {
  const w = world(on)
  const st = statuses(on, {})
  await $.session.start(session)
  const s = await spawn($, 'Explore', 'finished job')
  await $.turn.complete(done(s.agentId!))
  await gone(w)
  st[s.agentId!] = 'completed'
  await $.tool.call({ tool: 'Grep', pattern: 'x', agentId: s.agentId })
  const r = await $.command.run(run('text'))
  expect(r.text).toContain('nobody here')
})

test('a late tool call revives nobody when the engine no longer lists the agent at all', { options: { sleepSeconds: 0.1 } }, async ($, on) => {
  const w = world(on)
  statuses(on, {})
  await $.session.start(session)
  const s = await spawn($, 'Explore', 'finished job')
  await $.turn.complete(done(s.agentId!))
  await gone(w)
  await $.tool.call({ tool: 'Grep', pattern: 'x', agentId: s.agentId })
  const r = await $.command.run(run('text'))
  expect(r.text).toContain('nobody here')
})

test('a sleeping critter is not woken by a late spawn event when the engine lists its agent as completed', async ($, on) => {
  world(on, { fixedId: 'a1' })
  const st = statuses(on, {})
  await $.session.start(session)
  const s = await spawn($, 'general-purpose', 'long job')
  await $.turn.complete(done(s.agentId!))
  st[s.agentId!] = 'completed'
  await spawn($, 'general-purpose', 'long job')
  const r = await $.command.run(run('text'))
  expect(r.text).toContain('0 working · 1 sleeping · 1 born so far')
})

test('a spawn event for an agent that is already finished in the engine list does not give birth to a critter', async ($, on) => {
  world(on, { fixedId: 'a9' })
  statuses(on, { a9: 'completed' })
  await $.session.start(session)
  await spawn($, 'general-purpose', 'replayed job')
  const r = await $.command.run(run('text'))
  expect(r.text).toContain('nobody here')
  expect(r.text).toContain('0 born so far')
})

test('a working critter whose agent the engine lists as completed falls asleep at the next poll, even without turn.complete', async ($, on) => {
  const w = world(on)
  const st = statuses(on, {})
  await $.session.start(session)
  const s = await spawn($, 'general-purpose', 'missed end')
  st[s.agentId!] = 'running'
  await w.clock.advance(3000)
  let r = await $.command.run(run('text'))
  expect(r.text).toContain('1 working · 0 sleeping')
  st[s.agentId!] = 'completed'
  await w.clock.advance(3000)
  r = await $.command.run(run('text'))
  expect(r.text).toContain('0 working · 1 sleeping')
})

test('a critter whose agent is not in the list yet is not put to sleep by the poll (spawn race)', async ($, on) => {
  const w = world(on)
  statuses(on, {})
  await $.session.start(session)
  await spawn($, 'general-purpose', 'just born')
  await w.clock.advance(3000)
  const r = await $.command.run(run('text'))
  expect(r.text).toContain('1 working · 0 sleeping')
})

test('an agent.report for a plainly working critter puts it to sleep', async ($, on) => {
  world(on)
  on('agent.report', ($, e) => ({ text: e.text }))
  await $.session.start(session)
  const s = await spawn($, 'general-purpose', 'reported job')
  await $.agent.report({ agentId: s.agentId!, subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' }, status: 'completed', text: 'report' })
  const r = await $.command.run(run('text'))
  expect(r.text).toContain('0 working · 1 sleeping')
})
