import { expect, test } from 'claude-code/testing'

import { DELETE_BATCH, parseSessions, USAGE } from '../hooks/wipe'

type Body = Extract<Parameters<typeof test>[1], (...args: any[]) => unknown>
type Kit = Parameters<Body>[0]
type On = Parameters<Body>[1]
type RunInput = Parameters<Kit['command']['run']>[0]

type Row = { sessionId: string; title: string; isArchived?: boolean; isRunning?: boolean; live?: boolean; pid?: number; state?: string; pinned?: boolean }
type Call = { server: string; tool: string; args?: Record<string, unknown> }
type Answer = { exitCode: number; stdout: string; stderr: string }

const SESSION_PS = '/home/me/.config/Claude/claude-code/2.1.345/abc/claude --input-format stream-json --output-format stream-json'

type Arrange = {
  rows: Row[]
  /** Ids the app refuses to archive, with its answer. */
  refuse?: Record<string, string>
  /** pid → `ps -o args=` output; a pid not here has exited. */
  ps?: Record<number, string>
  /** Ids `delete_session` keeps. */
  keep?: string[]
  isDesktop?: boolean
}

/** A fake desktop app: list, pin, archive and delete act on `rows`; ps and kill on `ps`. */
function arrange(on: On, { rows, refuse = {}, ps = {}, keep = [], isDesktop = true }: Arrange) {
  const calls: Call[] = []
  const ran: string[] = []
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('mcp.call', (_$, e) => {
    const call = e as unknown as Call
    calls.push(call)
    if (!isDesktop) throw new Error(`$.mcp.call: no connected MCP tool "${call.tool}"`)
    const text = (body: string) => ({ value: { content: [{ type: 'text', text: body }] } as never })
    const row = rows.find(one => one.sessionId === call.args?.session_id)
    switch (call.tool) {
      case 'list_sessions':
        return text(JSON.stringify(rows.filter(one => call.args?.include_archived === true || one.isArchived !== true)))
      case 'set_pinned':
        if (row) row.pinned = call.args?.pinned === true

        return text('ok')
      case 'archive_session':
        if (row && refuse[row.sessionId] !== undefined) return text(refuse[row.sessionId])
        if (row?.pinned) return text('Not archived: pinned')
        if (row) Object.assign(row, { isArchived: true, live: false })

        return text('Archived')
      case 'delete_session': {
        const ids = (call.args?.session_ids as string[]) ?? []
        for (const id of ids.filter(one => !keep.includes(one))) rows.splice(rows.findIndex(one => one.sessionId === id), 1)

        return text(keep.length > 0 ? `Skipped ${keep.length}: open on screen` : `Deleted ${ids.length}`)
      }
      default:
        return text('ok')
    }
  })
  on('process.run', (_$, e) => {
    const argv = e.argv.join(' ')
    ran.push(argv)
    const pid = Number(e.argv.at(-1))
    const answer: Answer =
      e.argv[0] === 'ps' ? (ps[pid] === undefined ? { exitCode: 1, stdout: '', stderr: '' } : { exitCode: 0, stdout: `${ps[pid]}\n`, stderr: '' }) : { exitCode: 0, stdout: '', stderr: '' }

    return { value: answer } as never
  })
  const writes = () => calls.filter(one => one.tool !== 'list_sessions').map(one => `${one.tool} ${JSON.stringify(one.args)}`)

  return { calls, ran, rows, writes }
}

const run = async ($: Kit, args: string) => (await $.command.run({ command: 'wipe-sessions', args } as RunInput)).text ?? ''

const idle = (id: string, extra: Partial<Row> = {}): Row => ({ sessionId: id, title: `T ${id}`, state: 'idle', ...extra })

test('parseSessions reads the rows and drops one without an id', () => {
  const got = parseSessions(JSON.stringify([{ sessionId: 'a', title: 'A', live: true, pid: 7, pinned: true, state: 'idle' }, { title: 'no id' }]))
  expect(got).toEqual([{ id: 'a', title: 'A', isArchived: false, isRunning: false, isLive: true, pid: 7, state: 'idle', isPinned: true }])
})

test('bare shows counts and changes nothing', async ($, on) => {
  const { writes, ran } = arrange(on, {
    rows: [idle('a', { live: true, pid: 11 }), idle('b', { pinned: true }), idle('c', { state: 'working', isRunning: true, live: true, pid: 12 }), idle('d', { isArchived: true })],
  })
  const text = await run($, '')
  expect(writes()).toEqual([])
  expect(ran).toEqual([])
  expect(text).toContain('stop 1 idle session process (pid 11)')
  expect(text).toContain('archive 2 idle sessions, 1 pinned (unpinned first); 1 busy left alone')
  expect(text).toContain('delete 1 archived session for good')
})

