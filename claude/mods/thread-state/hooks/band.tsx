import type { ElementTable, RenderChildren } from 'claude-code'

import type { Plan, Recap, ThreadView } from '../types'
import { currentPlan, progressOf, type Progress } from './plan'

/**
 * The row above the prompt and, when expanded, the full /state block above it.
 * Pure drawing: register.ts reads the state, resolves the elements and hands over the callbacks.
 */

export type BandUi = Pick<ElementTable<'terminal' | 'desktop'>, 'Box' | 'Text' | 'Button'>

export type BandView = { isOpen: boolean; surface: 'terminal' | 'desktop'; maxRows: number; nowMs: number }

export type BandActions = { toggle: () => void; refresh: () => void }

type Tone = 'success' | 'warning' | 'error' | undefined

/** Columns the terminal keeps for its own collapse mark at the band's right edge; the desktop draws none. */
const BAND_CHROME = 4
const MARK = { done: '✓', doing: '▸', todo: '○', dropped: '✗' } as const
/** Rows the expanded block always uses: six lines, a gap and the footer, plus the summary row. */
const FIXED_ROWS = 9

export const toneOf = (status: string): Tone =>
  /blocked|waiting|on you|needs you|your (approval|review|answer)/i.test(status)
    ? 'warning'
    : /on track|done|finished/i.test(status)
      ? 'success'
      : undefined

const ago = (nowMs: number, thenMs: number) => {
  const seconds = Math.max(0, Math.round((nowMs - thenMs) / 1000))

  return seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.round(seconds / 60)}m` : `${Math.round(seconds / 3600)}h`
}

export const stepText = (p: Progress) => `${p.index} of ${p.total}, ${p.current ?? 'all done'} → last: ${p.last}`
export const doneText = (p: Progress) => `~${p.percent}% (${p.done}/${p.total})`

/** The status word for the row: the recap's, unless the plan has moved on since it was written. */
function statusOf(recap: Recap | null, progress: Progress | null): string | null {
  if (progress !== null && progress.done === progress.total) return 'done'

  return recap?.status ?? null
}

export function drawBand(ui: BandUi, view: ThreadView, band: BandView, actions: BandActions) {
  const { Box, Button, Text } = ui
  const plan: Plan | null = currentPlan(view.plans)
  const progress = plan === null ? null : progressOf(plan)
  const recap = view.recap
  const status = statusOf(recap, progress)
  const chrome = band.surface === 'terminal' ? BAND_CHROME : 0
  const sep = <Text dimColor> · </Text>

  const parts: RenderChildren[] = []
  if (progress !== null) {
    parts.push(
      <Text bold>
        Step {progress.index}/{progress.total}
      </Text>,
      sep,
      <Text>~{progress.percent}%</Text>,
      sep,
      <Text>{progress.current ?? 'all done'}</Text>,
      <Text dimColor> → {progress.last}</Text>,
    )
  } else if (recap !== null) {
    parts.push(<Text>{recap.doing}</Text>)
  } else {
    parts.push(<Text dimColor>no plan yet</Text>)
  }
  if (status !== null) parts.push(sep, <Text color={toneOf(status)}>{status}</Text>)

  const right: RenderChildren[] = []
  if (view.isRecapping) right.push(<Text dimColor>recapping… </Text>)
  else if (view.error !== null) right.push(<Text color="error">recap failed </Text>)
  else if (recap !== null) right.push(<Text dimColor>{ago(band.nowMs, recap.at)} </Text>)
  right.push(<Button key="refresh" plain label="↻" onPress={actions.refresh} />)

  const summary = (
    <Box flexDirection="row" justifyContent="space-between">
      <Box flexShrink={1} minWidth={0} overflow="hidden">
        <Button key="toggle" plain label={band.isOpen ? '▾' : '▴'} onPress={actions.toggle} />
        <Text wrap="truncate"> {parts}</Text>
      </Box>
      <Box flexShrink={0} marginLeft={2} flexDirection="row">
        {right}
      </Box>
    </Box>
  )
  const frame = (children: RenderChildren) => (
    <Box key="thread-state" flexDirection="column" paddingLeft={1} paddingRight={1 + chrome}>
      {children}
    </Box>
  )
  if (!band.isOpen) return frame(summary)

  const line = (label: string, value: RenderChildren, tone?: Tone) => (
    <Box flexDirection="row">
      <Box width={8} flexShrink={0}>
        <Text dimColor>{label}</Text>
      </Box>
      <Box flexShrink={1} minWidth={0} overflow="hidden">
        <Text wrap="truncate" color={tone}>
          {value}
        </Text>
      </Box>
    </Box>
  )
  const details: RenderChildren[] = [
    line('Doing', recap?.doing ?? '…'),
    line('Step', progress !== null ? stepText(progress) : (recap?.step ?? 'no plan')),
    line('Done', progress !== null ? doneText(progress) : (recap?.done ?? 'no plan')),
    line('Status', status ?? '…', status === null ? undefined : toneOf(status)),
    line('ETA', recap?.eta ?? '…'),
    line('Next', recap?.next ?? '…'),
  ]
  const room = Math.max(0, band.maxRows - FIXED_ROWS)
  if (plan !== null && room > 0) {
    const shown = plan.tasks.slice(0, room)
    details.push(
      <Box flexDirection="column" marginTop={1}>
        {shown.map(one => (
          <Text wrap="truncate" dimColor={one.status === 'done' || one.status === 'dropped'} bold={one.status === 'doing'}>
            {MARK[one.status]} {one.title}
          </Text>
        ))}
        {plan.tasks.length > shown.length && <Text dimColor>… {plan.tasks.length - shown.length} more</Text>}
      </Box>,
    )
  }
  const from = recap === null ? 'no recap yet: ↻ asks Haiku' : `${recap.source === 'state' ? 'your /state' : 'Haiku'} ${ago(band.nowMs, recap.at)} ago`
  details.push(
    <Box flexDirection="row" marginTop={1}>
      <Text dimColor wrap="truncate">
        {from}
        {plan !== null ? ` · list: ${plan.name === '' ? plan.source : plan.name}` : ''}
      </Text>
      {view.error !== null && (
        <Text color="error" wrap="truncate">
          {' '}
          · {view.error}
        </Text>
      )}
    </Box>,
  )

  return frame(
    <Box flexDirection="column">
      <Box flexDirection="column" marginBottom={1}>
        {details}
      </Box>
      {summary}
    </Box>,
  )
}
