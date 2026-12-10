import type { ElementTable, RenderChildren } from 'claude-code'

import type { ModRow, ModsView, Source } from '../types'

/**
 * The /mods pane: the list of mods, or one mod with its buttons. Pure drawing: register.ts reads the
 * state and answers every press by its key (`mods:…`), so the handlers here are no-ops.
 */

export type PaneUi = Pick<ElementTable<'terminal' | 'desktop'>, 'Box' | 'Text' | 'Button'>

const noop = () => undefined

/**
 * Cuts a row to the pane's width with `…`. The host ignores `wrap="truncate-end"` on a Text inside a
 * Button, so a long row would wrap onto a second line. Counts code points, not display cells.
 */
export function fitTo(text: string, width: number): string {
  const points = Array.from(text)

  return points.length <= width ? text : `${points.slice(0, Math.max(0, width - 1)).join('')}…`
}

/** The source the link points at, if it is one of the mod's sources. */
export function linkedSource(row: ModRow): Source | null {
  const link = row.link

  return link.kind === 'link' ? (row.sources.find(one => one.dir === link.target) ?? null) : null
}

/** `● main`, `● wt x`, `◐ elsewhere`, `○ off`, `✗ blocked`: what new sessions load. */
export function whereOf(row: ModRow): string {
  if (row.link.kind === 'none') return '○ off'
  if (row.link.kind === 'blocked') return '✗ not a link'
  const source = linkedSource(row)

  return source === null ? '◐ elsewhere' : `● ${source.label}`
}

/** The source the open mod's buttons act on: the chosen one, else the linked one, else the first. */
export function sourceOf(view: ModsView, row: ModRow): Source | null {
  return row.sources.find(one => one.label === view.source) ?? linkedSource(row) ?? row.sources[0] ?? null
}

/** The key of a source toggle: by index, since a label holds spaces. */
export const sourceKeyOf = (index: number) => `mods:source:${index}`

export const rowKeyOf = (name: string) => `mods:open:${name}`

export const runKeyOf = (command: string) => `mods:run:${command}`

export function drawPane(ui: PaneUi, view: ModsView, columns: number) {
  const { Box } = ui
  const width = Math.max(32, columns)
  const row = view.selected === null ? null : ((view.rows ?? []).find(one => one.name === view.selected) ?? null)

  return (
    <Box key="mods" flexDirection="column" width={width}>
      {row === null ? drawList(ui, view, width) : drawDetail(ui, view, row, width)}
      {drawCorner(ui)}
    </Box>
  )
}

/** ↻ and close, drawn top right but last in the tree, so the focus reaches them last. */
function drawCorner({ Box, Button }: PaneUi) {
  return (
    <Box key="corner" position="absolute" top={0} right={0} flexDirection="row" gap={1}>
      <Button key="mods:refresh" plain hotkey="r" label="↻" onPress={noop} />
      <Button key="mods:close" plain hotkey="q" label="close" onPress={noop} />
    </Box>
  )
}

function drawList(ui: PaneUi, view: ModsView, width: number): RenderChildren {
  const { Box, Button, Text } = ui
  const rows = view.rows ?? []
  const nameWidth = Math.max(4, ...rows.map(one => one.name.length))
  const whereWidth = Math.max(5, ...rows.map(one => whereOf(one).length))
  const linked = rows.filter(one => one.link.kind === 'link').length
  const loaded = rows.filter(one => one.commands.length > 0).length

  let note: RenderChildren = null
  if (view.error !== null) note = <Text color="error">{`✗ ${view.error}`}</Text>
  else if (view.rows === null) note = <Text dimColor>Reading the mods…</Text>
  else if (rows.length === 0) note = <Text dimColor>No mods in ~/.terminal/claude/mods or its worktrees.</Text>

  return [
    <Box key="head" flexDirection="row" gap={1}>
      <Text bold>▸ Mods</Text>
      {view.rows === null ? null : <Text dimColor>{`${rows.length} mods · ${linked} linked · ${loaded} loaded here`}</Text>}
    </Box>,
    note === null ? null : (
      <Box key="note" marginTop={1}>
        {note}
      </Box>
    ),
    <Box key="rows" flexDirection="column" width={width} marginTop={1}>
      {rows.map((one, index) => (
        <Button key={rowKeyOf(one.name)} plain onPress={noop} {...(index === 0 ? { autoFocus: true as const } : {})}>
          <Text>
            {fitTo(
              `${one.name.padEnd(nameWidth)}  ${whereOf(one).padEnd(whereWidth)}  ${one.commands.length > 0 ? 'loaded' : '      '}  ${one.version.padEnd(6)}  ${one.description}`,
              width,
            )}
          </Text>
        </Button>
      ))}
    </Box>,
    view.rows === null || rows.length === 0 ? null : (
      <Box key="foot" marginTop={1}>
        <Text dimColor>Link changes apply to new sessions; this one keeps the mods it started with.</Text>
      </Box>
    ),
  ]
}

