import type { RenderChildren } from 'claude-code'

import type { BrowserState, DetailTab, PrCommit, PrDetail, PrRow, PrThread } from '../types'
import { DIFF_MAX_LINES } from './ado'
import {
  actionsFor,
  ageOf,
  barOf,
  checksOf,
  ciPillOf,
  DESCRIPTION_CAP,
  initialsOf,
  neighborsOf,
  type Pill,
  policyBarOf,
  type Tone,
  wrapLines,
} from './browse'
import { drawDetailForm } from './forms'
import { isOpenThread, WAITING_LABEL } from './priis'
import { bar, card, header, noop, type PaneUi, type PaneView, pill, tone, toggle } from './ui'
import { THREAD_STATUSES, VOTES } from './writes'

/**
 * One PR in the /prs pane: its header and write buttons, the prompt buttons,
 * and the Antigravity browser's tabs (Overview, Threads, Files, Commits).
 * Pure drawing; register.ts answers every key.
 */

/** A card's border and padding: one column of each on both sides. */
const CARD_INSET = 4
const BAR_CELLS = 10

const POLICY_MARK: Record<string, { glyph: string; tone: Tone }> = {
  approved: { glyph: '✓', tone: 'success' },
  rejected: { glyph: '✗', tone: 'error' },
  broken: { glyph: '✗', tone: 'error' },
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

const THREAD_STATUS_TONE: Record<string, Tone> = { active: 'warning', pending: 'warning', fixed: 'success', closed: 'dim', wontFix: 'dim', byDesign: 'dim' }

const DETAIL_TABS: DetailTab[] = ['overview', 'threads', 'files', 'commits']

/** The threads the Threads tab shows: by status, then without the kinds the prefs hide. */
export function shownThreadsOf(state: Pick<BrowserState, 'threadStatus' | 'prefs'>, threads: PrThread[]): PrThread[] {
  return threads.filter(one => {
    if (one.kind === 'system' && state.prefs.hideSystemThreads) return false
    if (one.kind === 'coverage' && state.prefs.hideCoverageBot) return false
    if (one.kind === 'ai' && state.prefs.hideAiThreads) return false
    if (state.threadStatus === 'open') return isOpenThread(one.status)
    if (state.threadStatus === 'resolved') return one.status !== '' && !isOpenThread(one.status)

    return true
  })
}

export function drawDetail(ui: PaneUi, state: BrowserState, view: PaneView, width: number): RenderChildren {
  const { Box, Button, Link, Select, Text } = ui
  const id = state.selected ?? 0
  const row: PrRow | PrDetail | null =
    state.detail?.id === id
      ? state.detail
      : (state.active?.rows.find(one => one.id === id) ??
        state.completed?.rows.find(one => one.id === id) ??
        state.abandoned?.rows.find(one => one.id === id) ??
        null)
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
  const top = header(ui, state, view, width, back)
  if (row === null) return [top, <Text key="gone" dimColor>This pull request is not in the list any more.</Text>]

  const detail: PrDetail | null = state.detail?.id === id ? state.detail : null
  const status = row.status !== 'active' ? row.status : row.isDraft ? 'draft' : 'active'
  const pills: RenderChildren[] = [pill(ui, 'status', STATUS_PILL[status] ?? { text: status.toUpperCase(), tone: 'dim' })]
  if (row.mergeStatus === 'conflicts') pills.push(pill(ui, 'conflicts', { text: 'CONFLICTS', tone: 'error' }))
  if (detail !== null && detail.error === null) pills.push(pill(ui, 'ci', ciPillOf(detail.policies)))
  if (detail !== null && detail.autoCompleteBy !== '') pills.push(pill(ui, 'auto', { text: 'AUTO-COMPLETE', tone: 'suggestion' }))
  const isCheckedOut = view.branch !== null && view.branch === row.source

  const parts: RenderChildren[] = [
    top,
    <Box key="title" flexDirection="row" justifyContent="space-between" width={width} marginTop={1}>
      <Box flexDirection="column" flexShrink={1} minWidth={0}>
        {wrapLines(row.title, width - 3).map((line, at) => (
          <Text key={`title:${at}`} bold>
            {line}
          </Text>
        ))}
      </Box>
      {detail === null || row.status !== 'active' ? null : <Button key="prs:edit-title" plain dimColor label="✎" onPress={noop} />}
    </Box>,
    <Box key="branches" flexDirection="row" columnGap={1} width={width}>
      <Box flexShrink={1} minWidth={0}>
        <Text dimColor wrap="truncate-end">
          {row.source} → {row.target}
        </Text>
      </Box>
      {isCheckedOut ? <Text color="success">checked out</Text> : <Button key="prs:switch" plain dimColor label="Switch cmd" onPress={noop} />}
    </Box>,
    <Box key="meta" flexDirection="row" flexWrap="wrap" columnGap={1} width={width}>
      {pills}
      <Text dimColor wrap="truncate-end">
        {[row.author, ageOf(row.created, view.nowMs), ...row.labels].filter(one => one !== '').join(' · ')}
      </Text>
    </Box>,
  ]
  if (detail === null) return [...parts, <Text key="reading" dimColor>Reading the pull request…</Text>]
  if (detail.error !== null) parts.push(<Text key="error" color="error">{detail.error}</Text>)

  parts.push(drawDetailForm(ui, state, width))

  // The Antigravity browser's action row: only an active PR takes votes and state changes.
  if (detail.status === 'active') {
    const myVote = detail.reviewers.find(one => one.id === state.me)?.vote ?? 0
    const isWaiting = detail.labels.includes(WAITING_LABEL)
    parts.push(
      <Box key="writes" flexDirection="row" flexWrap="wrap" columnGap={1} width={width} marginTop={1}>
        <Select key="prs:vote" label="Vote" value={String(myVote)} options={VOTES.map(one => ({ label: one.label, value: String(one.value) }))} onSelect={noop} />
        <Button key="prs:draft" label={detail.isDraft ? 'Publish' : 'Mark as draft'} onPress={noop} />
        {toggle(ui, 'prs:waiting', WAITING_LABEL, isWaiting)}
        <Button key="prs:labels" label="Labels…" onPress={noop} />
        <Button key="prs:autocomplete" label={detail.autoCompleteBy === '' ? 'Set auto-complete' : `Clear auto-complete (${detail.autoCompleteBy})`} onPress={noop} />
        <Button key="prs:complete" label="Complete…" onPress={noop} />
        <Button key="prs:abandon" label="Abandon…" onPress={noop} />
      </Box>,
    )
  } else if (detail.status === 'abandoned') {
    parts.push(
      <Box key="writes" flexDirection="row" width={width} marginTop={1}>
        <Button key="prs:reactivate" label="Reactivate…" onPress={noop} />
      </Box>,
    )
  }

  parts.push(
    <Box key="actions" flexDirection="row" flexWrap="wrap" columnGap={1} width={width} marginTop={1}>
      {actionsFor(detail, view.branch).map(one => (
        <Button key={`prs:act:${one.key}`} plain label={`▸ ${one.label}`} onPress={noop} />
      ))}
      <Button key="prs:copy-context" plain dimColor label="Copy context" onPress={noop} />
      <Link key="ado" label="Open in ADO ↗" href={detail.url} />
    </Box>,
  )

  const extra = state.extra?.id === id ? state.extra : null
  const openThreads = extra?.threads?.filter(one => one.kind === 'human' && isOpenThread(one.status)).length ?? detail.openThreads
  const countOf: Record<DetailTab, string> = {
    overview: '',
    threads: extra?.threads ? ` (${openThreads > 0 ? `${openThreads} open` : extra.threads.filter(one => one.kind !== 'system').length})` : '',
    files: extra?.files ? ` (${extra.files.length})` : '',
    commits: extra?.commits ? ` (${extra.commits.length})` : '',
  }
  parts.push(
    <Box key="tabs" flexDirection="row" columnGap={1} width={width} marginTop={1}>
      {DETAIL_TABS.map(tab => {
        const label = ` ${tab.charAt(0).toUpperCase()}${tab.slice(1)}${countOf[tab]} `

        return tab === state.detailTab ? (
          <Text key={`prs:detail-tab:${tab}`} inverse bold>
            {label}
          </Text>
        ) : (
          <Button key={`prs:detail-tab:${tab}`} plain dimColor label={label} onPress={noop} />
        )
      })}
    </Box>,
  )
  if (extra?.error) parts.push(<Text key="extra-error" color="error">{extra.error}</Text>)

  if (state.detailTab === 'threads') parts.push(...drawThreads(ui, state, extra?.threads ?? null, width))
  else if (state.detailTab === 'files') parts.push(...drawFiles(ui, state, extra, width))
  else if (state.detailTab === 'commits') parts.push(...drawCommits(ui, state, extra?.commits ?? null, view, width))
  else parts.push(...drawOverview(ui, state, detail, width))

  return parts
}

function drawOverview(ui: PaneUi, state: BrowserState, detail: PrDetail, width: number): RenderChildren[] {
  const { Box, Button, Markdown, Text } = ui
  const inner = width - CARD_INSET
  const paths = state.extra?.id === detail.id && state.extra.files !== null ? state.extra.files.map(one => one.path) : null
  const checks = checksOf(detail, paths)
  const hasError = checks.some(one => one.tone === 'error')
  const parts: RenderChildren[] = [
    card(
      ui,
      'checks',
      width,
      'PRIIS checks',
      checks.length === 0 ? <Text color="success">✓ all clear</Text> : <Text color={hasError ? 'error' : 'warning'}>{`${checks.length} to fix`}</Text>,
      checks.flatMap((one, at) => [
        ...wrapLines(`${one.tone === 'error' ? '✗' : '⚠'} ${one.text}`, inner - (one.fix ? 6 : 0)).map((line, part) => (
          <Box key={`check:${at}:${part}`} flexDirection="row" justifyContent="space-between">
            <Text color={one.tone}>{part === 0 ? line : `  ${line}`}</Text>
            {part === 0 && one.fix && detail.status === 'active' ? <Button key={`prs:fix:${at}`} plain label="Fix" onPress={noop} /> : null}
          </Box>
        )),
      ]),
      checks.length === 0 ? undefined : hasError ? 'error' : 'warning',
    ),
  ]

  const policyBar = policyBarOf(detail.policies)
  const hasFailed = detail.policies.some(one => one.status === 'rejected' || one.status === 'broken')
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
        ? [<Text key="none" dimColor>No policy evaluations (a draft gets no CI until it is published or a build is queued)</Text>]
        : detail.policies.flatMap((one, at) => {
            const mark = POLICY_MARK[one.status] ?? { glyph: '?', tone: 'dim' as const }
            const isFailed = one.status === 'rejected' || one.status === 'broken'
            const failure = one.buildId === null ? undefined : state.failures[String(one.buildId)]
            const lines: RenderChildren[] = [
              <Box key={`policy:${at}`} flexDirection="row" justifyContent="space-between">
                <Box flexShrink={1} minWidth={0}>
                  <Text wrap="truncate-end">
                    <Text {...tone(mark.tone)}>{mark.glyph}</Text> {one.name}
                    {one.isExpired ? <Text color="warning"> (older head)</Text> : null}
                    {one.isBlocking ? <Text dimColor> · required</Text> : null}
                  </Text>
                </Box>
                <Box flexShrink={0} flexDirection="row" columnGap={1}>
                  {isFailed && one.buildId !== null ? <Button key={`prs:logs:${at}`} plain dimColor label={failure ? 'Hide logs' : 'Logs'} onPress={noop} /> : null}
                  {one.evaluationId !== '' && one.buildId !== null && (isFailed || one.isExpired) ? (
                    <Button key={`prs:requeue:${at}`} plain dimColor label="Re-queue" onPress={noop} />
                  ) : null}
                </Box>
              </Box>,
            ]
            if (failure !== undefined) {
              if (failure.error !== null) lines.push(<Text key={`failure:${at}`} color="error">{failure.error}</Text>)
              else if (failure.steps.length === 0) lines.push(<Text key={`failure:${at}`} dimColor>{`No failed step logs for build ${failure.buildId}`}</Text>)
              for (const [step, one] of failure.steps.entries()) {
                lines.push(<Text key={`step:${at}:${step}`} color="error">{`  ${one.name} (${one.result})`}</Text>)
                for (const [issue, text] of one.issues.entries()) {
                  lines.push(<Text key={`issue:${at}:${step}:${issue}`} color="warning" wrap="truncate-end">{`    ${text}`}</Text>)
                }
                for (const [line, text] of one.logTail.entries()) {
                  lines.push(<Text key={`log:${at}:${step}:${line}`} dimColor wrap="truncate-end">{`    ${text}`}</Text>)
                }
              }
            }

            return lines
          }),
      hasFailed ? 'error' : undefined,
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
        ? [<Text key="none" dimColor>No reviewers assigned</Text>]
        : detail.reviewers.map((one, at) => {
            const vote = VOTE[one.vote] ?? { glyph: '?', text: String(one.vote), tone: 'dim' as const }

            return (
              <Text key={`reviewer:${at}`} wrap="truncate-end">
                <Text inverse bold {...tone(vote.tone)}>{` ${initialsOf(one.name)} `}</Text>
                {` ${one.name}${one.isRequired ? '*' : ''}  `}
                <Text {...tone(vote.tone)}>{`${vote.glyph} ${vote.text}`}</Text>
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
      <Button key="prs:work-items" plain label="Link / Create task" onPress={noop} />,
      detail.workItems.length === 0
        ? [<Text key="none" color="warning">None linked</Text>]
        : detail.workItems.map(one => (
            <Box key={`wi:${one.id}`} flexDirection="row" justifyContent="space-between">
              <Box flexShrink={1} minWidth={0}>
                <Text wrap="truncate-end">
                  <Text bold color="suggestion">{`#${one.id}`}</Text> <Text dimColor>{`${one.type} · ${one.state}`}</Text> {one.title}
                </Text>
              </Box>
              <Button
                key={`prs:wi-state:${one.id}`}
                plain
                dimColor
                label={one.state === 'Pull Request' ? 'Set Active' : 'Set Pull Request'}
                onPress={noop}
              />
            </Box>
          )),
    ),
  )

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
      // The whole description, as Markdown: the pane scrolls it with the rest of the detail.
      [
        detail.description.trim() === '' ? (
          <Text key="empty" dimColor>No description</Text>
        ) : (
          <Markdown key="description-md" text={detail.description} />
        ),
        detail.status === 'active' ? (
          <Box key="edit" flexDirection="row" justifyContent="flex-end">
            <Button key="prs:edit-description" plain dimColor label="✎ Edit" onPress={noop} />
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

function drawThreads(ui: PaneUi, state: BrowserState, threads: PrThread[] | null, width: number): RenderChildren[] {
  const { Box, Button, Markdown, Select, Text } = ui
  if (threads === null) return [<Text key="threads-reading" dimColor>Reading threads…</Text>]
  const shown = shownThreadsOf(state, threads)
  const ai = threads.filter(one => one.kind === 'ai').length
  const parts: RenderChildren[] = [
    <Box key="thread-tools" flexDirection="row" flexWrap="wrap" columnGap={1} width={width}>
      {toggle(ui, 'prs:thread-status:all', 'All', state.threadStatus === 'all')}
      {toggle(ui, 'prs:thread-status:open', 'Active / Pending', state.threadStatus === 'open')}
      {toggle(ui, 'prs:thread-status:resolved', 'Resolved', state.threadStatus === 'resolved')}
      {toggle(ui, 'prs:pref:hideAiThreads', `Hide AI (${ai})`, state.prefs.hideAiThreads)}
      {toggle(ui, 'prs:pref:hideCoverageBot', 'Hide coverage', state.prefs.hideCoverageBot)}
      {toggle(ui, 'prs:pref:hideSystemThreads', 'Hide system', state.prefs.hideSystemThreads)}
      <Button key="prs:expand-all" plain dimColor label={state.expanded.length > 0 ? 'Collapse all' : 'Expand all'} onPress={noop} />
      <Button key="prs:new-thread" plain label="+ Comment" onPress={noop} />
    </Box>,
  ]
  if (shown.length === 0) parts.push(<Text key="no-threads" dimColor>No threads match the current filters.</Text>)

  for (const thread of shown) {
    const isExpanded = state.expanded.includes(thread.id)
    const first = thread.comments[0]
    const replies = thread.comments.slice(1)
    const where = thread.path === '' ? 'General' : `${thread.path}${thread.line === null ? '' : `:${thread.line}`}`
    const lines: RenderChildren[] = []
    if (first !== undefined) {
      lines.push(
        <Text key={`by:${thread.id}`} dimColor>{`${first.author} · ${first.published.slice(0, 10)}`}</Text>,
        <Markdown key={`first:${thread.id}`} text={first.content} />,
      )
    }
    if (replies.length > 0) {
      if (isExpanded) {
        for (const reply of replies) {
          lines.push(
            <Text key={`by:${thread.id}:${reply.id}`} dimColor>{`↳ ${reply.author} · ${reply.published.slice(0, 10)}`}</Text>,
            <Markdown key={`reply:${thread.id}:${reply.id}`} text={reply.content} />,
          )
        }
      }
      lines.push(
        <Button key={`prs:expand:${thread.id}`} plain dimColor label={isExpanded ? '▴ Hide replies' : `▾ ${replies.length} repl${replies.length === 1 ? 'y' : 'ies'}`} onPress={noop} />,
      )
    }
    if (thread.kind !== 'system') {
      lines.push(
        <Box key={`thread-writes:${thread.id}`} flexDirection="row" columnGap={1}>
          {thread.status === '' ? null : (
            <Select
              key={`prs:thread-set:${thread.id}`}
              label="Status"
              value={thread.status}
              options={THREAD_STATUSES.map(one => ({ label: one.label, value: one.value }))}
              onSelect={noop}
            />
          )}
          <Button key={`prs:reply:${thread.id}`} plain label="Reply" onPress={noop} />
          {thread.path === '' ? null : <Button key={`prs:goto-file:${thread.id}`} plain dimColor label="Show file" onPress={noop} />}
        </Box>,
      )
    }
    const kind = thread.kind === 'ai' ? ' AI review' : thread.kind === 'coverage' ? ' coverage' : thread.kind === 'system' ? ' system' : ''
    parts.push(
      card(
        ui,
        `thread:${thread.id}`,
        width,
        `#${thread.id}${kind} · ${where}`,
        thread.status === '' ? null : <Text {...tone(THREAD_STATUS_TONE[thread.status])}>{thread.status}</Text>,
        lines,
        isOpenThread(thread.status) ? 'warning' : undefined,
      ),
    )
  }

  return parts
}

const CHANGE_MARK: Record<string, { glyph: string; tone: Tone }> = {
  add: { glyph: 'A', tone: 'success' },
  edit: { glyph: 'M', tone: 'warning' },
  delete: { glyph: 'D', tone: 'error' },
  rename: { glyph: 'R', tone: 'suggestion' },
  other: { glyph: '?', tone: 'dim' },
}

function drawFiles(ui: PaneUi, state: BrowserState, extra: BrowserState['extra'], width: number): RenderChildren[] {
  const { Box, Button, Text } = ui
  if (extra === null || extra.files === null) return [<Text key="files-reading" dimColor>Reading the changed files…</Text>]
  const threadsByPath = new Map<string, number>()
  for (const one of extra.threads ?? []) if (one.path !== '' && one.kind !== 'system') threadsByPath.set(one.path, (threadsByPath.get(one.path) ?? 0) + 1)
  const parts: RenderChildren[] = [
    card(
      ui,
      'files',
      width,
      `Changed files (${extra.files.length})`,
      <Text dimColor>{`+${extra.files.reduce((sum, one) => sum + one.added, 0)} −${extra.files.reduce((sum, one) => sum + one.deleted, 0)}`}</Text>,
      extra.files.length === 0
        ? [<Text key="none" dimColor>No changed files</Text>]
        : extra.files.map((one, at) => {
            const mark = CHANGE_MARK[one.change] ?? { glyph: '?', tone: 'dim' as const }
            const threads = threadsByPath.get(one.path) ?? 0
            const isOn = state.file === one.path

            return (
              <Box key={`file:${at}`} flexDirection="row" justifyContent="space-between">
                <Box flexShrink={1} minWidth={0} overflow="hidden">
                  <Button key={`prs:file:${at}`} plain onPress={noop}>
                    <Text wrap="truncate-start" inverse={isOn}>
                      <Text {...tone(mark.tone)}>{mark.glyph}</Text> {one.path.replace(/^\//, '')}
                    </Text>
                  </Button>
                </Box>
                <Box flexShrink={0} marginLeft={1}>
                  <Text>
                    {threads > 0 ? <Text color="warning">{`💬${threads} `}</Text> : null}
                    <Text color="success">{`+${one.added}`}</Text> <Text color="error">{`−${one.deleted}`}</Text>
                  </Text>
                </Box>
              </Box>
            )
          }),
    ),
  ]

  const diff = state.diff
  if (state.file === null || diff === null || diff.path !== state.file) return parts
  const lines: RenderChildren[] = []
  if (diff.error !== null) lines.push(<Text key="diff-error" color="error">{diff.error}</Text>)
  else if (diff.lines === null) lines.push(<Text key="diff-reading" dimColor>Reading the diff…</Text>)
  else if (diff.lines.length === 0) lines.push(<Text key="diff-none" dimColor>No textual diff (binary, or only a rename).</Text>)
  else {
    const anchored = new Map<number, PrThread[]>()
    for (const one of extra.threads ?? []) {
      if (one.path !== state.file || one.line === null || one.kind === 'system') continue
      anchored.set(one.line, [...(anchored.get(one.line) ?? []), one])
    }
    const pad = String(Math.max(...diff.lines.map(one => one.right ?? one.left ?? 0))).length
    for (const [at, one] of diff.lines.slice(0, DIFF_MAX_LINES).entries()) {
      const number = one.kind === '@' ? '' : String(one.right ?? one.left ?? '').padStart(pad)
      const color: Tone | undefined = one.kind === '+' ? 'success' : one.kind === '-' ? 'error' : one.kind === '@' ? 'suggestion' : undefined
      lines.push(
        <Text key={`d:${at}`} wrap="truncate-end" {...tone(color)}>
          {one.kind === '@' ? one.text : `${number} ${one.kind}${one.text}`}
        </Text>,
      )
      for (const thread of one.kind !== '-' && one.right !== null ? (anchored.get(one.right) ?? []) : []) {
        lines.push(
          <Text key={`t:${at}:${thread.id}`} color="warning" wrap="truncate-end">
            {`${' '.repeat(pad)}   💬 #${thread.id} ${thread.status} · ${thread.comments[0]?.author ?? ''}: ${(thread.comments[0]?.content ?? '').replace(/\s+/g, ' ')}`}
          </Text>,
        )
      }
    }
    if (diff.lines.length > DIFF_MAX_LINES) lines.push(<Text key="diff-more" color="warning">{`… ${diff.lines.length - DIFF_MAX_LINES} more lines not drawn`}</Text>)
  }
  parts.push(
    card(
      ui,
      'diff',
      width,
      state.file.replace(/^\//, ''),
      <Button key="prs:comment-file" plain label="+ Comment" onPress={noop} />,
      lines,
    ),
  )

  return parts
}

function drawCommits(ui: PaneUi, _state: BrowserState, commits: PrCommit[] | null, view: PaneView, width: number): RenderChildren[] {
  const { Box, Button, Text } = ui
  if (commits === null) return [<Text key="commits-reading" dimColor>Reading commits…</Text>]
  if (commits.length === 0) return [<Text key="no-commits" dimColor>No commits listed on this pull request.</Text>]

  return [
    card(
      ui,
      'commits',
      width,
      `Commits (${commits.length})`,
      null,
      commits.map((one, at) => (
        <Box key={`commit:${at}`} flexDirection="column">
          <Box flexDirection="row" columnGap={1}>
            <Button key={`prs:copy-sha:${at}`} plain label={one.id.slice(0, 7)} onPress={noop} />
            <Box flexShrink={1} minWidth={0}>
              <Text wrap="truncate-end">{one.subject}</Text>
            </Box>
          </Box>
          <Text dimColor>{`        ${one.author} · ${ageOf(one.date, view.nowMs)}`}</Text>
        </Box>
      )),
    ),
  ]
}
