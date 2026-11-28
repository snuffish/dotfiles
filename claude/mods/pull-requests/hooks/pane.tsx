import type { RenderChildren } from 'claude-code'

import type { BrowserState, BrowseTab, PrEnrichment, PrRow } from '../types'
import { ageOf, attentionOf, labelsOf, pillOf, readOf, rowsFor, TAB_LABELS, type Tone, votesOf } from './browse'
import { drawDetail } from './detail'
import { drawListForm } from './forms'
import { header, noop, type PaneUi, type PaneView, pill } from './ui'

/**
 * The /prs pane: a list of PR cards with tabs, or one PR's detail. Pure
 * drawing: register.ts reads the state and answers every press by its key
 * (`prs:…`), so no closure here outlives the drawing it came from.
 */

export type { PaneUi, PaneView } from './ui'

/** Rows around the list window: header, tabs, search, label chips, attention strip, nav line and their margins. */
const LIST_CHROME = 10
/** Each PR is a card: a border line, the title, the meta line, a border line. */
const ROW_LINES = 4

export const listWindowOf = (bodyRows: number) => Math.max(2, Math.floor((bodyRows - LIST_CHROME) / ROW_LINES))

const TABS: BrowseTab[] = ['active', 'mine', 'review', 'completed', 'abandoned']

const CI_MARK: Record<PrEnrichment['ci'], { text: string; tone: Tone } | null> = {
  succeeded: { text: 'CI ✓', tone: 'success' },
  failed: { text: 'CI ✗', tone: 'error' },
  running: { text: 'CI ⟳', tone: 'warning' },
  queued: { text: 'CI …', tone: 'warning' },
  none: null,
}

export function drawPane(ui: PaneUi, state: BrowserState, view: PaneView) {
  const { Box } = ui
  const width = Math.max(28, view.bodyColumns)
  const body = state.selected === null ? drawList(ui, state, view, width) : drawDetail(ui, state, view, width)

  return (
    <Box key="prs" flexDirection="column" width={width}>
      {body}
    </Box>
  )
}

function drawList(ui: PaneUi, state: BrowserState, view: PaneView, width: number): RenderChildren {
  const { Box, Button, Input, Text } = ui
  const read = readOf(state)
  const rows = rowsFor(state)
  const size = listWindowOf(view.bodyRows)
  const top = Math.min(state.top, Math.max(0, rows.length - size))
  const shown = rows.slice(top, top + size)
  const drafts = (read?.rows ?? []).filter(one => one.isDraft).length

  const tabs = TABS.map(tab => {
    const isRead = readOf({ ...state, tab }) !== null
    const count = isRead ? ` ${rowsFor({ ...state, tab, query: '' }).length}` : ''
    const label = ` ${TAB_LABELS[tab]}${count} `

    return tab === state.tab ? (
      <Text key={`prs:tab:${tab}`} inverse bold>
        {label}
      </Text>
    ) : (
      <Button key={`prs:tab:${tab}`} plain dimColor label={label} onPress={noop} />
    )
  })

  const labels = labelsOf(state)
  const chips = labels.map(label =>
    label === state.label ? (
      <Button key={`prs:label:${label}`} plain onPress={noop}>
        <Text inverse color="suggestion">{` ${label} ✕ `}</Text>
      </Button>
    ) : (
      <Button key={`prs:label:${label}`} plain dimColor label={`#${label}`} onPress={noop} />
    ),
  )

  const attention = attentionOf(state)
  const strip: RenderChildren[] = []
  if (attention.toReview > 0) {
    strip.push(
      state.tab === 'review' ? (
        <Text key="to-review" color="warning">{`◆ ${attention.toReview} to review`}</Text>
      ) : (
        <Button key="prs:go-review" plain onPress={noop}>
          <Text color="warning">{`◆ ${attention.toReview} to review`}</Text>
        </Button>
      ),
    )
  }
  if (attention.conflicts > 0) {
    strip.push(<Text key="conflicts" color="error">{`✗ ${attention.conflicts} conflict${attention.conflicts === 1 ? '' : 's'}`}</Text>)
  }
  if (attention.drafts > 0) strip.push(<Text key="drafts" dimColor>{`◌ ${attention.drafts} draft${attention.drafts === 1 ? '' : 's'}`}</Text>)
  if (strip.length === 0 && state.active !== null && state.active.error === null) {
    strip.push(<Text key="clear" color="success">✓ Nothing waits on you</Text>)
  }

  // The Antigravity browser's "Current branch" banner: this checkout's PR, one press away.
  const own = view.branch === null ? undefined : state.active?.rows.find(one => one.source === view.branch)

  let note: RenderChildren = null
  if (read?.error) note = <Text color="error">{read.error}</Text>
  else if (read === null) note = <Text dimColor>Reading pull requests…</Text>
  else if ((state.tab === 'mine' || state.tab === 'review') && state.me === null) {
    note = <Text color="warning">Your Azure DevOps user could not be read, so this tab is empty.</Text>
  } else if (rows.length === 0) {
    note = <Text dimColor>{state.label === null && state.query === '' ? 'No pull requests here.' : 'No pull requests match this view.'}</Text>
  }

  return [
    ...([header(ui, state, view, width, <Text bold>⎇ Pull requests</Text>)] as RenderChildren[]),
    drawListForm(ui, state, width),
    <Box key="tabs" flexDirection="row" flexWrap="wrap" columnGap={1} width={width} marginTop={1}>
      {tabs}
      <Button key="prs:new-pr" plain label="+ New PR" onPress={noop} />
      <Button key="prs:settings" plain dimColor label="⚙" onPress={noop} />
    </Box>,
    <Box key="search" width={width}>
      <Input key="prs:search" placeholder="Filter by !id, title, branch, author…" value={state.query} submitLabel="Filter" onSubmit={noop} onInput={noop} />
    </Box>,
    <Box key="filters" flexDirection="row" justifyContent="space-between" width={width}>
      <Box flexDirection="row" flexWrap="wrap" columnGap={1} flexShrink={1} minWidth={0} overflow="hidden">
        {chips}
      </Box>
      <Box flexShrink={0} marginLeft={1}>
        <Button key="prs:drafts" plain dimColor label={state.isDraftsHidden ? `Show drafts (${drafts})` : `Hide drafts (${drafts})`} onPress={noop} />
      </Box>
    </Box>,
    own === undefined ? null : (
      <Box key="own" flexDirection="row" gap={1} width={width}>
        <Text color="claude">{`● This branch: !${own.id}`}</Text>
        <Button key={`prs:open:${own.id}:own`} plain label="Open" onPress={noop} />
      </Box>
    ),
    strip.length === 0 ? null : (
      <Box key="attention" flexDirection="row" flexWrap="wrap" columnGap={2} width={width} marginTop={1}>
        {strip}
      </Box>
    ),
    note === null ? null : (
      <Box key="note" width={width} marginTop={1}>
        {note}
      </Box>
    ),
    ...shown.map(row => drawRow(ui, state, row, view, width)),
    rows.length > size ? (
      <Box key="nav" flexDirection="row" justifyContent="space-between" width={width}>
        <Text dimColor>{`${top + 1}–${top + shown.length} of ${rows.length}`}</Text>
        <Box flexDirection="row" gap={2} flexShrink={0}>
          {top === 0 ? <Text dimColor>▴ Up</Text> : <Button key="prs:up" plain label="▴ Up" onPress={noop} />}
          {top + size >= rows.length ? <Text dimColor>▾ Down</Text> : <Button key="prs:down" plain label="▾ Down" onPress={noop} />}
        </Box>
      </Box>
    ) : null,
  ]
}

