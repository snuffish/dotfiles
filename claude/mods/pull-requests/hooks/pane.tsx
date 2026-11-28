import type { ElementTable, RenderChildren } from 'claude-code'

import type { BrowserState, BrowseTab, PrDetail, PrRow } from '../types'
import {
  actionsFor,
  ageOf,
  attentionOf,
  barOf,
  checksOf,
  ciPillOf,
  DESCRIPTION_CAP,
  initialsOf,
  labelsOf,
  neighborsOf,
  type Pill,
  pillOf,
  policyBarOf,
  readAgoOf,
  rowsFor,
  TAB_LABELS,
  type Tone,
  votesOf,
  wrapLines,
} from './browse'

/**
 * The /prs pane: a list of PR cards with tabs, or one PR's Overview as a stack
 * of cards. Pure drawing: register.ts reads the state and answers every press
 * by its key (`prs:…`), so no closure here outlives the drawing it came from.
 */

export type PaneUi = Pick<ElementTable<'terminal' | 'desktop'>, 'Box' | 'Text' | 'Button'>

export type PaneView = { bodyColumns: number; bodyRows: number; nowMs: number; branch: string | null }

/** Rows around the list window: header, tabs, label chips, attention strip, nav line and their margins. */
const LIST_CHROME = 8
/** Each PR is a card: a border line, the title, the meta line, a border line. */
const ROW_LINES = 4
const DESCRIPTION_WINDOW = 12
/** A card's border and padding: one column of each on both sides. */
const CARD_INSET = 4
const BAR_CELLS = 10

export const listWindowOf = (bodyRows: number) => Math.max(2, Math.floor((bodyRows - LIST_CHROME) / ROW_LINES))
export const descriptionWindowOf = () => DESCRIPTION_WINDOW

const noop = () => undefined

/** A tone as Text props: theme colours by name, `dim` as dimColor. */
const tone = (one: Tone | undefined) => (one === undefined ? {} : one === 'dim' ? { dimColor: true } : { color: one })

const POLICY_MARK: Record<string, { glyph: string; tone: Tone }> = {
  approved: { glyph: '✓', tone: 'success' },
  rejected: { glyph: '✗', tone: 'error' },
  running: { glyph: '⟳', tone: 'warning' },
  queued: { glyph: '…', tone: 'dim' },
  notApplicable: { glyph: '–', tone: 'dim' },
}

const VOTE: Record<number, { glyph: string; text: string; tone: Tone }> = {
  10: { glyph: '✓', text: 'approved', tone: 'success' },
  5: { glyph: '✓', text: 'approved with suggestions', tone: 'success' },
  0: { glyph: '◌', text: 'no vote', tone: 'dim' },
  [-5]: { glyph: '⏸', text: 'waiting for author', tone: 'warning' },
  [-10]: { glyph: '✗', text: 'rejected', tone: 'error' },
}

const STATUS_PILL: Record<string, Pill> = {
  active: { text: 'ACTIVE', tone: 'success' },
  draft: { text: 'DRAFT', tone: 'dim' },
  completed: { text: 'MERGED', tone: 'success' },
  abandoned: { text: 'ABANDONED', tone: 'dim' },
}

const TABS: BrowseTab[] = ['active', 'mine', 'review', 'completed']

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

/** An inverted label: ` REVIEW ` on the tone's colour. */
function pill(ui: PaneUi, key: string, one: Pill) {
  const { Text } = ui

  return (
    <Text key={key} inverse bold {...tone(one.tone)}>
      {` ${one.text} `}
    </Text>
  )
}

