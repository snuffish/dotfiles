import type { ElementTable, RenderChildren } from 'claude-code'

import type { BrowserState } from '../types'
import { type Pill, readAgoOf, readOf, type Tone } from './browse'

/**
 * Drawing pieces the list, the detail and the forms share. Every Button,
 * Input and Select answers by its key (`prs:…`) in register.ts, so the
 * handlers here are no-ops and no closure outlives its drawing.
 */

export type PaneUi = Pick<ElementTable<'terminal' | 'desktop'>, 'Box' | 'Text' | 'Button' | 'Markdown' | 'Input' | 'Select' | 'Link'>

export type PaneView = { bodyColumns: number; bodyRows: number; nowMs: number; branch: string | null }

export const noop = () => undefined

/** A tone as Text props: theme colours by name, `dim` as dimColor. */
export const tone = (one: Tone | undefined) => (one === undefined ? {} : one === 'dim' ? { dimColor: true } : { color: one })

/** An inverted label: ` REVIEW ` on the tone's colour. */
export function pill(ui: PaneUi, key: string, one: Pill) {
  const { Text } = ui

  return (
    <Text key={key} inverse bold {...tone(one.tone)}>
      {` ${one.text} `}
    </Text>
  )
}

/** `▰▰▰▱▱`: one run of cells per segment. */
export function bar(ui: PaneUi, key: string, segments: { cells: number; tone: Tone }[]) {
  const { Text } = ui

  return (
    <Text key={key}>
      {segments.map((one, at) => (
        <Text key={String(at)} {...tone(one.tone)}>
          {(one.tone === 'dim' ? '▱' : '▰').repeat(one.cells)}
        </Text>
      ))}
    </Text>
  )
}

/** A rounded card with a bold title, an optional right-hand note, and its lines. */
export function card(ui: PaneUi, key: string, width: number, title: RenderChildren, right: RenderChildren, lines: RenderChildren[], border?: Tone) {
  const { Box, Text } = ui

  return (
    <Box
      key={key}
      flexDirection="column"
      width={width}
      borderStyle="round"
      {...(border === undefined || border === 'dim' ? { borderDimColor: true } : { borderColor: border })}
      paddingX={1}
    >
      <Box flexDirection="row" justifyContent="space-between">
        <Box flexShrink={1} minWidth={0} overflow="hidden">
          <Text bold wrap="truncate-end">
            {title}
          </Text>
        </Box>
        {right === null ? null : (
          <Box flexShrink={0} marginLeft={1}>
            {right}
          </Box>
        )}
      </Box>
      {lines}
    </Box>
  )
}

/** The pane's top line: what is on the left, then how fresh the read is and ↻; the last write's notice below it. */
export function header(ui: PaneUi, state: BrowserState, view: PaneView, width: number, left: RenderChildren): RenderChildren {
  const { Box, Button, Text } = ui
  const read = readOf(state)
  const fresh = state.loading !== null ? `${state.loading}…` : read !== null ? `read ${readAgoOf(read.fetchedAt, view.nowMs)}` : ''

  return [
    <Box key="head" flexDirection="row" justifyContent="space-between" width={width}>
      <Box flexShrink={1} minWidth={0} overflow="hidden">
        {left}
      </Box>
      <Box flexShrink={0} flexDirection="row" gap={1}>
        {fresh === '' ? null : <Text dimColor>{fresh}</Text>}
        <Button key="prs:refresh" plain label="↻" onPress={noop} />
      </Box>
    </Box>,
    state.notice === null ? null : (
      <Box key="notice" flexDirection="row" justifyContent="space-between" width={width}>
        <Box flexShrink={1} minWidth={0}>
          <Text color={state.notice.tone}>{`${state.notice.tone === 'success' ? '✓' : '✗'} ${state.notice.text}`}</Text>
        </Box>
        <Button key="prs:notice-close" plain dimColor label="✕" onPress={noop} />
      </Box>
    ),
  ]
}

/** A plain button; `isOn` draws it inverted, for toggles. */
export function toggle(ui: PaneUi, key: string, label: string, isOn: boolean) {
  const { Button, Text } = ui

  return isOn ? (
    <Button key={key} plain onPress={noop}>
      <Text inverse>{` ${label} `}</Text>
    </Button>
  ) : (
    <Button key={key} plain dimColor label={`[${label}]`} onPress={noop} />
  )
}
