import type { EngineInterface, On, Timer } from 'claude-code'

import type { Plan, ThreadView } from '../types'
import { drawBand } from './band'
import {
  appPlanned,
  CLAUDE_MEM,
  currentPlan,
  fromTodos,
  keyOf,
  mcpText,
  parseWorkState,
  signatureOf,
  taskCreated,
  taskUpdated,
  TOOLS,
  TRACKED,
  withSeed,
  workStateWritten,
} from './plan'
import { keepStep, parseRecap, recapPrompt, SYSTEM, type Turn } from './recap'

const VIEW = { plugin: 'thread-state', key: 'view' } as const
const IS_EXPANDED = { plugin: 'thread-state', key: 'isExpanded' } as const

/** A task-list change waits this long for the next one before Haiku recaps it. */
const SETTLE_MS = 20_000
const RECAP_TIMEOUT_MS = 60_000
const RECAP_MAX_TOKENS = 400
/** Redraws the row's "2m" age while nothing else changes. */
const TICK_MS = 30_000

const EMPTY: ThreadView = { plans: {}, recap: null, isRecapping: false, error: null }

let pending: Timer | null = null
let tick: Timer | null = null
/** Work-state lists already read from claude-mem in this session. */
const seeded = new Set<string>()

async function viewOf($: EngineInterface): Promise<ThreadView> {
  return ((await $.state.get(VIEW)).value ?? EMPTY) as ThreadView
}

async function patch($: EngineInterface, change: (view: ThreadView) => Partial<ThreadView>) {
  const held = await viewOf($)
  await $.state.set(VIEW, { ...held, ...change(held) })
}

async function savePlan($: EngineInterface, key: string, plan: Plan | undefined) {
  if (plan === undefined) return
  await patch($, view => ({ plans: { ...view.plans, [key]: plan } }))
  scheduleRecap($, SETTLE_MS)
}

/** Whether the shown plan changed since the recap was written. */
async function isRecapDue($: EngineInterface): Promise<boolean> {
  const view = await viewOf($)
  const plan = currentPlan(view.plans)

  return plan !== null && signatureOf(plan) !== (view.recap?.planKey ?? null)
}

function scheduleRecap($: EngineInterface, delayMs: number, isForced = false) {
  pending?.cancel()
  pending = $.clock.after(delayMs, () => void recap($, isForced))
}

/** Asks Haiku for the six lines, from the transcript's tail and the task list. */
async function recap($: EngineInterface, isForced: boolean) {
  const held = await viewOf($)
  if (held.isRecapping) return
  if (!isForced && !(await isRecapDue($))) return
  const plan = currentPlan(held.plans)
  await patch($, () => ({ isRecapping: true }))
  try {
    const messages = await $.session.messages({})
    const turns: Turn[] = Array.isArray(messages)
      ? messages.map(one => ({ role: one.role, text: one.text ?? '', tools: one.toolUses?.length ?? 0 }))
      : []
    const answer = await $.model.complete({
      model: 'haiku',
      system: SYSTEM,
      prompt: recapPrompt(turns, plan, held.recap),
      maxTokens: RECAP_MAX_TOKENS,
      timeoutMs: RECAP_TIMEOUT_MS,
    })
    const parsed = answer.isAnswered ? parseRecap(answer.text) : null
    const fields = parsed === null ? null : keepStep(parsed, held.recap, plan)
    const at = await $.clock.now()
    await patch($, () =>
      fields === null
        ? { isRecapping: false, error: answer.isAnswered ? 'Haiku answered in another shape' : `Haiku: ${answer.reason ?? 'no answer'}` }
        : { isRecapping: false, error: null, recap: { ...fields, source: 'haiku' as const, at, planKey: signatureOf(plan) } },
    )
  } catch (error) {
    await patch($, () => ({ isRecapping: false, error: error instanceof Error ? error.message : String(error) }))
  }
}