/** `▰▰▰▱▱`: one run of cells per segment. */
function bar(ui: PaneUi, key: string, segments: { cells: number; tone: Tone }[]) {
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
function card(ui: PaneUi, key: string, width: number, title: RenderChildren, right: RenderChildren, lines: RenderChildren[], border?: Tone) {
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

function header(ui: PaneUi, state: BrowserState, view: PaneView, width: number, left: RenderChildren) {
  const { Box, Button, Text } = ui
  const read = state.tab === 'completed' ? state.completed : state.active
  const fresh = state.loading !== null ? `${state.loading}…` : read !== null ? `read ${readAgoOf(read.fetchedAt, view.nowMs)}` : ''

  return (
    <Box key="head" flexDirection="row" justifyContent="space-between" width={width}>
      <Box flexShrink={1} minWidth={0} overflow="hidden">
        {left}
      </Box>
      <Box flexShrink={0} flexDirection="row" gap={1}>
        {fresh === '' ? null : <Text dimColor>{fresh}</Text>}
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
  const drafts = (read?.rows ?? []).filter(one => one.isDraft).length

  const tabs = TABS.map(tab => {
    const count = tab === 'completed' && state.completed === null ? '' : ` ${rowsFor({ ...state, tab }).length}`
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

  let note: RenderChildren = null
  if (read?.error) note = <Text color="error">{read.error}</Text>
  else if (read === null) note = <Text dimColor>Reading pull requests…</Text>
  else if ((state.tab === 'mine' || state.tab === 'review') && state.me === null) {
    note = <Text color="warning">Your Azure DevOps user could not be read, so this tab is empty.</Text>
  } else if (rows.length === 0) note = <Text dimColor>{state.label === null ? 'No pull requests here.' : `No pull requests labelled ${state.label} here.`}</Text>

  return [
    header(ui, state, view, width, <Text bold>⎇ Pull requests</Text>),
    <Box key="tabs" flexDirection="row" flexWrap="wrap" columnGap={1} width={width} marginTop={1}>
      {tabs}
    </Box>,
    <Box key="filters" flexDirection="row" justifyContent="space-between" width={width}>
      <Box flexDirection="row" flexWrap="wrap" columnGap={1} flexShrink={1} minWidth={0} overflow="hidden">
        {chips}
      </Box>
      <Box flexShrink={0} marginLeft={1}>
        <Button key="prs:drafts" plain dimColor label={state.isDraftsHidden ? `Show drafts (${drafts})` : `Hide drafts (${drafts})`} onPress={noop} />
      </Box>
    </Box>,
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

/** `✓2 ⏸1 ◌1`: the votes by kind, then the open threads when a detail read counted them. */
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
  const meta = [row.author, ageOf(row.created, view.nowMs), ...row.labels].filter(one => one !== '').join(' · ')
  const label = pillOf(row, state.me, view.branch)
  const isMine = view.branch !== null && view.branch === row.source
  const border: Tone | undefined = isMine ? 'claude' : row.mergeStatus === 'conflicts' ? 'error' : undefined
  const isFaded = row.isDraft || row.status !== 'active'
  const right = marks(ui, row, state.openThreads[String(row.id)])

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
          {right.length === 0 ? null : (
            <Box flexShrink={0} marginLeft={1}>
              <Text>{right}</Text>
            </Box>
          )}
        </Box>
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
  const near = neighborsOf(state, id)
  const back = (
    <Box flexDirection="row" gap={2}>
      <Button key="prs:back" plain label="← Back" onPress={noop} />
      <Text bold color="suggestion">{`!${id}`}</Text>
      {near.at < 0 ? null : (
        <Box flexDirection="row" gap={1}>
          {near.prev === null ? <Text dimColor>‹</Text> : <Button key="prs:prev" plain label="‹" onPress={noop} />}
          <Text dimColor>{`${near.at + 1} of ${near.count}`}</Text>
          {near.next === null ? <Text dimColor>›</Text> : <Button key="prs:next" plain label="›" onPress={noop} />}
        </Box>
      )}
    </Box>
  )
  if (row === null) return [header(ui, state, view, width, back), <Text key="gone" dimColor>This pull request is not in the list any more.</Text>]

  const detail: PrDetail | null = state.detail?.id === id ? state.detail : null
  const inner = width - CARD_INSET
  const status = row.status !== 'active' ? row.status : row.isDraft ? 'draft' : 'active'
  const pills: RenderChildren[] = [pill(ui, 'status', STATUS_PILL[status] ?? { text: status.toUpperCase(), tone: 'dim' })]
  if (row.mergeStatus === 'conflicts') pills.push(pill(ui, 'conflicts', { text: 'CONFLICTS', tone: 'error' }))
  if (detail !== null && detail.error === null) pills.push(pill(ui, 'ci', ciPillOf(detail.policies)))

  const parts: RenderChildren[] = [
    header(ui, state, view, width, back),
    <Box key="title" flexDirection="column" width={width} marginTop={1}>
      {wrapLines(row.title, width).map((line, at) => (
        <Text key={`title:${at}`} bold>
          {line}
        </Text>
      ))}
    </Box>,
    <Text key="branches" dimColor wrap="truncate-end">
      {row.source} → {row.target}
    </Text>,
    <Box key="meta" flexDirection="row" flexWrap="wrap" columnGap={1} width={width}>
      {pills}
      <Text dimColor wrap="truncate-end">
        {[row.author, ageOf(row.created, view.nowMs), ...row.labels].filter(one => one !== '').join(' · ')}
      </Text>
    </Box>,
  ]
  if (detail === null) return [...parts, <Text key="reading" dimColor>Reading the pull request…</Text>]
  if (detail.error !== null) parts.push(<Text key="error" color="error">{detail.error}</Text>)

  const actions = actionsFor(detail, view.branch)
  parts.push(
    <Box key="actions" flexDirection="row" flexWrap="wrap" columnGap={1} width={width} marginTop={1}>
      {actions.map(one => (
        <Button key={`prs:act:${one.key}`} label={one.key === 'threads' && detail.openThreads > 0 ? `${one.label} ${detail.openThreads}` : one.label} onPress={noop} />
      ))}
    </Box>,
  )

  const checks = checksOf(detail)
  const hasError = checks.some(one => one.tone === 'error')
  parts.push(
    card(
      ui,
      'checks',
      width,
      'PRIIS checks',
      checks.length === 0 ? <Text color="success">✓ all clear</Text> : <Text color={hasError ? 'error' : 'warning'}>{`${checks.length} to fix`}</Text>,
      checks.flatMap((one, at) =>
        wrapLines(`${one.tone === 'error' ? '✗' : '⚠'} ${one.text}`, inner).map((line, part) => (
          <Text key={`check:${at}:${part}`} color={one.tone}>
            {part === 0 ? line : `  ${line}`}
          </Text>
        )),
      ),
      checks.length === 0 ? undefined : hasError ? 'error' : 'warning',
    ),
  )

  const policyBar = policyBarOf(detail.policies)
  parts.push(
    card(
      ui,
      'policies',
      width,
      `Policies & CI (${detail.policies.length})`,
      policyBar.total === 0 ? null : (
        <Text>
          {bar(ui, 'bar', barOf(policyBar.parts, policyBar.total, Math.min(BAR_CELLS, policyBar.total)))}
          <Text dimColor>{` ${policyBar.passed}/${policyBar.total}`}</Text>
        </Text>
      ),
      detail.policies.length === 0
        ? [<Text key="none" dimColor>No policies</Text>]
        : detail.policies.map((one, at) => {
            const mark = POLICY_MARK[one.status] ?? { glyph: '?', tone: 'dim' as const }

            return (
              <Text key={`policy:${at}`} wrap="truncate-end">
                <Text {...tone(mark.tone)}>{mark.glyph}</Text> {one.name}
                {one.isExpired ? <Text color="warning"> (older head)</Text> : null}
                {one.isBlocking ? <Text dimColor> · required</Text> : null}
              </Text>
            )
          }),
    ),
  )

  parts.push(
    card(
      ui,
      'reviewers',
      width,
      `Reviewers (${detail.reviewers.length})`,
      <Text>
        {detail.openThreads > 0 ? <Text color="warning">{`${detail.openThreads} open`}</Text> : <Text dimColor>0 open</Text>}
        <Text dimColor>{` · ${detail.resolvedThreads} resolved`}</Text>
      </Text>,
      detail.reviewers.length === 0
        ? [<Text key="none" dimColor>None</Text>]
        : detail.reviewers.map((one, at) => {
            const vote = VOTE[one.vote] ?? { glyph: '?', text: String(one.vote), tone: 'dim' as const }

            return (
              <Text key={`reviewer:${at}`} wrap="truncate-end">
                <Text inverse {...tone(vote.tone)}>{` ${vote.glyph} ${initialsOf(one.name)} `}</Text>
                {` ${one.name}${one.isRequired ? '*' : ''}: `}
                <Text {...tone(vote.tone)}>{vote.text}</Text>
              </Text>
            )
          }),
    ),
  )

  parts.push(
    card(
      ui,
      'work-items',
      width,
      `Work items (${detail.workItems.length})`,
      null,
      detail.workItems.length === 0
        ? [<Text key="none" color="warning">None linked</Text>]
        : detail.workItems.map(one => (
            <Text key={`wi:${one.id}`} wrap="truncate-end">
              <Text bold color="suggestion">{`#${one.id}`}</Text> <Text dimColor>{`${one.type} · ${one.state}`}</Text> {one.title}
            </Text>
          )),
    ),
  )

  const lines = wrapLines(detail.description, inner)
  const size = descriptionWindowOf()
  const top = Math.min(state.descriptionTop, Math.max(0, lines.length - size))
  const used = detail.description.length
  const budget: Tone = used > DESCRIPTION_CAP ? 'error' : used > DESCRIPTION_CAP * 0.8 ? 'warning' : 'success'
  parts.push(
    card(
      ui,
      'description',
      width,
      'Description',
      <Text>
        {bar(ui, 'budget', barOf([{ count: Math.min(used, DESCRIPTION_CAP), tone: budget }], DESCRIPTION_CAP, BAR_CELLS))}
        <Text color={used > DESCRIPTION_CAP ? 'error' : undefined} dimColor={used <= DESCRIPTION_CAP}>{` ${used}/${DESCRIPTION_CAP}`}</Text>
      </Text>,
      [
        ...(lines.length === 0
          ? [<Text key="empty" dimColor>No description</Text>]
          : lines.slice(top, top + size).map((line, at) => (
              <Text key={`d:${top + at}`} wrap="truncate-end">
                {line === '' ? ' ' : line}
              </Text>
            ))),
        lines.length > size ? (
          <Box key="description-nav" flexDirection="row" justifyContent="space-between">
            <Text dimColor>{`lines ${top + 1}–${Math.min(lines.length, top + size)} of ${lines.length}`}</Text>
            <Box flexDirection="row" gap={2} flexShrink={0}>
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