test('ram kills only idle session processes whose pid is still a session', async ($, on) => {
  const { ran, writes } = arrange(on, {
    rows: [
      idle('a', { live: true, pid: 11 }),
      idle('b', { live: true, pid: 12, state: 'needs_input' }),
      idle('c', { live: true, pid: 13, isRunning: true }),
      idle('d', { live: true, pid: 14 }),
      idle('e', { live: false }),
    ],
    ps: { 11: SESSION_PS, 14: '/usr/bin/vim' },
  })
  const text = await run($, 'ram')
  expect(ran).toEqual(['ps -o args= -p 11', 'kill -KILL 11', 'ps -o args= -p 14'])
  expect(writes()).toEqual([])
  expect(text).toContain('stopped 1 idle session process, 1 left')
  expect(text).toContain('pid 14 is not a session process now')
})

test('archive unpins, archives idle sessions, leaves busy ones and re-pins a refused one', async ($, on) => {
  const { rows, writes } = arrange(on, {
    rows: [idle('a', { pinned: true }), idle('b'), idle('c', { pinned: true }), idle('d', { state: 'working', isRunning: true })],
    refuse: { c: 'Not archived: open on screen' },
  })
  const text = await run($, 'archive')
  expect(writes()).toEqual([
    'set_pinned {"session_id":"a","pinned":false}',
    'archive_session {"session_id":"a","reason":"/wipe-sessions archive"}',
    'archive_session {"session_id":"b","reason":"/wipe-sessions archive"}',
    'set_pinned {"session_id":"c","pinned":false}',
    'archive_session {"session_id":"c","reason":"/wipe-sessions archive"}',
    'set_pinned {"session_id":"c","pinned":true}',
  ])
  expect(rows.filter(one => one.isArchived).map(one => one.sessionId)).toEqual(['a', 'b'])
  expect(rows.find(one => one.sessionId === 'c')?.pinned).toBe(true)
  expect(text).toContain('archived 2 sessions (1 busy session left alone), 1 refused')
  expect(text).toContain('T c: Not archived: open on screen')
})

test(`delete sends archived sessions in batches of ${DELETE_BATCH} and reports what the app kept`, async ($, on) => {
  const archived = Array.from({ length: DELETE_BATCH + 3 }, (_, i) => idle(`x${i}`, { isArchived: true }))
  const { calls, rows } = arrange(on, { rows: [idle('live'), ...archived], keep: ['x2'] })
  const text = await run($, 'delete')
  const batches = calls.filter(one => one.tool === 'delete_session').map(one => (one.args?.session_ids as string[]).length)
  expect(batches).toEqual([DELETE_BATCH, 3])
  expect(rows.map(one => one.sessionId)).toEqual(['live', 'x2'])
  expect(text).toContain(`deleted ${DELETE_BATCH + 2} archived sessions, 1 kept`)
  expect(text).toContain('app said: Skipped 1: open on screen')
})

test('all archives, frees what was refused, then deletes only what was archived before the run', async ($, on) => {
  const { calls, ran, rows } = arrange(on, {
    rows: [idle('a', { live: true, pid: 11 }), idle('b', { live: true, pid: 12 }), idle('old', { isArchived: true })],
    refuse: { b: 'Not archived: open on screen' },
    ps: { 12: SESSION_PS },
  })
  const text = await run($, 'all')
  expect(ran).toEqual(['ps -o args= -p 12', 'kill -KILL 12'])
  expect(calls.find(one => one.tool === 'delete_session')?.args?.session_ids).toEqual(['old'])
  expect(rows.map(one => [one.sessionId, one.isArchived === true])).toEqual([
    ['a', true],
    ['b', false],
  ])
  expect(text.split('\n')[0]).toContain('archived 1 session, 1 refused')
  expect(text).toContain('RAM: stopped 1 idle session process')
  expect(text).toContain('Delete: deleted 1 archived session')
})

test('all with nothing archived before the run deletes nothing', async ($, on) => {
  const { calls, rows } = arrange(on, { rows: [idle('a')] })
  const text = await run($, 'all')
  expect(calls.some(one => one.tool === 'delete_session')).toBe(false)
  expect(rows[0]?.isArchived).toBe(true)
  expect(text).toContain('Delete: no sessions were archived before this run')
})

test('an unknown step prints the usage and changes nothing', async ($, on) => {
  const { calls } = arrange(on, { rows: [idle('a')] })
  expect(await run($, 'everything')).toBe(USAGE)
  expect(calls).toEqual([])
})

test('outside the desktop app it says so', async ($, on) => {
  arrange(on, { rows: [], isDesktop: false })
  expect(await run($, '')).toContain("only the desktop app's Code tab has its session tools")
})
