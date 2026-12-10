import { expect, mock, test } from 'claude-code/testing'

import { bare, endsOnQuestion, isAppTurn, MARKS, parseRow, PERMISSION_CHECK_MS, titled } from '../hooks/mark'

type Body = Extract<Parameters<typeof test>[1], (...args: any[]) => unknown>
type Kit = Parameters<Body>[0]
type Stub = Parameters<Body>[1]
type ToolInput = Parameters<Kit['tool']['call']>[0]
type TurnInput = Parameters<Kit['turn']['complete']>[0]
type StartInput = Parameters<Kit['turn']['start']>[0]

type Call = { server: string; tool: string; args?: Record<string, unknown> }

const { waiting: RED, working: YELLOW, done: GREEN } = MARKS

/** A fake sidebar row behind the desktop app's MCP servers; returns every call made. */
function arrange(on: Stub, row: { title: string; pinned: boolean; state?: string } = { title: 'Fix the login', pinned: false }, isDesktop = true) {
  const calls: Call[] = []
  /** The row as each tool call saw it while it ran. */
  const during: (typeof row)[] = []
  /** While set, every tool call waits for it, as a call held at a permission prompt does. */
  const gate: { open?: Promise<void> } = {}
  on('session.start', () => ({ cwd: '/work' }))
  const clock = mock.clock(on)
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('tool.call', async () => {
    during.push({ ...row })
    await gate.open

    return { result: 'answered' }
  })
  on('turn.complete', () => ({ text: '' }))
  on('turn.start', (_$, e) => ({ turnId: (e as { turnId: string }).turnId }) as never)
  on('mcp.call', (_$, e) => {
    const call = e as unknown as Call
    calls.push(call)
    if (!isDesktop) throw new Error(`$.mcp.call: no connected MCP tool "${call.tool}"`)
    if (call.tool === 'get_session') return { value: { content: [{ type: 'text', text: JSON.stringify(row) }] } as never }
    if (call.tool === 'set_pinned') row.pinned = call.args?.pinned === true
    if (call.tool === 'set_session_title') row.title = String(call.args?.title)

    return { value: { content: [{ type: 'text', text: 'ok' }] } as never }
  })

  return { calls, row, clock, during, gate }
}

const finish = ($: Kit, answer = 'Done: the tests pass.', extra: Record<string, unknown> = {}) =>
  $.turn.complete({ answer, durationMs: 1, isAborted: false, turnId: 'turn', ...extra } as unknown as TurnInput)

const start = ($: Kit, extra: Record<string, unknown> = {}) =>
  $.turn.start({ text: 'next', turnId: 'next', ...extra } as unknown as StartInput)

const writes = (calls: Call[]) => calls.filter(call => call.tool !== 'get_session').map(call => `${call.tool} ${JSON.stringify(call.args)}`)

test('parseRow reads title, pinned and state, and rejects anything else', () => {
  expect(parseRow('{"title":"T","pinned":true}')).toEqual({ title: 'T', isPinned: true })
  expect(parseRow('{"title":"T","state":"needs_input"}')).toEqual({ title: 'T', isPinned: false, state: 'needs_input' })
  expect(parseRow('{"title":"T"}')).toEqual({ title: 'T', isPinned: false })
  expect(parseRow('not json')).toBe(null)
  expect(parseRow('{"pinned":true}')).toBe(null)
})

test('titled swaps whichever mark is in front, and bare takes it off', () => {
  expect(titled('T', 'working')).toBe(`${YELLOW}T`)
  expect(titled(`${YELLOW}T`, 'done')).toBe(`${GREEN}T`)
  expect(titled(`${GREEN}T`, 'waiting')).toBe(`${RED}T`)
  expect(bare(`${RED}T`)).toBe('T')
  expect(bare('T')).toBe('T')
})

test('endsOnQuestion reads the last non-empty line, ignoring trailing emphasis', () => {
  expect(endsOnQuestion('Done.\n\nMerge it?')).toBe(true)
  expect(endsOnQuestion('Done.\n\n**Merge it?**\n\n')).toBe(true)
  expect(endsOnQuestion('Is it done? Yes.\n\nAll green.')).toBe(false)
  expect(endsOnQuestion('')).toBe(false)
})

test('working while a turn runs, green and pinned when it ends asking nothing', async ($, on) => {
  const { calls, row } = arrange(on)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await start($)
  expect(row).toEqual({ title: `${YELLOW}Fix the login`, pinned: false })
  await finish($)
  expect(row).toEqual({ title: `${GREEN}Fix the login`, pinned: true })
  expect(writes(calls)).toEqual([
    `set_session_title {"session_id":"self","title":"${YELLOW}Fix the login"}`,
    `set_pinned {"session_id":"self","pinned":true}`,
    `set_session_title {"session_id":"self","title":"${GREEN}Fix the login"}`,
  ])
})

test('a green row is unpinned once your next message starts a turn', async ($, on) => {
  const { row } = arrange(on)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await start($)
  await finish($)
  expect(row.pinned).toBe(true)
  await start($)
  expect(row).toEqual({ title: `${YELLOW}Fix the login`, pinned: false })
})

test('a red turn that ends green keeps the pin it already has', async ($, on) => {
  const { calls } = arrange(on)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await finish($, 'Ready?')
  await finish($)
  expect(writes(calls).filter(call => call.startsWith('set_pinned'))).toEqual([`set_pinned {"session_id":"self","pinned":true}`])
})

test('a turn that ends on a question goes red and pinned; the next turn unpins it and goes yellow', async ($, on) => {
  const { row } = arrange(on)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await start($)
  await finish($, 'Built it.\n\nMerge it into main?')
  expect(row).toEqual({ title: `${RED}Fix the login`, pinned: true })
  await start($)
  expect(row).toEqual({ title: `${YELLOW}Fix the login`, pinned: false })
})

