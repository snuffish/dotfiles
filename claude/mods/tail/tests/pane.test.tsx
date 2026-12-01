import { expect, mock, test } from 'claude-code/testing'

import { fail, HOME, listArgv, listOf, ok, PC_RUN, SESSION, showArgv, showOf } from './fixture'

type Body = Extract<Parameters<typeof test>[1], (...args: any[]) => unknown>
type Kit = Parameters<Body>[0]
type On = Parameters<Body>[1]
type Run = ReturnType<typeof ok>
type RunInput = Parameters<Kit['command']['run']>[0]

/** Answers by argv. A function answer runs per read, so a test can change what the next read returns. */
type Answers = Record<string, Run | (() => Run | Promise<Run>)>

function arrange(on: On, answers: Answers) {
  const ran: string[] = []
  const opened: string[] = []
  const clock = mock.clock(on)
  const shown = { id: 'tail', title: 'Tail', isFocused: true, isShown: true, isPlaced: true }
  /** The panes the host reports; a test empties it to close the pane. */
  const host = { panes: [shown] }
  const closed: string[] = []
  on('ui.panes', () => ({ value: host.panes }) as never)
  on('ui.close', ($, e) => {
    const { id } = e as { id: string }
    closed.push(id)
    host.panes = host.panes.filter(one => one.id !== id)

    return { value: undefined } as never
  })
  on('env.get', () => ({ value: HOME }) as never)
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('ui.open', ($, e) => {
    opened.push((e as { id: string }).id)

    return { value: { id: (e as { id: string }).id } } as never
  })
  on('process.run', async ($, e) => {
    const key = e.argv.join(' ')
    ran.push(key)
    const answer = answers[key]

    return { value: answer === undefined ? fail(`no fixture: ${key}`) : typeof answer === 'function' ? await answer() : answer }
  })

  return { ran, opened, closed, clock, host }
}

const reads = (ran: string[], key: string) => ran.filter(one => one === key).length

const pane = ($: Kit, scroll: { offset: number; bodyRows: number } | null = { offset: 0, bodyRows: 40 }) =>
  $.ui.mount({
    plugin: 'tail',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'tail',
    props: { title: 'Tail', isFocused: true, bodyColumns: 80, placement: 'dock', ...(scroll === null ? {} : { scroll }) } as never,
    viewport: { columns: 80, rows: 40 },
  })

const textOf = async (drawn: Awaited<ReturnType<typeof pane>>) => (await drawn.find({ key: 'tail' }))?.text ?? ''

async function open($: Kit, clock: ReturnType<typeof mock.clock>, args = '') {
  const result = await $.command.run({ command: 'tail', args } as RunInput)
  await clock.settle()

  return result
}

const SEVERAL: Answers = { [listArgv()]: ok(JSON.stringify(listOf(false))) }

test('/tail opens the pane and answers with nothing for the model', async ($, on) => {
  const { opened, clock } = arrange(on, SEVERAL)
  const result = await open($, clock)
  expect(result).toEqual({})
  expect(opened).toEqual(['tail'])
})

test('the list draws the rows; Running hides finished tasks and All shows them', async ($, on) => {
  const { clock } = arrange(on, SEVERAL)
  await open($, clock)
  const drawn = await pane($)
  let text = await textOf(drawn)
  expect(text).toContain('Background tasks')
  expect(text).toContain('bfakerun1')
  expect(text).toContain('Run the fake server')
  expect(text).toContain('proj/11111111')
  expect(text).toContain('afakestale00000001')
  expect(text).not.toContain('bfakedone')

  await drawn.press({ key: 'tail:filter:all' })
  text = await textOf(drawn)
  expect(text).toContain('bfakedone')
  expect(text).toContain('done exit 1')
  expect(text).toContain('killed')
})

test('an empty list says so, and Running points at All', async ($, on) => {
  const { clock } = arrange(on, { [listArgv()]: ok('[]') })
  await open($, clock)
  const drawn = await pane($)
  expect(await textOf(drawn)).toContain('Nothing is running')
  await drawn.press({ key: 'tail:filter:all' })
  expect(await textOf(drawn)).toContain('No background tasks in the last 6 hours')
})

