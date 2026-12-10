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

/** `state` is the app's own mark for the row (`needs_input`, `working`, `unread`, `idle`, `failed`), when it knows one. */
export type Row = { title: string; isPinned: boolean; state?: string }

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

/** `get_session` answers with JSON holding `title`, `pinned` and maybe `state`; anything else is no row. */
export function parseRow(text: string): Row | null {
  try {
    const got = asRecord(JSON.parse(text))
    if (typeof got.title !== 'string') return null

    return { title: got.title, isPinned: got.pinned === true, ...(typeof got.state === 'string' ? { state: got.state } : {}) }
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
 * How the desktop app opens a turn it starts itself: another session's message, a note on the sessions this one
 * started, a sub-agent's report, a background task's notice, a CI event (seen in transcripts on 2.1.341).
 */
const APP_TURN =
  /^(?:Another Claude session sent a message:|\[SYSTEM NOTIFICATION - NOT USER INPUT\]|<(?:cross-session-message|side-sessions-event|agent-message|task-notification|ci-monitor-event)[\s>])/

/** A turn the app started rather than you: its text, after any leading `<system-reminder>` blocks, opens like one. */
export function isAppTurn(text: string): boolean {
  return APP_TURN.test(text.replace(/^(?:\s*<system-reminder>[\s\S]*?<\/system-reminder>)*\s*/, ''))
}

/** Why the status changed, beyond the status itself. */
export type Cause = { isAppTurn?: boolean; isPermission?: boolean }

/** A permission prompt turned the row 🔴, and its decision has not come back yet. */
export async function isAskingPermission($: EngineInterface): Promise<boolean> {
  return (await heldOf($)).isAskingPermission === true
}

/** Tool calls whose permission check answered `ask`, by `tool_use_id`, until the call ends. */
const ASKED = new Set<string>()

/** Remembers a check that answered `ask`: the app may now prompt you, or auto mode may decide on its own. */
export function noteAsk(toolUseId: string | undefined, decision: unknown): void {
  if (toolUseId !== undefined && decision === 'ask') ASKED.add(toolUseId)
}

/** How long a call whose check answered `ask` may run before the mod asks the app whether it waits on you. */
export const PERMISSION_CHECK_MS = 1500

/**
 * Runs a tool call. Its permission check, and any prompt, run inside the call (`tool.call` wraps `tool.check`, seen
 * live on 2.1.341), and no event fires when the desktop app shows a prompt. So a call whose check answered `ask` and is
 * still running after `PERMISSION_CHECK_MS` reads the row: when the app says it `needs_input`, the row turns 🔴 and is
 * pinned until the call ends, then turns 🟡 and is unpinned. Auto mode answers its own `ask`s without that state.
 */
export async function watched<T>($: EngineInterface, toolUseId: string | undefined, run: Promise<T>): Promise<T> {
  const isSlow = await Promise.race([
    run.then(
      () => false,
      () => false,
    ),
    $.clock.sleep(PERMISSION_CHECK_MS).then(() => true),
  ])
  if (isSlow && toolUseId !== undefined && ASKED.has(toolUseId)) {
    try {
      if ((await rowOf($))?.state === 'needs_input') await show($, 'waiting', { isPermission: true })
    } catch {
      // No app to ask (the terminal CLI): the row has no mark to change.
    }
  }
  try {
    return await run
  } finally {
    if (toolUseId !== undefined) ASKED.delete(toolUseId)
    if (await isAskingPermission($)) await show($, 'working')
  }
}

/**
 * Puts the status's mark in front of the title. A status that needs you also pins the row (unless you already did);
 * working unpins it, but only when the mod pinned it and you started the turn, so it goes back to its group. A turn
 * the app started keeps the pin: you have not acted yet.
 */
export async function show($: EngineInterface, status: Status, cause: Cause = {}): Promise<void> {
  const held = await heldOf($)
  const label = `${status}${cause.isAppTurn ? ' (app turn, pin kept)' : ''}${cause.isPermission ? ' (permission prompt)' : ''}`
  const isAsking = status === 'waiting' && cause.isPermission === true
  try {
    const row = await rowOf($)
    if (row === null) return await note($, { ...held, isAskingPermission: isAsking }, `${label}: get_session gave no row`)
    let isPinnedByMe = held.isPinnedByMe
    if (needsYou(status) && !row.isPinned) {
      await $.mcp.call(SIDEBAR, 'set_pinned', { session_id: 'self', pinned: true })
      isPinnedByMe = true
    } else if (!needsYou(status) && !cause.isAppTurn && isPinnedByMe) {
      if (row.isPinned) await $.mcp.call(SIDEBAR, 'set_pinned', { session_id: 'self', pinned: false })
      isPinnedByMe = false
    }
    const title = titled(row.title, status)
    if (title !== row.title) await $.mcp.call(SESSIONS, 'set_session_title', { session_id: 'self', title })
    await note($, { ...held, isPinnedByMe, isAskingPermission: isAsking }, label)
  } catch (error) {
    await note($, { ...held, isAskingPermission: isAsking }, `${label} failed: ${String(error)}`)
  }
}

/** The `/needs-me` answer: what the mod holds and its last outcome. */
export async function status($: EngineInterface): Promise<string> {
  const held = await heldOf($)

  return `needs-me: ${held.isPinnedByMe ? 'pinned by the mod' : 'not pinned by the mod'}; last: ${held.last}`
}
