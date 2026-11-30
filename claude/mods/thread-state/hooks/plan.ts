import type { Plan, PlanSource, Task, TaskStatus } from '../types'

/**
 * The session's task list, rebuilt from the tool calls that write it. Pure:
 * register.ts hands each call's input here and stores what comes back.
 */

export const TOOLS = {
  appPlan: 'mcp__ccd_turn__update_plan',
  workState: 'mcp__plugin_claude-mem_mcp-search__work_state_write',
} as const

/** claude-mem's MCP server and its read tool, for a list's items from earlier sessions. */
export const CLAUDE_MEM = { server: 'plugin_claude-mem_mcp-search', read: 'work_state_read' } as const

/** Every tool whose calls write a task list. */
export const TRACKED: ReadonlySet<string> = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', TOOLS.appPlan, TOOLS.workState])

const STATUS: Record<string, TaskStatus> = {
  pending: 'todo',
  todo: 'todo',
  in_progress: 'doing',
  doing: 'doing',
  completed: 'done',
  done: 'done',
  deleted: 'dropped',
  dropped: 'dropped',
}

export const statusOf = (raw: unknown): TaskStatus | null => (typeof raw === 'string' ? (STATUS[raw] ?? null) : null)

export const keyOf = (source: PlanSource, name = '') => `${source}:${name}`

const empty = (source: PlanSource, name: string, nowMs: number): Plan => ({ source, name, tasks: [], isClosed: false, updatedAt: nowMs })

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const asText = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

/** TodoWrite sends the whole list every time. */
export function fromTodos(input: unknown, nowMs: number): Plan {
  const todos = asRecord(input).todos

  return {
    ...empty('todos', '', nowMs),
    tasks: (Array.isArray(todos) ? todos : []).map((raw, index) => {
      const one = asRecord(raw)

      return { id: String(index + 1), title: asText(one.content) || `Step ${index + 1}`, status: statusOf(one.status) ?? 'todo' }
    }),
  }
}

/** TaskCreate: the id comes from the result (`Task #3 created`) or, failing that, the next number. */
export function taskCreated(held: Plan | undefined, input: unknown, result: unknown, nowMs: number): Plan {
  const plan = held ?? empty('tasks', '', nowMs)
  const subject = asText(asRecord(input).subject) || 'Task'
  const found = /#(\d+)/.exec(JSON.stringify(result ?? ''))
  const id = found?.[1] ?? String(plan.tasks.reduce((max, one) => Math.max(max, Number(one.id) || 0), 0) + 1)
  const tasks = plan.tasks.filter(one => one.id !== id)

  return { ...plan, tasks: [...tasks, { id, title: subject, status: 'todo' }], updatedAt: nowMs }
}

/** TaskUpdate: status and subject of one task; an id it never saw created is added. */
export function taskUpdated(held: Plan | undefined, input: unknown, nowMs: number): Plan {
  const plan = held ?? empty('tasks', '', nowMs)
  const update = asRecord(input)
  const id = asText(update.taskId)
  const subject = asText(update.subject)
  const status = statusOf(update.status)
  if (id === '') return plan
  const known = plan.tasks.some(one => one.id === id)
  const tasks = known
    ? plan.tasks.map(one => (one.id === id ? { ...one, status: status ?? one.status, title: subject || one.title } : one))
    : [...plan.tasks, { id, title: subject || `Task ${id}`, status: status ?? 'todo' }]

  return { ...plan, tasks, updatedAt: nowMs }
}

/**
 * The desktop app's update_plan: `items` replaces the list; `advance` completes
 * the step in progress and starts the next pending one; `done` / `start` are 1-based.
 */
export function appPlanned(held: Plan | undefined, input: unknown, nowMs: number): Plan | undefined {
  const call = asRecord(input)
  if (Array.isArray(call.items)) {
    const tasks: Task[] = call.items.map((raw, index) => {
      const item = asRecord(raw)

      return { id: String(index + 1), title: asText(item.content) || `Step ${index + 1}`, status: statusOf(item.status) ?? 'todo' }
    })

    return { ...empty('app', '', nowMs), tasks }
  }
  if (held === undefined) return undefined
  let tasks = held.tasks.map(one => ({ ...one }))
  if (call.advance === true) {
    const at = tasks.findIndex(one => one.status === 'doing')
    const next = tasks.findIndex((one, index) => index > at && one.status === 'todo')
    tasks = tasks.map((one, index) => (index === at ? { ...one, status: 'done' } : index === next ? { ...one, status: 'doing' } : one))
  }
  if (Array.isArray(call.done)) {
    const done = new Set(call.done.filter((n): n is number => typeof n === 'number'))
    tasks = tasks.map((one, index) => (done.has(index + 1) ? { ...one, status: 'done' } : one))
  }
  if (typeof call.start === 'number') {
    const start = call.start
    tasks = tasks.map((one, index) => (index + 1 === start ? { ...one, status: 'doing' } : one))
  }

  return { ...held, tasks, updatedAt: nowMs }
}

