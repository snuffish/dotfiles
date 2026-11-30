import type { EngineInterface } from 'claude-code'

import type { TaskKind, TaskRow, TaskShow } from '../types'

/**
 * The mod's only data source: `tail_task.py --json` of the tail-check skill
 * (its docstring is the contract). The skill folder owns that path, so it is
 * written once here, under the user's home.
 */
const SCRIPT = '.claude/skills/tail-check/scripts/tail_task.py'
/** The script gives up on a slow PC after 20 s; this one fails second, so its message wins. */
const TIMEOUT_MS = 25_000
const LIST_HOURS = '6'
const BASH_OR_AGENT_ID = /^[A-Za-z0-9]{6,32}$/
const PC_ID = /^\d{8}-\d{6}-[a-z0-9]{4}$/
const SESSION_ID = /^[0-9a-f-]{1,40}$/
const KINDS = ['bash', 'agent', 'pc']

export type Read<T> = { value: T; error: null } | { value: null; error: string }

/** A task id as the script prints them; anything else never reaches a process. */
export function isTaskId(id: string): boolean {
  return BASH_OR_AGENT_ID.test(id) || PC_ID.test(id)
}

const fail = <T>(error: string): Read<T> => ({ value: null, error })

/** Runs the script with these arguments and parses its one JSON document. */
async function runTail($: EngineInterface, args: string[]): Promise<Read<unknown>> {
  const home = await $.env.get('HOME')
  if (home === undefined || home === '') return fail('tail: cannot find the home folder')
  const run = await $.process.run(['python3', '-I', `${home}/${SCRIPT}`, ...args], { timeoutMs: TIMEOUT_MS })
  if (run.exitCode !== 0) {
    const said = (run.stderr ?? '').trim().split('\n')[0] ?? ''

    return fail(said === '' ? `tail: the script exited ${run.exitCode}` : said.replace(/^tail_task: /, ''))
  }
  try {
    return { value: JSON.parse(run.stdout), error: null }
  } catch {
    return fail('tail: the script did not print JSON')
  }
}

const isText = (one: unknown): one is string => typeof one === 'string'

function rowOf(one: unknown): TaskRow | null {
  if (typeof one !== 'object' || one === null) return null
  const row = one as Record<string, unknown>
  if (!isText(row.id) || !isText(row.kind) || !KINDS.includes(row.kind) || !isText(row.state)) return null

  return {
    id: row.id,
    kind: row.kind as TaskKind,
    state: row.state,
    age_s: typeof row.age_s === 'number' ? row.age_s : 0,
    project: isText(row.project) ? row.project : '',
    session: isText(row.session) ? row.session : '',
    label: isText(row.label) ? row.label : '',
  }
}

/** Newest first, as the script sorts them. */
export async function readList($: EngineInterface, hasPc: boolean): Promise<Read<TaskRow[]>> {
  const got = await runTail($, ['list', '--json', '--hours', LIST_HOURS, ...(hasPc ? ['--pc'] : [])])
  if (got.error !== null) return fail(got.error)
  if (!Array.isArray(got.value)) return fail('tail: the list was not an array')

  return { value: got.value.map(rowOf).filter((one): one is TaskRow => one !== null), error: null }
}

/** One task's last `lines` lines; the id goes after `--` as one argument. */
export async function readShow($: EngineInterface, id: string, session: string, lines: number): Promise<Read<TaskShow>> {
  if (!isTaskId(id)) return fail(`tail: ${id.slice(0, 40)} is not a task id`)
  if (session !== '' && !SESSION_ID.test(session)) return fail('tail: bad session id')
  const got = await runTail($, ['show', '--json', '-n', String(lines), ...(session === '' ? [] : ['--session', session]), '--', id])
  if (got.error !== null) return fail(got.error)
  const one = got.value as Record<string, unknown> | null
  if (typeof one !== 'object' || one === null || !isText(one.id) || !isText(one.state) || !Array.isArray(one.lines)) {
    return fail('tail: the task was not readable')
  }
  const kind = isText(one.kind) && KINDS.includes(one.kind) ? (one.kind as TaskKind) : 'bash'

  return {
    value: { id: one.id, kind, state: one.state, session: isText(one.session) ? one.session : '', lines: one.lines.filter(isText) },
    error: null,
  }
}
