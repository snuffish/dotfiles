import type { ElementTable, RenderChildren } from 'claude-code'

import type { TaskRow, TailView } from '../types'

/**
 * The /tail pane: the list of background tasks, or one task's last lines.
 * Pure drawing: register.ts reads the state and answers every press by its
 * key (`tail:…`), so the handlers here are no-ops. Everything shown comes
 * from other sessions' output, so it is drawn as plain `Text`, never as
 * Markdown or a Link.
 */

export type PaneUi = Pick<ElementTable<'terminal' | 'desktop'>, 'Box' | 'Text' | 'Button'>

export type PaneView = { bodyColumns: number; bodyRows: number | null; nowMs: number }

/** Lines shown when the host does not say how many rows the pane has. */
export const FALLBACK_LINES = 20
/** Rows around the detail's lines: header, state line, notice and margins. */
const DETAIL_CHROME = 5

const noop = () => undefined

type Tone = 'success' | 'error' | 'warning' | 'dim'

/** The colour of a state: running warns, a clean end succeeds, a failed or killed one errors. */
export function toneOf(state: string): Tone {
  if (state === 'running') return 'warning'
  if (state === 'done' || state === 'done exit 0') return 'success'
  if (state.startsWith('done exit') || state === 'killed' || state === 'died') return 'error'

  return 'dim'
}

const toneProps = (one: Tone) => (one === 'dim' ? { dimColor: true } : { color: one })

/** `45s`, `12m`, `3h05m`. */
export function ageOf(seconds: number): string {
  if (seconds < 60) return `${Math.max(0, Math.floor(seconds))}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`

  return `${Math.floor(seconds / 3600)}h${String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')}m`
}

/** The row's own key: an id can repeat across sessions, so the session joins it. */
export const rowKeyOf = (row: Pick<TaskRow, 'id' | 'session'>) => `${row.id}:${row.session.slice(0, 8)}`

/**
 * Cuts a row to the pane's width with `…`. The host ignores `wrap="truncate-end"` on a Text inside a
 * Button, so a long row would wrap onto a second line. Counts code points, not display cells.
 */
export function fitTo(text: string, width: number): string {
  const points = Array.from(text)

  return points.length <= width ? text : `${points.slice(0, Math.max(0, width - 1)).join('')}…`
}

const whereOf = (row: TaskRow) => (row.kind === 'pc' ? 'PC' : `${row.project}/${row.session.slice(0, 8)}`)

/** Whether the Running filter keeps the row: a quiet agent stays until ↻ says otherwise. */
export const isLive = (row: TaskRow) => row.state === 'running' || row.state === 'stale'

export function rowsShown(view: TailView): TaskRow[] {
  const rows = view.rows ?? []

  return view.filter === 'running' ? rows.filter(isLive) : rows
}

const agoOf = (at: number, nowMs: number) => (at === 0 ? '' : `read ${ageOf(Math.max(0, (nowMs - at) / 1000))} ago`)

/** `r` presses it while the pane holds the keyboard; drawn as `r: ↻`. */
const refreshButton = ({ Button }: PaneUi) => <Button key="tail:refresh" plain hotkey="r" label="↻" onPress={noop} />

/** `q` presses it while the pane holds the keyboard; drawn as `q: close`. */
const closeButton = ({ Button }: PaneUi) => <Button key="tail:close" plain hotkey="q" label="close" onPress={noop} />

export function drawPane(ui: PaneUi, view: TailView, at: PaneView) {
  const { Box } = ui
  const width = Math.max(28, at.bodyColumns)

  return (
    <Box key="tail" flexDirection="column" width={width}>
      {view.selected === null ? drawList(ui, view, at, width) : drawDetail(ui, view, at, width)}
      {drawCorner(ui, view, at)}
    </Box>
  )
}

/**
 * The read age, ↻ and close, drawn top right but last in the tree: the host's focus order follows the
 * tree, so Tab and the arrow keys start at the view's own controls and reach these two last. `r` and
 * `q` press them from anywhere in the pane.
 */
function drawCorner(ui: PaneUi, view: TailView, at: PaneView) {
  const { Box, Text } = ui

  return (
    <Box key="corner" position="absolute" top={0} right={0} flexDirection="row" gap={1}>
      <Text dimColor>{agoOf(view.selected === null ? view.listAt : view.detailAt, at.nowMs)}</Text>
      {refreshButton(ui)}
      {closeButton(ui)}
    </Box>
  )
}