/** `✓2 ⏸1 ◌1`: the votes by kind, then the open threads when a read counted them. */
function marks(ui: PaneUi, row: PrRow, openThreads: number | undefined): RenderChildren[] {
  const { Text } = ui
  const votes = votesOf(row.reviewers)
  const parts: RenderChildren[] = []
  if (votes.approved > 0) parts.push(<Text key="approved" color="success">{`✓${votes.approved}`}</Text>)
  if (votes.waiting > 0) parts.push(<Text key="waiting" color="warning">{`⏸${votes.waiting}`}</Text>)
  if (votes.rejected > 0) parts.push(<Text key="rejected" color="error">{`✗${votes.rejected}`}</Text>)
  if (votes.none > 0) parts.push(<Text key="none" dimColor>{`◌${votes.none}`}</Text>)
  if (openThreads !== undefined && openThreads > 0) parts.push(<Text key="threads" color="warning">{`${openThreads} open`}</Text>)

  return parts.flatMap((one, at) => (at === 0 ? [one] : [<Text key={`gap:${at}`}> </Text>, one]))
}

function drawRow(ui: PaneUi, state: BrowserState, row: PrRow, view: PaneView, width: number) {
  const { Box, Button, Text } = ui
  const extra = state.enrichment[String(row.id)]
  const meta = [row.author, ageOf(row.created, view.nowMs), row.target !== 'main' && row.target !== '' ? `→ ${row.target}` : '', ...row.labels]
    .filter(one => one !== '')
    .join(' · ')
  const label = pillOf(row, state.me, view.branch)
  const isMine = view.branch !== null && view.branch === row.source
  const border: Tone | undefined = isMine ? 'claude' : row.mergeStatus === 'conflicts' ? 'error' : undefined
  const isFaded = row.isDraft || row.status !== 'active'
  const right = marks(ui, row, extra?.openThreads ?? state.openThreads[String(row.id)])
  const ci = extra === undefined ? null : CI_MARK[extra.ci]
  const items = extra?.workItemIds ?? []

  // A Button holds only text, so the title line is what opens the PR.
  return (
    <Box
      key={`row:${row.id}`}
      flexDirection="column"
      width={width}
      borderStyle="round"
      {...(border === undefined ? { borderDimColor: true } : { borderColor: border })}
      paddingX={1}
    >
      <Box flexDirection="row" justifyContent="space-between">
        <Box flexShrink={1} minWidth={0} overflow="hidden">
          <Button key={`prs:open:${row.id}`} plain onPress={noop}>
            <Text wrap="truncate-end">
              <Text bold color="suggestion">{`!${row.id}`}</Text>
              <Text bold={!isFaded} dimColor={isFaded}>{`  ${row.title}`}</Text>
            </Text>
          </Button>
        </Box>
        {label === null ? null : (
          <Box flexShrink={0} marginLeft={1}>
            {pill(ui, 'pill', label)}
          </Box>
        )}
      </Box>
      <Box flexDirection="row" justifyContent="space-between">
        <Box flexShrink={1} minWidth={0} overflow="hidden">
          <Text dimColor wrap="truncate-end">
            {meta}
          </Text>
        </Box>
        {right.length === 0 && ci === null && items.length === 0 ? null : (
          <Box flexShrink={0} marginLeft={1}>
            <Text>
              {ci === null ? null : <Text color={ci.tone}>{`${ci.text} `}</Text>}
              {items.length === 0 ? null : <Text dimColor>{`${items.map(one => `#${one}`).join(' ')} `}</Text>}
              {right}
            </Text>
          </Box>
        )}
      </Box>
    </Box>
  )
}
