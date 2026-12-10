import type { EngineInterface } from 'claude-code'

import type { Held } from '../types'

/** The desktop app's own MCP servers; absent in the terminal CLI, where every call fails and the mod does nothing. */
export const SIDEBAR = 'ccd_sidebar'
export const SESSIONS = 'ccd_session_mgmt'

/** Put in front of the title while the session waits for you. */
export const MARK = '🔴 '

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

export const marked = (title: string) => (title.startsWith(MARK) ? title : MARK + title)
export const unmarked = (title: string) => (title.startsWith(MARK) ? title.slice(MARK.length) : title)

async function heldOf($: EngineInterface): Promise<Held> {
  return (await $.state.get(HELD)).value ?? EMPTY
}

async function rowOf($: EngineInterface): Promise<Row | null> {
  return parseRow(mcpText(await $.mcp.call(SESSIONS, 'get_session', { session_id: 'self' })))
}

async function note($: EngineInterface, held: Held, last: string) {
  await $.state.set(HELD, { ...held, last: `${last} (${new Date(await $.clock.now()).toISOString()})` })
}

/** Pins the row (unless you already did) and puts the mark in front of its title. */
export async function mark($: EngineInterface): Promise<void> {
  const held = await heldOf($)
  try {
    const row = await rowOf($)
    if (row === null) return await note($, held, 'mark: get_session gave no row')
    let isPinnedByMe = held.isPinnedByMe
    if (!row.isPinned) {
      await $.mcp.call(SIDEBAR, 'set_pinned', { session_id: 'self', pinned: true })
      isPinnedByMe = true
    }
    if (!row.title.startsWith(MARK)) await $.mcp.call(SESSIONS, 'set_session_title', { session_id: 'self', title: marked(row.title) })
    await note($, { ...held, isPinnedByMe }, 'marked')
  } catch (error) {
    await note($, held, `mark failed: ${String(error)}`)
  }
}

/** Takes the mark off the title and unpins the row only when the mod pinned it. */
export async function unmark($: EngineInterface): Promise<void> {
  const held = await heldOf($)
  try {
    const row = await rowOf($)
    if (row === null) return await note($, held, 'unmark: get_session gave no row')
    if (held.isPinnedByMe && row.isPinned) await $.mcp.call(SIDEBAR, 'set_pinned', { session_id: 'self', pinned: false })
    if (row.title.startsWith(MARK)) await $.mcp.call(SESSIONS, 'set_session_title', { session_id: 'self', title: unmarked(row.title) })
    await note($, { ...held, isPinnedByMe: false }, 'unmarked')
  } catch (error) {
    await note($, held, `unmark failed: ${String(error)}`)
  }
}

/** The `/needs-me` answer: what the mod holds and its last outcome. */
export async function status($: EngineInterface): Promise<string> {
  const held = await heldOf($)

  return `needs-me: ${held.isPinnedByMe ? 'pinned by the mod' : 'not pinned by the mod'}; last: ${held.last}`
}