test('a row you pinned yourself stays pinned through every color', async ($, on) => {
  const { row } = arrange(on, { title: 'Mine', pinned: true })
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await finish($, 'Ready?')
  await start($)
  await finish($)
  expect(row).toEqual({ title: `${GREEN}Mine`, pinned: true })
})

test('a stopped turn ends green even when its text asks something', async ($, on) => {
  const { row } = arrange(on)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await finish($, 'Shall I go on?', { isAborted: true })
  expect(row).toEqual({ title: `${GREEN}Fix the login`, pinned: true })
})

test("a sub-agent's turns change nothing", async ($, on) => {
  const { calls } = arrange(on)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await start($, { agentId: 'agent-1' })
  await finish($, 'Ready?', { agentId: 'agent-1' })
  expect(calls).toEqual([])
})

test('AskUserQuestion is red and pinned while it waits, yellow again once answered', async ($, on) => {
  const { row, during } = arrange(on)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  const ran = await $.tool.call({ tool: 'AskUserQuestion', tool_use_id: 'q', questions: [] } as unknown as ToolInput)
  expect('result' in ran ? ran.result : ran.text).toBe('answered')
  expect(during).toEqual([{ title: `${RED}Fix the login`, pinned: true }])
  expect(row).toEqual({ title: `${YELLOW}Fix the login`, pinned: false })
})

test('other tools pass straight through', async ($, on) => {
  const { calls } = arrange(on)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await $.tool.call({ tool: 'Bash', tool_use_id: 'b', command: 'ls' } as unknown as ToolInput)
  expect(calls).toEqual([])
})

const PEER_NOTE =
  'Another Claude session sent a message:\n<cross-session-message from="local_1" from-name="Other">Step 2</cross-session-message>'

test('isAppTurn knows the turns the app starts, behind any system reminders', () => {
  expect(isAppTurn(PEER_NOTE)).toBe(true)
  expect(isAppTurn('<system-reminder>\nnote\n</system-reminder>\n\n<side-sessions-event>None working.</side-sessions-event>')).toBe(true)
  expect(isAppTurn('<agent-message from="a1">report</agent-message>')).toBe(true)
  expect(isAppTurn('[SYSTEM NOTIFICATION - NOT USER INPUT]\n<task-notification>…')).toBe(true)
  expect(isAppTurn('Merge and probe')).toBe(false)
  expect(isAppTurn('Why did <side-sessions-event> fire?')).toBe(false)
  expect(isAppTurn('<system-reminder>x</system-reminder>\nStart the probe')).toBe(false)
})

test("another session's message keeps the pin; your next message drops it", async ($, on) => {
  const { row } = arrange(on)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await start($)
  await finish($)
  await start($, { text: PEER_NOTE })
  expect(row).toEqual({ title: `${YELLOW}Fix the login`, pinned: true })
  await finish($)
  expect(row).toEqual({ title: `${GREEN}Fix the login`, pinned: true })
  await start($)
  expect(row).toEqual({ title: `${YELLOW}Fix the login`, pinned: false })
})

test('an app turn on a row the mod never pinned pins nothing', async ($, on) => {
  const { row } = arrange(on)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await start($, { text: PEER_NOTE })
  expect(row).toEqual({ title: `${YELLOW}Fix the login`, pinned: false })
})

/**
 * Runs a Bash call whose check answers `decision` and holds it open past `PERMISSION_CHECK_MS`, as a prompt does; returns
 * the row as it was while held, and lets the call end. The kit cannot hold a call at a prompt (an `ask` goes to
 * `ui.ask`, which tests cannot mock), so the engine's check is run first with `decision`, and the kit's own check inside
 * the call answers `allow`; the gate then holds the call where the prompt would.
 */
async function heldCall($: Kit, on: Stub, decision: string, state: string) {
  const arranged = arrange(on, { title: 'Fix the login', pinned: false, state })
  const answers = [decision, 'allow']
  on('tool.check', () => ({ decision: answers.shift() ?? 'allow' }) as never)
  let open: () => void = () => {}
  arranged.gate.open = new Promise(resolve => (open = resolve))
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await $.tool.check({ tool: 'Bash', tool_use_id: 'b', input: { command: 'rm x' } } as never)
  const pending = $.tool.call({ tool: 'Bash', tool_use_id: 'b', command: 'rm x' } as unknown as ToolInput)
  await arranged.clock.advance(PERMISSION_CHECK_MS)
  await arranged.clock.settle()
  const held = { title: arranged.row.title, pinned: arranged.row.pinned }
  open()
  await pending

  return { ...arranged, held }
}

test('a call held at a prompt the app shows is red and pinned until it ends', async ($, on) => {
  const { held, row } = await heldCall($, on, 'ask', 'needs_input')
  expect(held).toEqual({ title: `${RED}Fix the login`, pinned: true })
  expect([row.title, row.pinned]).toEqual([`${YELLOW}Fix the login`, false])
})

test('a slow call whose check allowed it never asks the app', async ($, on) => {
  const { calls } = await heldCall($, on, 'allow', 'needs_input')
  expect(calls).toEqual([])
})

test('a slow ask the app does not show as waiting (auto mode deciding) changes nothing', async ($, on) => {
  const { calls } = await heldCall($, on, 'ask', 'working')
  expect(writes(calls)).toEqual([])
})

test('outside the desktop app the calls fail quietly and /needs-me says why', async ($, on) => {
  arrange(on, undefined, false)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await finish($)
  const answer = await $.command.run({ command: 'needs-me', args: '' } as never)
  expect(JSON.stringify(answer)).toContain('done failed')
})