test('the PC is off until the toggle: no --pc, then --pc, read once per ten seconds', async ($, on) => {
  const { ran, clock } = arrange(on, { ...SEVERAL, [listArgv(true)]: ok(JSON.stringify(listOf(true))) })
  await open($, clock)
  const drawn = await pane($)
  expect(ran.filter(one => one.includes('--pc'))).toEqual([])
  expect(await textOf(drawn)).toContain('○ PC off')

  await drawn.press({ key: 'tail:pc' })
  await clock.settle()
  let text = await textOf(drawn)
  expect(text).toContain('● PC on')
  expect(text).toContain(PC_RUN)
  expect(reads(ran, listArgv(true))).toBe(1)

  await clock.advance(8000)
  await clock.settle()
  expect(reads(ran, listArgv(true))).toBe(1)
  await clock.advance(4000)
  await clock.settle()
  expect(reads(ran, listArgv(true))).toBe(2)
  text = await textOf(drawn)
  expect(text).toContain('PC')
})

test('a second press turns the PC off: the list drops --pc and the PC run', async ($, on) => {
  const { ran, clock } = arrange(on, { ...SEVERAL, [listArgv(true)]: ok(JSON.stringify(listOf(true))) })
  await open($, clock)
  const drawn = await pane($)
  await drawn.press({ key: 'tail:pc' })
  await clock.settle()
  expect(await textOf(drawn)).toContain(PC_RUN)
  const plainReads = reads(ran, listArgv())

  await drawn.press({ key: 'tail:pc' })
  await clock.settle()
  const text = await textOf(drawn)
  expect(text).toContain('○ PC off')
  expect(text).not.toContain(PC_RUN)
  expect(reads(ran, listArgv())).toBe(plainReads + 1)
  expect(reads(ran, listArgv(true))).toBe(1)
})

test('an id that is not a task id never reaches a process', async ($, on) => {
  const { ran, opened, clock } = arrange(on, SEVERAL)
  const result = await $.command.run({ command: 'tail', args: 'x; touch y' } as RunInput)
  await clock.settle()
  expect(result.text).toContain('is not a task id')
  expect(opened).toEqual([])
  expect(ran).toEqual([])
})

test('a failed read and a bad document render the error line', async ($, on) => {
  const { clock } = arrange(on, { [listArgv()]: fail('tail_task: the PC did not answer within 20 s') })
  await open($, clock)
  const drawn = await pane($)
  expect(await textOf(drawn)).toContain('✗ the PC did not answer within 20 s')
})

test('a script that prints no JSON renders the error line', async ($, on) => {
  const { clock } = arrange(on, { [listArgv()]: ok('Traceback: nope') })
  await open($, clock)
  const drawn = await pane($)
  expect(await textOf(drawn)).toContain('✗ tail: the script did not print JSON')
})

test('a row opens its detail with its session, and back returns to the list', async ($, on) => {
  const { ran, clock } = arrange(on, {
    ...SEVERAL,
    [showArgv('bfakerun1', SESSION)]: ok(JSON.stringify(showOf('bfakerun1', 'running', ['start', 'step 2']))),
  })
  await open($, clock)
  const drawn = await pane($)
  await drawn.press({ key: `tail:open:bfakerun1:${SESSION.slice(0, 8)}` })
  await clock.settle()
  const text = await textOf(drawn)
  expect(text).toContain('‹ back')
  expect(text).toContain(' running ')
  expect(text).toContain('step 2')
  expect(text).toContain('following')
  expect(reads(ran, showArgv('bfakerun1', SESSION))).toBe(1)

  await drawn.press({ key: 'tail:back' })
  await clock.settle()
  expect(await textOf(drawn)).toContain('Background tasks')
})

test('/tail <id> opens that task: the id is one argument after --', async ($, on) => {
  const { ran, clock } = arrange(on, {
    [showArgv('bfakerun1')]: ok(JSON.stringify(showOf('bfakerun1', 'running', ['start']))),
  })
  await open($, clock, 'bfakerun1')
  expect(ran).toEqual([showArgv('bfakerun1')])
  expect(ran[0]).toContain(' -- bfakerun1')
})

