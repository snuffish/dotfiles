import type { EngineInterface } from 'claude-code'

/** The desktop app's own MCP servers; absent in the terminal CLI, where the first call fails. */
export const SESSIONS = 'ccd_session_mgmt'
export const SIDEBAR = 'ccd_sidebar'

/** `delete_session` takes at most this many ids per call; the app shows one approval card per call. */
export const DELETE_BATCH = 25
/** Rows `list_sessions` returns; its default is 20. */
const LIST_LIMIT = 1000
const PS_MS = 5_000
/** Titles listed per refusal note before "and N more". */
const SHOWN = 5
const TITLE_CHARS = 50
/** The app's `state` for a row that still needs the session: a turn, background work, or a question for you. */
const BUSY_STATES = ['working', 'needs_input']
/** The app runs each desktop session as `claude … --input-format stream-json`; a reused pid will not match. */
const SESSION_ARGV = 'stream-json'

export const USAGE = 'usage: /wipe-sessions [ram | archive | delete | all] (bare: show what each would do, change nothing)'

export type Session = {
  id: string
  title: string
  isArchived: boolean
  isRunning: boolean
  /** The app holds a Claude Code process for it (`pid`). */
  isLive: boolean
  pid?: number
  state?: string
  isPinned: boolean
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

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

/** `list_sessions` answers with a JSON array of rows; a row without `sessionId` is dropped. */
export function parseSessions(text: string): Session[] {
  let rows: unknown
  try {
    rows = JSON.parse(text)
  } catch {
    throw new Error(`list_sessions answered something other than JSON: ${text.slice(0, 120)}`)
  }
  if (!Array.isArray(rows)) throw new Error('list_sessions answered something other than a list')

  return rows.flatMap(raw => {
    const row = asRecord(raw)
    if (typeof row.sessionId !== 'string') return []

    return [
      {
        id: row.sessionId,
        title: typeof row.title === 'string' ? row.title : row.sessionId,
        isArchived: row.isArchived === true,
        isRunning: row.isRunning === true,
        isLive: row.live === true,
        ...(typeof row.pid === 'number' ? { pid: row.pid } : {}),
        ...(typeof row.state === 'string' ? { state: row.state } : {}),
        isPinned: row.pinned === true,
      },
    ]
  })
}

/** Still in use: mid-turn, background work, or waiting on you. Never touched. */
export const isBusy = (s: Session) => s.isRunning || (s.state !== undefined && BUSY_STATES.includes(s.state))

const isFreeable = (s: Session) => !s.isArchived && s.isLive && s.pid !== undefined && !isBusy(s)
const isArchivable = (s: Session) => !s.isArchived && !isBusy(s)

function short(title: string): string {
  return title.length > TITLE_CHARS ? `${title.slice(0, TITLE_CHARS - 1)}…` : title
}

/** `n thing` / `n things`. */
function count(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? '' : 's'}`
}

function listed(notes: string[]): string {
  const more = notes.length > SHOWN ? `\n  … and ${notes.length - SHOWN} more` : ''

  return notes
    .slice(0, SHOWN)
    .map(note => `\n  ${note}`)
    .join('') + more
}

/** The first line of a tool's answer, for a refusal note. */
function firstLine(text: string): string {
  return text.split('\n').find(line => line.trim() !== '')?.trim() ?? ''
}

async function call($: EngineInterface, server: string, tool: string, args: Record<string, unknown>): Promise<string> {
  return mcpText(await $.mcp.call(server, tool, args))
}

/** Every session but this one; `list_sessions` leaves this session out itself. */
async function sessions($: EngineInterface, isArchivedIncluded: boolean): Promise<Session[]> {
  return parseSessions(await call($, SESSIONS, 'list_sessions', { limit: LIST_LIMIT, include_archived: isArchivedIncluded }))
}

/** Kills the process of every idle session (SIGTERM is ignored; its MCP children exit with it). The rows stay and resume on open. */
async function freeRam($: EngineInterface): Promise<string> {
  const targets = (await sessions($, false)).filter(isFreeable)
  if (targets.length === 0) return 'RAM: no idle session holds a process'
  let freed = 0
  const notes: string[] = []
  for (const s of targets) {
    try {
      const ps = await $.process.run(['ps', '-o', 'args=', '-p', String(s.pid)], { timeoutMs: PS_MS })
      if (ps.exitCode !== 0 || !ps.stdout.includes(SESSION_ARGV)) {
        notes.push(`${short(s.title)}: pid ${s.pid} is not a session process now`)
        continue
      }
      const kill = await $.process.run(['kill', '-KILL', String(s.pid)], { timeoutMs: PS_MS })
      if (kill.exitCode === 0) freed++
      else notes.push(`${short(s.title)}: kill ${s.pid} failed: ${firstLine(`${kill.stderr ?? ''}`) || `exit ${kill.exitCode}`}`)
    } catch (error) {
      notes.push(`${short(s.title)}: ${messageOf(error)}`)
    }
  }

  return `RAM: stopped ${count(freed, 'idle session process')}${notes.length > 0 ? `, ${notes.length} left:${listed(notes)}` : ''}`
}

/** Archives every idle session, unpinning it first; a session the app refuses gets its pin back. */
async function archiveIdle($: EngineInterface): Promise<string> {
  const all = await sessions($, false)
  const targets = all.filter(isArchivable)
  const busy = all.length - targets.length
  const skipped = busy > 0 ? ` (${count(busy, 'busy session')} left alone)` : ''
  if (targets.length === 0) return `Archive: nothing idle to archive${skipped}`
  const answers = new Map<string, string>()
  for (const s of targets) {
    try {
      if (s.isPinned) await call($, SIDEBAR, 'set_pinned', { session_id: s.id, pinned: false })
      answers.set(s.id, await call($, SESSIONS, 'archive_session', { session_id: s.id, reason: '/wipe-sessions archive' }))
    } catch (error) {
      answers.set(s.id, messageOf(error))
    }
  }
  const after = new Map((await sessions($, true)).map(s => [s.id, s]))
  const refused = targets.filter(s => after.get(s.id)?.isArchived !== true)
  for (const s of refused.filter(one => one.isPinned)) {
    try {
      await call($, SIDEBAR, 'set_pinned', { session_id: s.id, pinned: true })
    } catch {
      // Best effort: the refusal note below already names the session.
    }
  }
  const archived = targets.length - refused.length
  const notes = refused.map(s => `${short(s.title)}: ${firstLine(answers.get(s.id) ?? '') || 'still listed'}`)

  return `Archive: archived ${count(archived, 'session')}${skipped}${refused.length > 0 ? `, ${refused.length} refused:${listed(notes)}` : ''}`
}

/**
 * Deletes archived sessions, in batches of 25; the app asks you to approve each batch on one card. `only` limits it to
 * those ids, so `all` never deletes what it archived in the same run.
 */
async function deleteArchived($: EngineInterface, only?: Set<string>): Promise<string> {
  const targets = (await sessions($, true)).filter(s => s.isArchived && (only === undefined || only.has(s.id)))
  if (targets.length === 0) return only === undefined ? 'Delete: no archived sessions' : 'Delete: no sessions were archived before this run'
  const answers: string[] = []
  for (let at = 0; at < targets.length; at += DELETE_BATCH) {
    const batch = targets.slice(at, at + DELETE_BATCH)
    try {
      answers.push(await call($, SESSIONS, 'delete_session', { session_ids: batch.map(s => s.id), reason: '/wipe-sessions delete' }))
    } catch (error) {
      answers.push(messageOf(error))
    }
  }
  const left = new Set((await sessions($, true)).map(s => s.id))
  const kept = targets.filter(s => left.has(s.id))
  const deleted = targets.length - kept.length
  const why = kept.length > 0 ? `, ${kept.length} kept:${listed(kept.map(s => short(s.title)))}\n  app said: ${answers.map(firstLine).filter(Boolean).join(' | ')}` : ''

  return `Delete: deleted ${count(deleted, 'archived session')}${why}`
}

/** What each step would touch; changes nothing. */
async function preview($: EngineInterface): Promise<string> {
  const all = await sessions($, true)
  const open = all.filter(s => !s.isArchived)
  const freeable = open.filter(isFreeable)
  const archivable = open.filter(isArchivable)
  const pinned = archivable.filter(s => s.isPinned).length
  const busy = open.length - archivable.length
  const archived = all.filter(s => s.isArchived).length

  return [
    'Nothing changed. Each step skips this session and any session that is working or waiting on you.',
    `  ram:     stop ${count(freeable.length, 'idle session process')}${freeable.length > 0 ? ` (pid ${freeable.map(s => s.pid).join(', ')})` : ''}; the rows stay and resume on open`,
    `  archive: archive ${count(archivable.length, 'idle session')}${pinned > 0 ? `, ${pinned} pinned (unpinned first)` : ''}${busy > 0 ? `; ${busy} busy left alone` : ''}; unarchive brings one back`,
    `  delete:  delete ${count(archived, 'archived session')} for good, after your approval on the app's card (one per ${DELETE_BATCH})`,
    `  all:     archive, then ram for any it refused, then delete the ${count(archived, 'session')} archived before the run (what it archives now stays recoverable)`,
  ].join('\n')
}

/** Runs `/wipe-sessions <args>` and says what it did. */
export async function wipe($: EngineInterface, args: string): Promise<string> {
  const step = args.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
  try {
    switch (step) {
      case '':
        return await preview($)
      case 'ram':
        return await freeRam($)
      case 'archive':
        return await archiveIdle($)
      case 'delete':
        return await deleteArchived($)
      case 'all': {
        const before = new Set((await sessions($, true)).filter(s => s.isArchived).map(s => s.id))
        const archived = await archiveIdle($)
        const freed = await freeRam($)
        const deleted = await deleteArchived($, before)

        return [archived, freed, deleted].join('\n')
      }
      default:
        return USAGE
    }
  } catch (error) {
    return `failed (only the desktop app's Code tab has its session tools): ${messageOf(error)}`
  }
}
