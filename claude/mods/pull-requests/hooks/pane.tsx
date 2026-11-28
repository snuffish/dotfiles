import type { ElementTable, RenderChildren } from 'claude-code'

import type { BrowserState, BrowseTab, PrDetail, PrRow } from '../types'
import { actionsFor, ageOf, checksOf, DESCRIPTION_CAP, rowsFor, TAB_LABELS, wrapLines } from './browse'

/**
 * The /prs pane: a PR list with tabs, or one PR's Overview. Pure drawing:
 * register.ts reads the state and answers every press by its key (`prs:…`),
 * so no closure here outlives the drawing it came from.
 */

export type PaneUi = Pick<ElementTable<'terminal' | 'desktop'>, 'Box' | 'Text' | 'Button'>

export type PaneView = { bodyColumns: number; bodyRows: number; nowMs: number; branch: string | null }

/** Rows above and below the list window: header, tabs, drafts line, nav line and slack. */
const LIST_CHROME = 7
/** Each PR takes two lines: the title, then author, age and labels. */
const ROW_LINES = 2
const DESCRIPTION_WINDOW = 12

export const listWindowOf = (bodyRows: number) => Math.max(3, Math.floor((bodyRows - LIST_CHROME) / ROW_LINES))
export const descriptionWindowOf = () => DESCRIPTION_WINDOW

const noop = () => undefined

const POLICY_MARK: Record<string, { glyph: string; color?: 'success' | 'error' | 'warning'; dim?: boolean }> = {
  approved: { glyph: '✓', color: 'success' },
  rejected: { glyph: '✗', color: 'error' },
  running: { glyph: '⟳', color: 'warning' },
  queued: { glyph: '…', dim: true },
  notApplicable: { glyph: '–', dim: true },
}

const VOTE: Record<number, { text: string; color?: 'success' | 'error' | 'warning' }> = {
  10: { text: 'approved', color: 'success' },
  5: { text: 'approved with suggestions', color: 'success' },
  0: { text: 'no vote' },
  [-5]: { text: 'waiting for author', color: 'warning' },
  [-10]: { text: 'rejected', color: 'error' },
}

const TABS: BrowseTab[] = ['active', 'mine', 'review', 'completed']

export function drawPane(ui: PaneUi, state: BrowserState, view: PaneView) {
  const { Box } = ui
  const width = Math.max(24, view.bodyColumns)
  const body = state.selected === null ? drawList(ui, state, view, width) : drawDetail(ui, state, view, width)

  return (
    <Box key="prs" flexDirection="column" width={width}>
      {body}
    </Box>
  )
}

function header(ui: PaneUi, state: BrowserState, width: number, left: RenderChildren) {
  const { Box, Button, Text } = ui

  return (
    <Box key="head" flexDirection="row" justifyContent="space-between" width={width}>
      <Box flexShrink={1} minWidth={0} overflow="hidden">
        {left}
      </Box>
      <Box flexShrink={0} flexDirection="row" gap={1}>
        {state.loading !== null ? <Text dimColor>{state.loading}…</Text> : null}
        <Button key="prs:refresh" plain label="↻" onPress={noop} />
      </Box>
    </Box>
  )
}

