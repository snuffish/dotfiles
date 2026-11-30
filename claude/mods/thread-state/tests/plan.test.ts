import { expect, test } from 'claude-code/testing'

import {
  appPlanned,
  currentPlan,
  fromTodos,
  mcpText,
  parseWorkState,
  progressOf,
  signatureOf,
  taskCreated,
  taskUpdated,
  withSeed,
  workStateWritten,
} from '../hooks/plan'
import { parseRecap } from '../hooks/recap'

test('TodoWrite gives step, percent, current and last', () => {
  const plan = fromTodos(
    {
      todos: [
        { content: 'Read the code', status: 'completed', activeForm: '' },
        { content: 'Write the band', status: 'in_progress', activeForm: '' },
        { content: 'Write tests', status: 'pending', activeForm: '' },
      ],
    },
    1,
  )
  expect(progressOf(plan)).toEqual({ index: 2, total: 3, done: 1, percent: 33, current: 'Write the band', last: 'Write tests' })
})

test('Task tools: ids from the result, else the next number; deleted tasks drop out of the count', () => {
  let plan = taskCreated(undefined, { subject: 'A' }, 'Task #7 created successfully: A', 1)
  plan = taskCreated(plan, { subject: 'B' }, {}, 2)
  expect(plan.tasks.map(one => one.id)).toEqual(['7', '8'])
  plan = taskUpdated(plan, { taskId: '7', status: 'completed' }, 3)
  plan = taskUpdated(plan, { taskId: '8', status: 'in_progress', subject: 'B2' }, 4)
  plan = taskCreated(plan, { subject: 'C' }, {}, 5)
  plan = taskUpdated(plan, { taskId: '9', status: 'deleted' }, 6)
  expect(progressOf(plan)).toMatchObject({ index: 2, total: 2, done: 1, percent: 50, current: 'B2', last: 'B2' })
})

test('the app plan: items, advance, done and start', () => {
  let plan = appPlanned(
    undefined,
    {
      items: [
        { content: 'One', status: 'in_progress' },
        { content: 'Two', status: 'pending' },
        { content: 'Three', status: 'pending' },
      ],
    },
    1,
  )
  expect(appPlanned(undefined, { advance: true }, 1)).toBe(undefined)
  plan = appPlanned(plan, { advance: true }, 2)
  expect(progressOf(plan!)).toMatchObject({ index: 2, done: 1, current: 'Two' })
  plan = appPlanned(plan, { done: [2], start: 3 }, 3)
  expect(progressOf(plan!)).toMatchObject({ index: 3, done: 2, percent: 67, current: 'Three' })
  plan = appPlanned(plan, { advance: true }, 4)
  expect(progressOf(plan!)).toMatchObject({ index: 3, total: 3, done: 3, percent: 100, current: null })
})

test('work state: items by task name, a closed list is not current, the newest open list wins', () => {
  let plans = {}
  const write = (input: unknown, now: number) => {
    const written = workStateWritten(plans, input, now)
    if (written) plans = { ...plans, [written.key]: written.plan }
  }
  write({ list: 'old', fields: { task: 'x', status: 'doing' } }, 1)
  write({ list: 'new', fields: '{"task": "a", "status": "done"}' }, 2)
  write({ list: 'new', fields: { task: 'b', status: 'todo' } }, 3)
  expect(currentPlan(plans)?.name).toBe('new')
  expect(progressOf(currentPlan(plans)!)).toMatchObject({ index: 2, total: 2, percent: 50, current: 'b' })
  write({ list: 'new', fields: { status: 'done' } }, 4)
  expect(currentPlan(plans)?.name).toBe('old')
  write({ fields: { task: 'no list' } }, 5)
  expect(Object.keys(plans).length).toBe(2)
})

/** work_state_read's text as claude-mem prints it (2026-11-30), names made up. */
const READ = [
  '- overlay',
  '  - [done] Build the overlay (P1–P6) (note=P1–P6 done (pushed), work_product=[{"title": "Plan", "url": "/x.md"}]), updated about 18 days ago',
  '  - [doing] Live check on the Mac (note=left for user), updated 2 days ago',
  '  - [todo] Remove the old timer, updated 2 days ago',
  '  - [dropped] Port to Windows, updated 3 days ago',
  '- other',
  '  - [todo] Something else, updated today',
].join('\n')

test('work_state_read text parses per list, keeping a title\'s own parentheses', () => {
  const lists = parseWorkState(READ)
  expect(Object.keys(lists)).toEqual(['overlay', 'other'])
  expect(lists.overlay?.map(one => `${one.status} ${one.title}`)).toEqual([
    'done Build the overlay (P1–P6)',
    'doing Live check on the Mac',
    'todo Remove the old timer',
    'dropped Port to Windows',
  ])
  expect(parseWorkState('Nothing recorded in "x" for .terminal.')).toEqual({})
  expect(mcpText({ content: [{ type: 'text', text: READ }] })).toBe(READ)
  expect(mcpText({ content: 'plain' })).toBe('plain')
  expect(mcpText(null)).toBe('')
})

test('a list carried over from earlier sessions counts its earlier items; this session\'s writes win', () => {
  let plans = {}
  const written = workStateWritten(plans, { list: 'overlay', fields: { task: 'Live check on the Mac', status: 'done' } }, 5)!
  plans = { [written.key]: written.plan }
  expect(progressOf(written.plan)).toMatchObject({ index: 1, total: 1, percent: 100 })

  const seeded = withSeed(written.plan, parseWorkState(READ).overlay!)
  expect(progressOf(seeded)).toEqual({ index: 3, total: 3, done: 2, percent: 67, current: 'Remove the old timer', last: 'Remove the old timer' })
  expect(seeded.updatedAt).toBe(5)

  const extra = workStateWritten({ [written.key]: seeded }, { list: 'overlay', fields: { task: 'New item', status: 'todo' } }, 6)!
  expect(withSeed(extra.plan, parseWorkState(READ).overlay!).tasks.at(-1)?.title).toBe('New item')
})

test('the signature follows titles and statuses, not times', () => {
  const a = fromTodos({ todos: [{ content: 'A', status: 'pending' }] }, 1)
  const b = fromTodos({ todos: [{ content: 'A', status: 'pending' }] }, 99)
  const c = fromTodos({ todos: [{ content: 'A', status: 'in_progress' }] }, 1)
  expect(signatureOf(a)).toBe(signatureOf(b))
  expect(signatureOf(a)).not.toBe(signatureOf(c))
  expect(signatureOf(null)).toBe('')
})

test('a /state answer parses in a code fence or in bold labels; other answers do not', () => {
  const fenced = '```\nDoing: Build the mod\nStep: 3 of 5, band → last: tests\nDone: ~60%\nStatus: on track\nETA: 2 steps left\nNext: write tests\n```'
  expect(parseRecap(fenced)).toEqual({
    doing: 'Build the mod',
    step: '3 of 5, band → last: tests',
    done: '~60%',
    status: 'on track',
    eta: '2 steps left',
    next: 'write tests',
  })
  expect(parseRecap('**Doing:** a thing\n**Next:** the next thing')).toMatchObject({ doing: 'a thing', next: 'the next thing', eta: 'unknown' })
  expect(parseRecap('Done. The tests pass and the next step is yours.')).toBe(null)
})