test('a running detail is re-read every two seconds and stops at the end', async ($, on) => {
  let state = 'running'
  let lines = ['start']
  const { ran, clock } = arrange(on, {
    ...SEVERAL,
    [showArgv('bfakerun1', SESSION)]: () => ok(JSON.stringify(showOf('bfakerun1', state, lines))),
  })
  await open($, clock)
  const drawn = await pane($)
  await drawn.press({ key: `tail:open:bfakerun1:${SESSION.slice(0, 8)}` })
  await clock.settle()
  expect(reads(ran, showArgv('bfakerun1', SESSION))).toBe(1)

  lines = ['start', 'more']
  await clock.advance(2000)
  await clock.settle()
  expect(reads(ran, showArgv('bfakerun1', SESSION))).toBe(2)
  expect(await textOf(drawn)).toContain('more')

  state = 'done exit 0'
  lines = ['start', 'more', '[exited with code 0]']
  await clock.advance(2000)
  await clock.settle()
  expect(reads(ran, showArgv('bfakerun1', SESSION))).toBe(3)
  expect(await textOf(drawn)).toContain('ended; not polling')

  await clock.advance(10_000)
  await clock.settle()
  expect(reads(ran, showArgv('bfakerun1', SESSION))).toBe(3)
})

for (const ended of ['stale', 'gone'] as const) {
  test(`a ${ended} task stops polling and the refresh button reads it again`, async ($, on) => {
    let state = ended
    const { ran, clock } = arrange(on, {
      ...SEVERAL,
      [showArgv('afakestale00000001', SESSION)]: () => ok(JSON.stringify(showOf('afakestale00000001', state, ['quiet']))),
    })
    await open($, clock)
    const drawn = await pane($)
    await drawn.press({ key: 'tail:filter:all' })
    await drawn.press({ key: `tail:open:afakestale00000001:${SESSION.slice(0, 8)}` })
    await clock.settle()
    expect(reads(ran, showArgv('afakestale00000001', SESSION))).toBe(1)

    await clock.advance(20_000)
    await clock.settle()
    expect(reads(ran, showArgv('afakestale00000001', SESSION))).toBe(1)

    state = 'running' as typeof ended
    await drawn.press({ key: 'tail:refresh' })
    await clock.settle()
    expect(reads(ran, showArgv('afakestale00000001', SESSION))).toBe(2)
    await clock.advance(2000)
    await clock.settle()
    expect(reads(ran, showArgv('afakestale00000001', SESSION))).toBe(3)
  })
}

test('a read still pending makes the ticks start no new process; once it lands the poll goes on', async ($, on) => {
  let release: () => void = () => undefined
  const held = new Promise<void>(resolve => {
    release = resolve
  })
  const { ran, clock } = arrange(on, {
    ...SEVERAL,
    [showArgv('bfakerun1', SESSION)]: async () => {
      await held

      return ok(JSON.stringify(showOf('bfakerun1', 'running', ['start'])))
    },
  })
  await open($, clock)
  const drawn = await pane($)
  await drawn.press({ key: `tail:open:bfakerun1:${SESSION.slice(0, 8)}` })
  expect(reads(ran, showArgv('bfakerun1', SESSION))).toBe(1)

  await clock.advance(6000)
  expect(reads(ran, showArgv('bfakerun1', SESSION))).toBe(1)

  release()
  await clock.settle()
  expect(reads(ran, showArgv('bfakerun1', SESSION))).toBe(1)
  await clock.advance(2000)
  await clock.settle()
  expect(reads(ran, showArgv('bfakerun1', SESSION))).toBe(2)
})

test('a read that throws leaves the pane alive and the next tick reads again', async ($, on) => {
  let calls = 0
  const { ran, clock } = arrange(on, {
    [listArgv()]: () => {
      calls += 1
      if (calls === 1) throw new Error('spawn failed')

      return ok(JSON.stringify(listOf(false)))
    },
  })
  await open($, clock)
  const drawn = await pane($)
  expect(await textOf(drawn)).toContain('✗')

  await clock.advance(10_000)
  await clock.settle()
  expect(reads(ran, listArgv())).toBe(2)
  expect(await textOf(drawn)).toContain('bfakerun1')
})

test('once the pane is gone the tick reads no more', async ($, on) => {
  const { ran, clock, host } = arrange(on, SEVERAL)
  await open($, clock)
  expect(reads(ran, listArgv())).toBe(1)
  await clock.advance(10_000)
  await clock.settle()
  expect(reads(ran, listArgv())).toBe(2)

  host.panes = []
  await clock.advance(60_000)
  await clock.settle()
  expect(reads(ran, listArgv())).toBe(2)
})

