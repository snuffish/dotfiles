import type { EngineInterface, On, Timer } from 'claude-code'

import type { Filter, TailView } from '../types'
import { drawPane, rowKeyOf } from './pane'
import { isTaskId, readList, readShow } from './read'

const PANE = 'tail'
const VIEW = { plugin: 'tail', key: 'view' } as const

/** One tick; each read is gated below by its own age. */
const TICK_MS = 2000
/** An open running task is re-read this often. */
const DETAIL_MS = 2000
/** The list re-parses session transcripts and, with the PC on, goes over ssh. */
const LIST_MS = 10_000
/** Lines read for the detail; the pane shows as many as fit. */
const DETAIL_LINES = 80

const EMPTY: TailView = {
  rows: null,
  error: null,
  filter: 'running',
  hasPc: false,
  selected: null,
  detail: null,
  detailError: null,
  listAt: 0,
  detailAt: 0,
}

let tick: Timer | null = null
let paneId = PANE
let isListReading = false
let isDetailReading = false

async function viewOf($: EngineInterface): Promise<TailView> {
  return ((await $.state.get(VIEW)).value ?? EMPTY) as TailView
}

/** Read, merge, write: every change to the pane's state goes through here. */
async function patch($: EngineInterface, change: (held: TailView) => Partial<TailView>) {
  const held = await viewOf($)
  await $.state.set(VIEW, { ...held, ...change(held) })
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Reads the list once at a time. A failure shows in the pane and the next tick reads again. */
async function refreshList($: EngineInterface) {
  if (isListReading) return
  isListReading = true
  try {
    const held = await viewOf($)
    const got = await readList($, held.hasPc)
    const now = await $.clock.now()
    await patch($, () => (got.error === null ? { rows: got.value, error: null, listAt: now } : { error: got.error, listAt: now }))
  } catch (error) {
    await patch($, () => ({ error: messageOf(error) })).catch(() => undefined)
  } finally {
    isListReading = false
  }
}

/** Reads the open task once at a time; a read for a task that is no longer open is dropped. */
async function refreshDetail($: EngineInterface) {
  if (isDetailReading) return
  isDetailReading = true
  try {
    const held = await viewOf($)
    if (held.selected === null) return
    const wanted = held.selected
    const got = await readShow($, wanted.id, wanted.session, DETAIL_LINES)
    const now = await $.clock.now()
    await patch($, held =>
      held.selected?.id !== wanted.id
        ? {}
        : got.error === null
          ? { detail: got.value, detailError: null, detailAt: now }
          : { detailError: got.error, detailAt: now },
    )
  } catch (error) {
    await patch($, () => ({ detailError: messageOf(error) })).catch(() => undefined)
  } finally {
    isDetailReading = false
  }
}

/** The open task is polled while it runs, and once when it is first opened; any other state ends it. */
function isDetailDue(view: TailView, nowMs: number): boolean {
  if (view.selected === null || nowMs - view.detailAt < DETAIL_MS) return false
  if (view.detail === null || view.detail.id !== view.selected.id) return view.detailError === null || view.detailAt === 0

  return view.detail.state === 'running'
}

/** Stops when the pane is gone; skips while it is hidden. */
async function tickOnce($: EngineInterface) {
  try {
    const pane = (await $.ui.panes()).find(one => one.id === paneId)
    if (pane === undefined) {
      stopTick()

      return
    }
    if (!pane.isShown) return
    const view = await viewOf($)
    const now = await $.clock.now()
    if (view.selected !== null) {
      if (isDetailDue(view, now)) await refreshDetail($)
    } else if (now - view.listAt >= LIST_MS) {
      await refreshList($)
    }
  } catch {
    // The next tick tries again.
  }
}

function startTick($: EngineInterface) {
  tick?.cancel()
  tick = $.clock.every(TICK_MS, () => void tickOnce($))
}

function stopTick() {
  tick?.cancel()
  tick = null
}

/** ↻ and a fresh open: read what is showing now, whatever state it ended in. */
async function reread($: EngineInterface) {
  const view = await viewOf($)
  if (view.selected === null) await refreshList($)
  else await refreshDetail($)
}

/**
 * Puts the arrow keys' focus on a button of the new view. The pressed button leaves the drawing when
 * the view changes, and focus would fall back to the prompt, where ← and → leave the session.
 */
async function focusOn($: EngineInterface, key: string) {
  try {
    await $.ui.focus({ requestId: PANE, key })
  } catch {
    // A key the drawing lacks leaves the focus where it is.
  }
}

async function press($: EngineInterface, element: string) {
  const view = await viewOf($)
  if (element === 'tail:close') {
    stopTick()
    await $.ui.close({ id: paneId })

    return
  }
  if (element === 'tail:refresh') {
    void reread($).catch(() => undefined)

    return
  }
  if (element === 'tail:filter:running' || element === 'tail:filter:all') {
    return patch($, () => ({ filter: element.slice('tail:filter:'.length) as Filter }))
  }
  // Each of these answers the press at once; the read it starts fills the pane in as it lands.
  if (element === 'tail:pc') {
    await patch($, held => ({ hasPc: !held.hasPc, rows: null, error: null }))
    void refreshList($)
  } else if (element === 'tail:back') {
    const from = (view.rows ?? []).find(one => one.id === view.selected?.id)
    await patch($, () => ({ selected: null, detail: null, detailError: null, detailAt: 0 }))
    if (from !== undefined) await focusOn($, `tail:open:${rowKeyOf(from)}`)
    void refreshList($)
  } else if (element.startsWith('tail:open:')) {
    const row = (view.rows ?? []).find(one => `tail:open:${rowKeyOf(one)}` === element)
    if (row === undefined || !isTaskId(row.id)) return
    await patch($, () => ({ selected: { id: row.id, session: row.session }, detail: null, detailError: null, detailAt: 0 }))
    await focusOn($, 'tail:back')
    void refreshDetail($)
  }
}

export function register(on: On) {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'tail',
      description: 'Open the Tail pane: background Bash calls, sub-agents and Snuffish-PC runs of every session, listed and followed live (read-only, no model context)',
      argumentHint: '[<task-id>]',
    })
    stopTick()

    return next(e)
  })

  on('command.run', { command: 'tail' }, async ($, e) => {
    const id = e.args.trim()
    if (id !== '' && !isTaskId(id)) return { text: `tail: ${id.replace(/[^\w.-]/g, '?').slice(0, 40)} is not a task id` }
    // Focused, so `q` (the close button's hotkey) works without first moving into the pane.
    const opened = await $.ui.open({ id: PANE, title: 'Tail', focus: true })
    paneId = 'id' in opened && typeof opened.id === 'string' ? opened.id : PANE
    await patch($, held => ({
      ...EMPTY,
      filter: held.filter,
      hasPc: held.hasPc,
      selected: id === '' ? null : { id, session: '' },
    }))
    // The pane draws at once; the read fills it in as it lands.
    void reread($).catch(() => undefined)
    startTick($)

    return {}
  })

  on('ui.press', { plugin: 'tail', element: /^tail:/ }, async ($, e) => {
    try {
      await press($, e.element)
    } catch (error) {
      await patch($, () => ({ error: messageOf(error) })).catch(() => undefined)
    }

    return { element: e.element }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)

    return drawPane({ Box, Button, Text }, await viewOf($), {
      bodyColumns: e.props.bodyColumns,
      bodyRows: e.props.scroll?.bodyRows ?? null,
      nowMs: await $.clock.now(),
    })
  })
}