function drawDetail(ui: PaneUi, view: ModsView, row: ModRow, width: number): RenderChildren {
  const { Box, Button, Text } = ui
  const short = (path: string) => (view.home !== '' && path.startsWith(`${view.home}/`) ? `~${path.slice(view.home.length)}` : path)
  const source = sourceOf(view, row)
  const linked = linkedSource(row)
  const linkPath = `~/.claude/skills/${row.name}`

  let link: string
  if (row.link.kind === 'none') link = `${linkPath}: no link, so new sessions do not load it`
  else if (row.link.kind === 'blocked') link = `${linkPath} is a real folder, not a link: the pane leaves it alone`
  else link = `${linkPath} → ${linked === null ? short(row.link.target) : linked.label}`

  // Lit or not, a source stays a Button, so the focus stays on it after a press; the lit one is bold.
  const toggle = (key: string, label: string, isOn: boolean) =>
    isOn ? (
      <Button key={key} plain onPress={noop}>
        <Text bold>{`● ${label}`}</Text>
      </Button>
    ) : (
      <Button key={key} plain dimColor label={`○ ${label}`} onPress={noop} />
    )

  const isBlocked = row.link.kind === 'blocked'
  const canLink = source !== null && !isBlocked && linked?.dir !== source.dir
  const actions: RenderChildren = view.confirm !== null && view.confirm.mod === row.name ? (
    <Box key="confirm" flexDirection="column" marginTop={1} borderStyle="round" borderColor="warning" paddingX={1}>
      <Text>{view.confirm.label}</Text>
      <Box flexDirection="row" columnGap={2} marginTop={1}>
        <Button key="mods:yes" plain autoFocus onPress={noop}>
          <Text bold color="warning">Yes</Text>
        </Button>
        <Button key="mods:no" plain label="Cancel" onPress={noop} />
      </Box>
    </Box>
  ) : (
    <Box key="actions" flexDirection="row" columnGap={2} marginTop={1} flexWrap="wrap">
      {canLink ? <Button key="mods:link" plain label={row.link.kind === 'link' ? `Switch link to ${source.label}` : `Link ${source.label}`} onPress={noop} /> : null}
      {row.link.kind === 'link' ? <Button key="mods:unlink" plain label="Unlink" onPress={noop} /> : null}
      {source === null ? null : <Button key="mods:validate" plain label="Validate" onPress={noop} />}
      {source === null ? null : <Button key="mods:test" plain label="Test" onPress={noop} />}
      {row.commands.map(command => (
        <Button key={runKeyOf(command)} plain label={`/${command}`} onPress={noop} />
      ))}
    </Box>
  )

  const check = view.check !== null && view.check.mod === row.name ? view.check : null

  return [
    <Box key="head" flexDirection="row" gap={1}>
      <Button key="mods:back" plain label="‹ back" onPress={noop} />
      <Text bold>{row.name}</Text>
      {row.version === '' ? null : <Text dimColor>{row.version}</Text>}
    </Box>,
    row.description === '' ? null : (
      <Box key="description" marginTop={1} width={width}>
        <Text>{row.description}</Text>
      </Box>
    ),
    <Box key="facts" flexDirection="column" marginTop={1}>
      <Text dimColor={row.commands.length === 0}>
        {row.commands.length > 0 ? `Loaded here: ${row.commands.map(one => `/${one}`).join(' ')}` : 'Not loaded in this session'}
      </Text>
      <Text {...(isBlocked ? { color: 'error' } : {})}>{fitTo(link, width)}</Text>
    </Box>,
    <Box key="sources" flexDirection="row" columnGap={2} marginTop={1} flexWrap="wrap">
      <Text dimColor>Source</Text>
      {row.sources.map((one, index) =>
        toggle(sourceKeyOf(index), linked?.dir === one.dir ? `${one.label} (linked)` : one.label, source?.dir === one.dir),
      )}
    </Box>,
    source === null ? null : (
      <Text key="dir" dimColor>
        {fitTo(short(source.dir), width)}
      </Text>
    ),
    actions,
    view.notice === null ? null : (
      <Box key="notice" marginTop={1}>
        <Text {...(view.notice.isError ? { color: 'error' } : { color: 'success' })}>{view.notice.text}</Text>
      </Box>
    ),
    check === null ? null : (
      <Box key="check" flexDirection="column" marginTop={1} width={width}>
        <Text bold {...(check.state === 'running' ? { dimColor: true } : { color: check.state === 'pass' ? 'success' : 'error' })}>
          {`${check.kind} ${check.source}${check.state === 'running' ? ': running…' : ''}`}
        </Text>
        {check.lines.map((line, index) => (
          <Text key={`mods:line:${index}`} wrap="truncate-end">
            {line}
          </Text>
        ))}
      </Box>
    ),
  ]
}