function drawList(ui: PaneUi, state: BrowserState, view: PaneView, width: number): RenderChildren {
  const { Box, Button, Text } = ui
  const read = state.tab === 'completed' ? state.completed : state.active
  const rows = rowsFor(state)
  const size = listWindowOf(view.bodyRows)
  const top = Math.min(state.top, Math.max(0, rows.length - size))
  const shown = rows.slice(top, top + size)
  const drafts = ((state.tab === 'completed' ? state.completed : state.active)?.rows ?? []).filter(one => one.isDraft).length

  const tabs = TABS.map(tab => {
    const count = tab === 'completed' && state.completed === null ? '' : ` ${rowsFor({ ...state, tab }).length}`
    const label = `${TAB_LABELS[tab]}${count}`

    return tab === state.tab ? (
      <Text key={`prs:tab:${tab}`} bold underline>
        {label}
      </Text>
    ) : (
      <Button key={`prs:tab:${tab}`} plain dimColor label={label} onPress={noop} />
    )
  })

  let note: RenderChildren = null
  if (read?.error) note = <Text color="error">{read.error}</Text>
  else if (read === null) note = <Text dimColor>Reading pull requests…</Text>
  else if ((state.tab === 'mine' || state.tab === 'review') && state.me === null) {
    note = <Text color="warning">Your Azure DevOps user could not be read, so this tab is empty.</Text>
  } else if (rows.length === 0) note = <Text dimColor>No pull requests here.</Text>

  return [
    header(ui, state, width, <Text bold>Pull requests</Text>),
    <Box key="tabs" flexDirection="row" gap={2} width={width} marginTop={1}>
      {tabs}
    </Box>,
    <Box key="drafts" flexDirection="row" width={width}>
      <Button key="prs:drafts" plain dimColor label={state.isDraftsHidden ? `Show drafts (${drafts})` : `Hide drafts (${drafts})`} onPress={noop} />
    </Box>,
    note === null ? null : (
      <Box key="note" width={width} marginTop={1}>
        {note}
      </Box>
    ),
    ...shown.map(row => drawRow(ui, row, view, width)),
    rows.length > size ? (
      <Box key="nav" flexDirection="row" justifyContent="space-between" width={width} marginTop={1}>
        <Text dimColor>{`${top + 1}–${top + shown.length} of ${rows.length}`}</Text>
        <Box flexDirection="row" gap={1} flexShrink={0}>
          {top === 0 ? <Text dimColor>▴ Up</Text> : <Button key="prs:up" plain label="▴ Up" onPress={noop} />}
          {top + size >= rows.length ? <Text dimColor>▾ Down</Text> : <Button key="prs:down" plain label="▾ Down" onPress={noop} />}
        </Box>
      </Box>
    ) : null,
  ]
}

function drawRow(ui: PaneUi, row: PrRow, view: PaneView, width: number) {
  const { Box, Button, Text } = ui
  const meta = [row.author, ageOf(row.created, view.nowMs), ...row.labels].filter(one => one !== '').join(' · ')
  const isMine = view.branch !== null && view.branch === row.source

  return (
    <Box key={`row:${row.id}`} flexDirection="column" width={width} marginTop={1}>
      <Button key={`prs:open:${row.id}`} plain onPress={noop}>
        <Text wrap="truncate-end">
          <Text bold>!{row.id}</Text>
          {row.isDraft ? <Text dimColor> draft</Text> : null}
          {isMine ? <Text color="success"> ●</Text> : null} {row.title}
        </Text>
      </Button>
      <Text dimColor wrap="truncate-end">
        {'  '}
        {meta}
      </Text>
    </Box>
  )
}

function section(ui: PaneUi, key: string, title: RenderChildren, width: number, lines: RenderChildren[]) {
  const { Box, Text } = ui

  return (
    <Box key={key} flexDirection="column" width={width} marginTop={1}>
      <Text bold>{title}</Text>
      {lines}
    </Box>
  )
}

