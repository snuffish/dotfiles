import type { ElementTable, RenderChildren } from 'claude-code'

import type { BuildState, PrReport } from '../types'
import type { NextStep, Tone } from './status'

/**
 * The band above the prompt: one summary row with the Next button and, when
 * expanded, the PR's details above it. Pure drawing: register.ts reads the
 * state, resolves the surface's elements and hands over the callbacks.
 */

export type BandUi = Pick<ElementTable<'terminal' | 'desktop'>, 'Box' | 'Text' | 'Button'>

export type BandView = { isOpen: boolean; surface: 'terminal' | 'desktop'; bodyColumns: number; nowMs: number }

export type BandActions = { toggle: () => void; fill: (text: string) => void; refresh: () => void }

const CI_MARK: Record<BuildState, { glyph: string; color?: Tone; dim?: boolean }> = {
  passed: { glyph: 'CI ✓', color: 'success' },
  failed: { glyph: 'CI ✗', color: 'error' },
  running: { glyph: 'CI ⟳', color: 'warning' },
  stale: { glyph: 'CI old', color: 'warning' },
  none: { glyph: 'no CI', dim: true },
}

const BUILD_MARK: Record<string, string> = {
  approved: '✓',
  rejected: '✗',
  running: '⟳',
  queued: '…',
  notApplicable: '–',
}

const VOTE: Record<number, string> = { 10: 'approved', 5: 'approved w/ suggestions', 0: 'no vote', [-5]: 'waiting', [-10]: 'rejected' }

/** Columns the terminal keeps for its own collapse mark at the band's right edge; the desktop draws none. */
const BAND_CHROME = 4
const PADDING = 1

const ago = (nowMs: number, thenMs: number) => {
  const seconds = Math.max(0, Math.round((nowMs - thenMs) / 1000))

  return seconds < 60 ? `${seconds}s ago` : `${Math.round(seconds / 60)}m ago`
}

export function drawBand(ui: BandUi, r: PrReport, next: NextStep | null, view: BandView, actions: BandActions) {
  const { Box, Button, Text } = ui
  const { local, remote } = r
  const pr = remote?.pr ?? null
  const chrome = view.surface === 'terminal' ? BAND_CHROME : 0

  const sep = <Text dimColor> · </Text>
  const parts: RenderChildren[] = []
  if (pr) {
    parts.push(
      <Text bold>!{pr.id}</Text>,
      pr.status !== 'active' ? (
        <Text color="warning"> {pr.status}</Text>
      ) : pr.isDraft ? (
        <Text dimColor> draft</Text>
      ) : null,
    )
    const ci = CI_MARK[remote?.ci ?? 'none']
    parts.push(sep, ci.dim ? <Text dimColor>{ci.glyph}</Text> : <Text color={ci.color}>{ci.glyph}</Text>)
    if ((remote?.openThreads ?? 0) > 0) parts.push(sep, <Text color="warning">{remote?.openThreads} open</Text>)
    const items = remote?.workItems ?? []
    parts.push(sep, items.length > 0 ? <Text dimColor>#{items.map(one => one.id).join(' #')}</Text> : <Text color="warning">no WI</Text>)
  } else if (remote?.error) {
    parts.push(<Text color="error">{remote.error}</Text>)
  } else if (remote) {
    parts.push(<Text dimColor>no PR</Text>)
  } else {
    parts.push(<Text dimColor>PR …</Text>)
  }
  if (local.dirty > 0) parts.push(sep, <Text color="warning">✎{local.dirty}</Text>)
  if ((local.ahead ?? 0) > 0) parts.push(sep, <Text color="warning">↑{local.ahead}</Text>)
  if (local.behindMain > 0) parts.push(sep, <Text dimColor>↓{local.behindMain} main</Text>)

  const summary = (
    <Box flexDirection="row" justifyContent="space-between">
      <Box flexShrink={1} minWidth={0} overflow="hidden">
        <Button key="toggle" plain label={view.isOpen ? '▾' : '▴'} onPress={actions.toggle} />
        <Text wrap="truncate"> {parts}</Text>
      </Box>
      {next && (
        <Box flexShrink={0} marginLeft={2} flexDirection="row">
          <Text color={next.tone} wrap="truncate">
            {next.reason}{' '}
          </Text>
          {next.prompt !== undefined ? (
            <Button key="next" label={`Next: ${next.label}`} onPress={() => actions.fill(next.prompt ?? '')} />
          ) : (
            <Text bold color={next.tone}>
              {next.label}
            </Text>
          )}
        </Box>
      )}
    </Box>
  )
  const frame = (children: RenderChildren) => (
    <Box key="pull-requests" flexDirection="column" paddingLeft={PADDING} paddingRight={PADDING + chrome}>
      {children}
    </Box>
  )
  if (!view.isOpen) return frame(summary)

  const line = (label: string, value: RenderChildren) => (
    <Box flexDirection="row">
      <Box width={12} flexShrink={0}>
        <Text dimColor>{label}</Text>
      </Box>
      <Box flexShrink={1} minWidth={0} overflow="hidden">
        <Text wrap="truncate">{value}</Text>
      </Box>
    </Box>
  )
  const details: RenderChildren[] = []
  if (pr) {
    details.push(
      <Text bold wrap="truncate">
        !{pr.id} {pr.title} → {pr.target}
      </Text>,
      line('state', `${pr.status}${pr.isDraft ? ', draft' : ''} · merge ${pr.mergeStatus || '?'} · description ${pr.descriptionLength}/4000`),
      line(
        'CI',
        remote && remote.builds.length > 0
          ? remote.builds.map(one => `${one.name} ${BUILD_MARK[one.status] ?? one.status}${one.isExpired ? ' (old)' : ''}`).join(' · ')
          : 'no build policy ran',
      ),
      line('threads', `${remote?.openThreads ?? 0} open · ${remote?.resolvedThreads ?? 0} resolved`),
      line(
        'reviewers',
        pr.reviewers.length > 0
          ? pr.reviewers.map(one => `${one.name}${one.isRequired ? '*' : ''} (${VOTE[one.vote] ?? one.vote})`).join(' · ')
          : 'none',
      ),
      line(
        'work items',
        remote && remote.workItems.length > 0
          ? remote.workItems.map(one => `#${one.id} ${one.type} ${one.state}`).join(' · ') +
              (pr.hasResolvedLine ? '' : ' · no "Resolved: #" line')
          : 'none linked',
      ),
    )
  }
  const upstream = local.upstream ?? 'none'
  const ownUpstream = local.upstream === null || local.upstream === `origin/${local.branch}`
  details.push(
    line(
      'branch',
      [
        `${local.branch ?? 'detached'} · ${local.commits} commits`,
        `${local.dirty} uncommitted`,
        `${local.ahead ?? '?'} unpushed`,
        `${local.behindMain} behind main`,
      ].join(' · '),
    ),
    line('upstream', ownUpstream ? upstream : <Text color="warning">{upstream}: not this branch's own</Text>),
  )
  if (next) details.push(line('next', `${next.label}: ${next.reason}`))
  details.push(
    <Box flexDirection="row" justifyContent="space-between">
      <Text dimColor>{remote ? `az read ${ago(view.nowMs, remote.fetchedAt)}` : 'az read pending'}</Text>
      <Button key="refresh" plain label="↻ refresh" onPress={actions.refresh} />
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