/** claude-mem work_state_write: one item per `fields.task`, keyed by its name; `status: done` without a task closes the list. */
export function workStateWritten(plans: Record<string, Plan>, input: unknown, nowMs: number): { key: string; plan: Plan } | null {
  const call = asRecord(input)
  const name = asText(call.list)
  if (name === '') return null
  const key = keyOf('work-state', name)
  const plan = plans[key] ?? empty('work-state', name, nowMs)
  const fields = asRecord(typeof call.fields === 'string' ? safeJson(call.fields) : call.fields)
  const title = asText(fields.task)
  const status = statusOf(fields.status)
  if (title === '') {
    return { key, plan: { ...plan, isClosed: status === 'done' ? true : plan.isClosed, updatedAt: nowMs } }
  }
  const known = plan.tasks.some(one => one.title === title)
  const tasks = known
    ? plan.tasks.map(one => (one.title === title ? { ...one, status: status ?? one.status } : one))
    : [...plan.tasks, { id: title, title, status: status ?? 'todo' }]

  return { key, plan: { ...plan, tasks, isClosed: false, updatedAt: nowMs } }
}

/**
 * work_state_read's text, one block per list:
 *   - <list>
 *     - [doing] <task> (note=…, work_product=…), updated 2 days ago
 * A task's own parentheses stay: the fields start at the first ` (<key>=`.
 */
export function parseWorkState(text: string): Record<string, Task[]> {
  const lists: Record<string, Task[]> = {}
  let tasks: Task[] | null = null
  for (const line of text.split('\n')) {
    const item = /^\s+- \[(\w+)\] (.+?)(?: \([\w-]+=.*)?(?:, updated .*)?$/.exec(line)
    if (item && tasks !== null) {
      const title = item[2]?.trim() ?? ''
      if (title !== '') tasks.push({ id: title, title, status: statusOf(item[1]) ?? 'todo' })
      continue
    }
    const header = /^- (.+?)\s*$/.exec(line)
    if (header?.[1]) {
      tasks = []
      lists[header[1].replace(/\s+[([][^)\]]*[)\]]$/, '')] = tasks
    }
  }

  return lists
}

/** A list as claude-mem holds it (items from earlier sessions too), with this session's writes on top. */
export function withSeed(plan: Plan, seed: readonly Task[]): Plan {
  const own = new Map(plan.tasks.map(one => [one.title, one]))
  const tasks = seed.map(one => ({ ...one, status: own.get(one.title)?.status ?? one.status }))
  const known = new Set(seed.map(one => one.title))

  return { ...plan, tasks: [...tasks, ...plan.tasks.filter(one => !known.has(one.title))] }
}

/** The text of an MCP tool result: its text blocks, or a bare string. */
export function mcpText(result: unknown): string {
  const content = asRecord(result).content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''

  return content
    .map(block => asRecord(block).text)
    .filter((text): text is string => typeof text === 'string')
    .join('\n')
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return {}
  }
}

/** The newest open plan with at least one task. */
export function currentPlan(plans: Record<string, Plan>): Plan | null {
  return (
    Object.values(plans)
      .filter(one => !one.isClosed && one.tasks.length > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null
  )
}

export type Progress = {
  /** 1-based position of the step in progress (or the next one to start); `total` when all are done. */
  index: number
  total: number
  done: number
  percent: number
  current: string | null
  last: string
}

export function progressOf(plan: Plan): Progress | null {
  const tasks = plan.tasks.filter(one => one.status !== 'dropped')
  if (tasks.length === 0) return null
  const done = tasks.filter(one => one.status === 'done').length
  let at = tasks.findIndex(one => one.status === 'doing')
  if (at < 0) at = tasks.findIndex(one => one.status === 'todo')

  return {
    index: at < 0 ? tasks.length : at + 1,
    total: tasks.length,
    done,
    percent: Math.round((done / tasks.length) * 100),
    current: tasks[at]?.title ?? null,
    last: tasks.at(-1)?.title ?? '',
  }
}

/** What a recap was written against: titles and statuses, not times. */
export const signatureOf = (plan: Plan | null) =>
  plan === null ? '' : `${keyOf(plan.source, plan.name)}|${plan.tasks.map(one => `${one.status}:${one.title}`).join('|')}`