function drawDetail(ui: PaneUi, state: BrowserState, view: PaneView, width: number): RenderChildren {
  const { Box, Button, Text } = ui
  const id = state.selected ?? 0
  const row =
    state.detail?.id === id
      ? state.detail
      : (state.active?.rows.find(one => one.id === id) ?? state.completed?.rows.find(one => one.id === id) ?? null)
  const back = (
    <Box flexDirection="row" gap={1}>
      <Button key="prs:back" plain label="← Back" onPress={noop} />
      <Text bold>!{id}</Text>
    </Box>
  )
  if (row === null) return [header(ui, state, width, back), <Text key="gone" dimColor>This pull request is not in the list any more.</Text>]

  const detail: PrDetail | null = state.detail?.id === id ? state.detail : null
  const status = row.status !== 'active' ? row.status : row.isDraft ? 'draft' : 'active'
  const parts: RenderChildren[] = [
    header(ui, state, width, back),
    ...wrapLines(row.title, width).map((line, at) => (
      <Text key={`title:${at}`} bold>
        {line}
      </Text>
    )),
    <Text key="branches" dimColor wrap="truncate-end">
      {row.source} → {row.target}
    </Text>,
    <Text key="meta" dimColor wrap="truncate-end">
      {[status, row.author, ageOf(row.created, view.nowMs), ...row.labels].filter(one => one !== '').join(' · ')}
    </Text>,
  ]
  if (detail === null) return [...parts, <Text key="reading" dimColor>Reading the pull request…</Text>]
  if (detail.error !== null) parts.push(<Text key="error" color="error">{detail.error}</Text>)

  const actions = actionsFor(detail, view.branch)
  parts.push(
    <Box key="actions" flexDirection="row" flexWrap="wrap" columnGap={1} width={width} marginTop={1}>
      {actions.map(one => (
        <Button key={`prs:act:${one.key}`} label={one.label} onPress={noop} />
      ))}
    </Box>,
  )

  const checks = checksOf(detail)
  parts.push(
    section(
      ui,
      'checks',
      'PRIIS checks',
      width,
      checks.length === 0
        ? [<Text key="ok" color="success">✓ Nothing to fix</Text>]
        : checks.map((one, at) =>
            wrapLines(`${one.tone === 'error' ? '✗' : '⚠'} ${one.text}`, width).map((line, part) => (
              <Text key={`check:${at}:${part}`} color={one.tone}>
                {part === 0 ? line : `  ${line}`}
              </Text>
            )),
          ),
    ),
  )

  parts.push(
    section(
      ui,
      'policies',
      `Policies & CI (${detail.policies.length})`,
      width,
      detail.policies.length === 0
        ? [<Text key="none" dimColor>No policies</Text>]
        : detail.policies.map((one, at) => {
            const mark = POLICY_MARK[one.status] ?? { glyph: '?', dim: true }

            return (
              <Text key={`policy:${at}`} wrap="truncate-end">
                {mark.dim ? <Text dimColor>{mark.glyph}</Text> : <Text color={mark.color}>{mark.glyph}</Text>} {one.name}
                {one.isExpired ? <Text color="warning"> (older head)</Text> : null}
                {one.isBlocking ? <Text dimColor> · required</Text> : null}
              </Text>
            )
          }),
    ),
  )

  parts.push(
    section(
      ui,
      'reviewers',
      `Reviewers (${detail.reviewers.length})`,
      width,
      detail.reviewers.length === 0
        ? [<Text key="none" dimColor>None</Text>]
        : detail.reviewers.map((one, at) => {
            const vote = VOTE[one.vote] ?? { text: String(one.vote) }

            return (
              <Text key={`reviewer:${at}`} wrap="truncate-end">
                {one.name}
                {one.isRequired ? '*' : ''}: {vote.color ? <Text color={vote.color}>{vote.text}</Text> : <Text dimColor>{vote.text}</Text>}
              </Text>
            )
          }),
    ),
  )

  parts.push(
    section(
      ui,
      'work-items',
      `Work items (${detail.workItems.length})`,
      width,
      detail.workItems.length === 0
        ? [<Text key="none" dimColor>None linked</Text>]
        : detail.workItems.map(one => (
            <Text key={`wi:${one.id}`} wrap="truncate-end">
              #{one.id} <Text dimColor>{one.type} · {one.state}</Text> {one.title}
            </Text>
          )),
    ),
  )

  parts.push(
    <Text key="threads" wrap="truncate-end">
      <Text bold>Threads</Text> {detail.openThreads > 0 ? <Text color="warning">{detail.openThreads} open</Text> : '0 open'} ·{' '}
      {detail.resolvedThreads} resolved
    </Text>,
  )

  const lines = wrapLines(detail.description, width)
  const size = descriptionWindowOf()
  const top = Math.min(state.descriptionTop, Math.max(0, lines.length - size))
  const over = detail.description.length > DESCRIPTION_CAP
  parts.push(
    section(
      ui,
      'description',
      <Text>
        Description <Text color={over ? 'error' : undefined} dimColor={!over}>{`${detail.description.length}/${DESCRIPTION_CAP}`}</Text>
      </Text>,
      width,
      [
      ...(lines.length === 0
        ? [<Text key="empty" dimColor>No description</Text>]
        : lines.slice(top, top + size).map((line, at) => (
            <Text key={`d:${top + at}`} wrap="truncate-end">
              {line === '' ? ' ' : line}
            </Text>
          ))),
      lines.length > size ? (
        <Box key="description-nav" flexDirection="row" justifyContent="space-between" width={width}>
          <Text dimColor>{`lines ${top + 1}–${Math.min(lines.length, top + size)} of ${lines.length}`}</Text>
          <Box flexDirection="row" gap={1} flexShrink={0}>
            {top === 0 ? <Text dimColor>▴ Up</Text> : <Button key="prs:desc-up" plain label="▴ Up" onPress={noop} />}
            {top + size >= lines.length ? <Text dimColor>▾ Down</Text> : <Button key="prs:desc-down" plain label="▾ Down" onPress={noop} />}
          </Box>
        </Box>
      ) : null,
      ],
    ),
    <Text key="url" dimColor wrap="truncate-end">
      {detail.url}
    </Text>,
  )

  return parts
}
