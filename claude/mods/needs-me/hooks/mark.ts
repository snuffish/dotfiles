import type { EngineInterface } from 'claude-code'

import type { Held, Status } from '../types'

/** The desktop app's own MCP servers; absent in the terminal CLI, where every call fails and the mod does nothing. */
export const SIDEBAR = 'ccd_sidebar'
export const SESSIONS = 'ccd_session_mgmt'

/** Put in front of the title for each status. */
export const MARKS: Record<Status, string> = { waiting: '🔴 ', working: '🟡 ', done: '🟢 ' }

/** Tools that stop a turn until you answer. */
export const WAITING_TOOLS = ['AskUserQuestion', 'ExitPlanMode']

const HELD = { plugin: 'needs-me', key: 'held' } as const
const EMPTY: Held = { isPinnedByMe: false, last: 'nothing yet' }

export type Row = { title: string; isPinned: boolean }

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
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

/** `get_session` answers with JSON holding `title` and `pinned`; anything else is no row. */
export function parseRow(text: string): Row | null {
  try {
    const got = asRecord(JSON.parse(text))
    if (typeof got.title !== 'string') return null

    return { title: got.title, isPinned: got.pinned === true }
  } catch {
    return null
  }
}

/** The title without any status mark in front. */
export function bare(title: string): string {
  const mark = Object.values(MARKS).find(one => title.startsWith(one))

  return mark === undefined ? title : title.slice(mark.length)
}

export const titled = (title: string, status: Status) => MARKS[status] + bare(title)

/** A reply ends on a question when its last non-empty line, trailing markdown emphasis aside, ends with `?`. */
export function endsOnQuestion(answer: string): boolean {
  const last = answer
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0)
    .at(-1)

  return last !== undefined && last.replace(/[*_`\s]+$/, '').endsWith('?')
}

async function heldOf($: EngineInterface): Promise<Held> {
  return (await $.state.get(HELD)).value ?? EMPTY
}

async function rowOf($: EngineInterface): Promise<Row | null> {
  return parseRow(mcpText(await $.mcp.call(SESSIONS, 'get_session', { session_id: 'self' })))
}

async function note($: EngineInterface, held: Held, last: string) {
  await $.state.set(HELD, { ...held, last: `${last} (${new Date(await $.clock.now()).toISOString()})` })
}

/** 🔴 and 🟢 wait for you to act (answer, or read the result and reply); 🟡 means you acted, or the app did. */
export const needsYou = (status: Status) => status !== 'working'

/**
 * Puts the status's mark in front of the title. A status that needs you also pins the row (unless you already did);
 * working unpins it, but only when the mod pinned it, so it goes back to its group.
 */
export async function show($: EngineInterface, status: Status): Promise<void> {
  const held = await heldOf($)
  try {
    const row = await rowOf($)
    if (row === null) return await note($, held, `${status}: get_session gave no row`)
    let isPinnedByMe = held.isPinnedByMe
    if (needsYou(status) && !row.isPinned) {
      await $.mcp.call(SIDEBAR, 'set_pinned', { session_id: 'self', pinned: true })
      isPinnedByMe = true
    } else if (!needsYou(status) && isPinnedByMe) {
      if (row.isPinned) await $.mcp.call(SIDEBAR, 'set_pinned', { session_id: 'self', pinned: false })
      isPinnedByMe = false
    }
    const title = titled(row.title, status)
    if (title !== row.title) await $.mcp.call(SESSIONS, 'set_session_title', { session_id: 'self', title })
    await note($, { ...held, isPinnedByMe }, status)
  } catch (error) {
    await note($, held, `${status} failed: ${String(error)}`)
  }
}

/** The `/needs-me` answer: what the mod holds and its last outcome. */
export async function status($: EngineInterface): Promise<string> {
  const held = await heldOf($)

  return `needs-me: ${held.isPinnedByMe ? 'pinned by the mod' : 'not pinned by the mod'}; last: ${held.last}`
}