function drawList(ui: PaneUi, view: TailView, at: PaneView, width: number): RenderChildren {
  const { Box, Button, Text } = ui
  const rows = rowsShown(view)
  // Lit or not, a toggle stays a Button, so the arrow keys' focus stays on it after a press; the lit
  // one is a bold `●`, never inverse, because inverse is how the host draws the focused button.
  // `isFirst` starts the focus here when the pane opens, the first control of the list.
  const toggle = (key: string, label: string, isOn: boolean, isFirst = false) =>
    isOn ? (
      <Button key={key} plain onPress={noop} {...(isFirst ? { autoFocus: true as const } : {})}>
        <Text bold>{`● ${label}`}</Text>
      </Button>
    ) : (
      <Button key={key} plain dimColor label={`○ ${label}`} onPress={noop} {...(isFirst ? { autoFocus: true as const } : {})} />
    )

  let note: RenderChildren = null
  if (view.error !== null) note = <Text color="error">{`✗ ${view.error}`}</Text>
  else if (view.rows === null) note = <Text dimColor>Reading background tasks…</Text>
  else if (rows.length === 0) {
    note = <Text dimColor>{view.filter === 'running' ? 'Nothing is running. All shows the finished ones.' : 'No background tasks in the last 6 hours.'}</Text>
  }

  return [
    <Box key="head" flexDirection="row" width={width}>
      <Text bold>▸ Background tasks</Text>
    </Box>,
    <Box key="controls" flexDirection="row" columnGap={1} marginTop={1}>
      {toggle('tail:filter:running', 'Running', view.filter === 'running', true)}
      {toggle('tail:filter:all', 'All', view.filter === 'all')}
      {toggle('tail:pc', view.hasPc ? 'PC on' : 'PC off', view.hasPc)}
    </Box>,
    note === null ? null : (
      <Box key="note" marginTop={1}>
        {note}
      </Box>
    ),
    <Box key="rows" flexDirection="column" width={width} marginTop={1}>
      {rows.map(row => (
        <Button key={`tail:open:${rowKeyOf(row)}`} plain onPress={noop}>
          <Text wrap="truncate-end">{fitTo(`${row.state.padEnd(12)} ${row.id}  ${ageOf(row.age_s)}  ${whereOf(row)}  ${row.label}`, width)}</Text>
        </Button>
      ))}
    </Box>,
  ]
}

function drawDetail(ui: PaneUi, view: TailView, at: PaneView, width: number): RenderChildren {
  const { Box, Button, Text } = ui
  const shown = view.selected
  if (shown === null) return null
  const detail = view.detail !== null && view.detail.id === shown.id ? view.detail : null
  const state = detail?.state ?? ''
  const fit = Math.max(3, (at.bodyRows ?? FALLBACK_LINES + DETAIL_CHROME) - DETAIL_CHROME)
  const lines = (detail?.lines ?? []).slice(-fit)

  let status: RenderChildren = null
  if (view.detailError !== null) status = <Text color="error">{`✗ ${view.detailError}`}</Text>
  else if (detail === null) status = <Text dimColor>Reading…</Text>
  else if (state === 'running') status = <Text dimColor>following; the view updates every 2 s</Text>
  else if (state === 'stale') status = <Text dimColor>no output for 15 minutes: not polling; ↻ reads it again</Text>
  else if (state === 'gone') status = <Text dimColor>the task's output is gone</Text>
  else status = <Text dimColor>ended; not polling</Text>

  return [
    <Box key="head" flexDirection="row" justifyContent="space-between" width={width}>
      <Box flexShrink={1} minWidth={0} flexDirection="row" gap={1}>
        <Button key="tail:back" plain label="‹ back" onPress={noop} />
        <Text bold wrap="truncate-end">{shown.id}</Text>
        {state === '' ? null : (
          <Text inverse bold {...toneProps(toneOf(state))}>{` ${state} `}</Text>
        )}
      </Box>
    </Box>,
    detail === null || detail.session === '' ? null : (
      <Text key="where" dimColor>{`${detail.kind} · session ${detail.session.slice(0, 8)}`}</Text>
    ),
    <Box key="status" marginTop={1}>
      {status}
    </Box>,
    <Box key="lines" flexDirection="column" width={width} marginTop={1}>
      {lines.length === 0 && detail !== null ? (
        <Text dimColor>(no output yet)</Text>
      ) : (
        lines.map((line, index) => (
          <Text key={`line:${index}`} wrap="truncate-end">
            {line === '' ? ' ' : line}
          </Text>
        ))
      )}
    </Box>,
  ]
}