for (const [name, openRow] of [
  ['q closes the pane from the list and reads no more', false],
  ['q closes the pane from a detail', true],
] as const) {
  test(name, async ($, on) => {
    const { ran, closed, clock } = arrange(on, {
      ...SEVERAL,
      [showArgv('bfakerun1', SESSION)]: ok(JSON.stringify(showOf('bfakerun1', 'running', ['start']))),
    })
    await open($, clock)
    const drawn = await pane($)
    if (openRow) {
      await drawn.press({ key: `tail:open:bfakerun1:${SESSION.slice(0, 8)}` })
      await clock.settle()
    }
    const close = await drawn.find({ key: 'tail:close' })
    expect(close?.props).toMatchObject({ hotkey: 'q' })

    await drawn.press({ key: 'tail:close' })
    await clock.settle()
    expect(closed).toEqual(['tail'])
    const before = ran.length
    await clock.advance(60_000)
    await clock.settle()
    expect(ran.length).toBe(before)
  })
}

test('r is the refresh hotkey in the list and in a detail', async ($, on) => {
  const { clock } = arrange(on, {
    ...SEVERAL,
    [showArgv('bfakerun1', SESSION)]: ok(JSON.stringify(showOf('bfakerun1', 'running', ['start']))),
  })
  await open($, clock)
  const drawn = await pane($)
  expect((await drawn.find({ key: 'tail:refresh' }))?.props).toMatchObject({ hotkey: 'r' })
  await drawn.press({ key: `tail:open:bfakerun1:${SESSION.slice(0, 8)}` })
  await clock.settle()
  expect((await drawn.find({ key: 'tail:refresh' }))?.props).toMatchObject({ hotkey: 'r' })
})

test('a row wider than the pane is cut with … instead of wrapping', async ($, on) => {
  const [first] = listOf(false)
  const label = `${'x'.repeat(100)}TAIL`
  const { clock } = arrange(on, { [listArgv()]: ok(JSON.stringify([{ ...first, label }])) })
  await open($, clock)
  const drawn = await pane($)
  const text = await textOf(drawn)
  expect(text).toContain('x…')
  expect(text).not.toContain('TAIL')
})

test('the list starts its focus on Running, lit or not', async ($, on) => {
  const { clock } = arrange(on, SEVERAL)
  await open($, clock)
  const drawn = await pane($)
  expect((await drawn.find({ key: 'tail:filter:running' }))?.props).toMatchObject({ autoFocus: true })
  await drawn.press({ key: 'tail:filter:all' })
  expect((await drawn.find({ key: 'tail:filter:running' }))?.props).toMatchObject({ autoFocus: true })
  expect((await drawn.find({ key: 'tail:filter:all' }))?.props).not.toMatchObject({ autoFocus: true })
})

test('a lit filter stays a button, so pressing it again keeps it lit', async ($, on) => {
  const { clock } = arrange(on, SEVERAL)
  await open($, clock)
  const drawn = await pane($)
  await drawn.press({ key: 'tail:filter:running' })
  const text = await textOf(drawn)
  expect(text).toContain('● Running')
  expect(text).toContain('○ All')
})

const MANY = Array.from({ length: 60 }, (_, at) => `row ${String(at).padStart(2, '0')}`)

for (const [name, scroll, first, last] of [
  ['without a scroll prop the detail shows twenty lines', null, 'row 40', 'row 39'],
  ['with a scroll prop the detail fits the rows', { offset: 0, bodyRows: 12 }, 'row 53', 'row 52'],
] as const) {
  test(name, async ($, on) => {
    const { clock } = arrange(on, {
      ...SEVERAL,
      [showArgv('bfakerun1', SESSION)]: ok(JSON.stringify(showOf('bfakerun1', 'done exit 0', MANY))),
    })
    await open($, clock)
    const drawn = await pane($, scroll === null ? null : { ...scroll })
    await drawn.press({ key: `tail:open:bfakerun1:${SESSION.slice(0, 8)}` })
    await clock.settle()
    const text = await textOf(drawn)
    expect(text).toContain('row 59')
    expect(text).toContain(first)
    expect(text).not.toContain(last)
  })
}

test('another session’s control characters and markup are drawn as plain text', async ($, on) => {
  const { clock } = arrange(on, {
    ...SEVERAL,
    [showArgv('bfakerun1', SESSION)]: ok(JSON.stringify(showOf('bfakerun1', 'done exit 0', ['**bold** [link](http://x.test) <b>']))),
  })
  await open($, clock)
  const drawn = await pane($)
  await drawn.press({ key: `tail:open:bfakerun1:${SESSION.slice(0, 8)}` })
  await clock.settle()
  expect(await textOf(drawn)).toContain('**bold** [link](http://x.test) <b>')
})
