import { expect, mock, test } from 'claude-code/testing'

import { MARK, marked, parseRow, unmarked } from '../hooks/mark'

type Body = Extract<Parameters<typeof test>[1], (...args: any[]) => unknown>
type Kit = Parameters<Body>[0]
type Stub = Parameters<Body>[1]
type ToolInput = Parameters<Kit['tool']['call']>[0]
type TurnInput = Parameters<Kit['turn']['complete']>[0]
type StartInput = Parameters<Kit['turn']['start']>[0]

type Call = { server: string; tool: string; args?: Record<string, unknown> }

/** A fake sidebar row behind the desktop app's MCP servers; returns every call made. */
function arrange(on: Stub, row = { title: 'Fix the login', pinned: false }, isDesktop = true) {
  const calls: Call[] = []
  /** The row as each tool call saw it while it ran. */
  const during: (typeof row)[] = []
  on('session.start', () => ({ cwd: '/work' }))
  const clock = mock.clock(on)
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('tool.call', () => {
    during.push({ ...row })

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

  return { calls, row, clock, during }
}

const turn = ($: Kit, extra: Record<string, unknown> = {}) =>
  $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 'turn', ...extra } as unknown as TurnInput)

const start = ($: Kit, extra: Record<string, unknown> = {}) => $.turn.start({ text: 'next', turnId: 'next', ...extra } as unknown as StartInput)

const writes = (calls: Call[]) => calls.filter(call => call.tool !== 'get_session').map(call => `${call.tool} ${JSON.stringify(call.args)}`)

test('parseRow reads title and pinned, and rejects anything else', () => {
  expect(parseRow('{"title":"T","pinned":true}')).toEqual({ title: 'T', isPinned: true })
  expect(parseRow('{"title":"T"}')).toEqual({ title: 'T', isPinned: false })
  expect(parseRow('not json')).toBe(null)
  expect(parseRow('{"pinned":true}')).toBe(null)
})

test('marked and unmarked add and remove the mark once', () => {
  expect(marked('T')).toBe(`${MARK}T`)
  expect(marked(`${MARK}T`)).toBe(`${MARK}T`)
  expect(unmarked(`${MARK}T`)).toBe('T')
  expect(unmarked('T')).toBe('T')
})

test('a finished turn pins the row and marks the title; your next message puts both back', async ($, on) => {
  const { calls, row, clock } = arrange(on)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await turn($)
  expect(row).toEqual({ title: `${MARK}Fix the login`, pinned: true })

  await start($)
  await clock.settle()
  expect(row).toEqual({ title: 'Fix the login', pinned: false })
  expect(writes(calls)).toEqual([
    'set_pinned {"session_id":"self","pinned":true}',
    `set_session_title {"session_id":"self","title":"${MARK}Fix the login"}`,
    'set_pinned {"session_id":"self","pinned":false}',
    'set_session_title {"session_id":"self","title":"Fix the login"}',
  ])
})

test('a row you pinned yourself stays pinned after your message', async ($, on) => {
  const { row, clock } = arrange(on, { title: 'Mine', pinned: true })
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await turn($)
  await start($)
  await clock.settle()
  expect(row).toEqual({ title: 'Mine', pinned: true })
})

test("a stopped turn and a sub-agent's turns change nothing", async ($, on) => {
  const { calls, clock } = arrange(on)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await turn($, { isAborted: true })
  await turn($, { agentId: 'agent-1' })
  await start($, { agentId: 'agent-1' })
  await clock.settle()
  expect(calls).toEqual([])
})

test('AskUserQuestion marks the row while it waits and puts it back once answered', async ($, on) => {
  const { row, during } = arrange(on)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  const ran = await $.tool.call({ tool: 'AskUserQuestion', tool_use_id: 'q', questions: [] } as unknown as ToolInput)
  expect('result' in ran ? ran.result : ran.text).toBe('answered')
  expect(during).toEqual([{ title: `${MARK}Fix the login`, pinned: true }])
  expect(row).toEqual({ title: 'Fix the login', pinned: false })
})

test('other tools pass straight through', async ($, on) => {
  const { calls } = arrange(on)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await $.tool.call({ tool: 'Bash', tool_use_id: 'b', command: 'ls' } as unknown as ToolInput)
  expect(calls).toEqual([])
})

test('outside the desktop app the calls fail quietly and /needs-me says why', async ($, on) => {
  arrange(on, undefined, false)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await turn($)
  const answer = await $.command.run({ command: 'needs-me', args: '' } as never)
  expect(JSON.stringify(answer)).toContain('mark failed')
})