/** Your own /state answer: the six lines from Claude's final text. */
async function captureAnswer($: EngineInterface, text: string) {
  const fields = parseRecap(text)
  if (fields === null) return false
  const at = await $.clock.now()
  await patch($, view => ({ recap: { ...fields, source: 'state' as const, at, planKey: signatureOf(currentPlan(view.plans)) }, error: null }))
  pending?.cancel()

  return true
}

async function toggleExpanded($: EngineInterface) {
  const held = await $.state.get(IS_EXPANDED)
  await $.state.set(IS_EXPANDED, !(held.value ?? false), { ifVersion: held.version })
}

/** Reads one tool call into the task list; subagents' own lists are not the thread's. */
async function track($: EngineInterface, tool: string, input: unknown, result: unknown) {
  if (!TRACKED.has(tool)) return
  const now = await $.clock.now()
  const view = await viewOf($)
  if (tool === 'TodoWrite') {
    await savePlan($, keyOf('todos'), fromTodos(input, now))
  } else if (tool === 'TaskCreate') {
    await savePlan($, keyOf('tasks'), taskCreated(view.plans[keyOf('tasks')], input, result, now))
  } else if (tool === 'TaskUpdate') {
    await savePlan($, keyOf('tasks'), taskUpdated(view.plans[keyOf('tasks')], input, now))
  } else if (tool === TOOLS.appPlan) {
    await savePlan($, keyOf('app'), appPlanned(view.plans[keyOf('app')], input, now))
  } else {
    const written = workStateWritten(view.plans, input, now)
    if (written === null) return
    await savePlan($, written.key, written.plan)
    const name = written.plan.name
    if (!seeded.has(name)) {
      seeded.add(name)
      // Off the tool call's path: the read is a second MCP round trip.
      $.clock.after(0, () => void seed($, name))
    }
  }
}

/**
 * A work-state list carries over between sessions, but this session saw only its own writes:
 * read the whole list once, closed items included, so Step and Done count the earlier items too.
 */
async function seed($: EngineInterface, name: string) {
  try {
    const read = await $.mcp.call(CLAUDE_MEM.server, CLAUDE_MEM.read, { list: name, includeClosed: true })
    const items = parseWorkState(mcpText(read))[name]
    if (items === undefined || items.length === 0) return
    const key = keyOf('work-state', name)
    await patch($, view => {
      const plan = view.plans[key]

      return plan === undefined ? {} : { plans: { ...view.plans, [key]: withSeed(plan, items) } }
    })
  } catch {
    // The row keeps what this session wrote.
  }
}

export function register(on: On) {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'thread-state',
      description: 'Open or close the /state block above the prompt; `refresh` asks Haiku for a new recap now',
      argumentHint: '[refresh]',
      immediate: true,
    })
    tick?.cancel()
    tick = $.clock.every(TICK_MS, () => void $.ui.invalidate('ui.render'))

    return next(e)
  })

  on('command.run', { command: 'thread-state' }, async ($, e) => {
    if (/^\s*refresh\b/.test(e.args)) scheduleRecap($, 0, true)
    else await toggleExpanded($)

    return {}
  })

  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId === undefined) {
      // Never let the row's bookkeeping fail a tool call.
      await track($, e.tool, e, 'result' in ran ? ran.result : ran.text).catch(() => undefined)
    }

    return ran
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined && !e.isAborted) {
      const isOwn = await captureAnswer($, e.answer).catch(() => false)
      if (!isOwn && (await isRecapDue($))) scheduleRecap($, 0)
    }

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    if (e.surface !== 'terminal' && e.surface !== 'desktop') return next(e)
    const view = await viewOf($)
    const isOpen = (await $.state.get(IS_EXPANDED)).value ?? false
    const { Box, Button, Text } = $.ui.resolve(e)

    return drawBand(
      { Box, Button, Text },
      view,
      { isOpen, surface: e.surface, maxRows: e.props.maxRows, nowMs: await $.clock.now() },
      { toggle: () => void toggleExpanded($), refresh: () => scheduleRecap($, 0, true) },
    )
  })
}
