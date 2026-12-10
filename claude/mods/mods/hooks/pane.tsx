import type { ElementTable, RenderChildren } from 'claude-code'

import type { Check, ModRow, ModsView, Source } from '../types'

/**
 * The /mods pane: mods grouped by whether they are loaded here and linked, one row each; pressing a row
 * opens it in place under the row. Pure drawing: register.ts reads the state and answers every press by
 * its key (`mods:…`), so the handlers here are no-ops. Layout: the build contract in
 * ~/.cache/agent-artifacts/.terminal/claude-opus-5.5-design-mods-pane.md.
 */

export type PaneUi = Pick<ElementTable<'terminal' | 'desktop'>, 'Box' | 'Text' | 'Button'>

const noop = () => undefined

/** The open mod's left guide; every body line starts with it. */
const GUIDE = '  │ '

const lengthOf = (text: string) => Array.from(text).length

/**
 * Cuts a row to the pane's width with `…`. The host ignores `wrap="truncate-end"` on a Text inside a
 * Button, so a long row would wrap onto a second line. Counts code points, not display cells.
 */
export function fitTo(text: string, width: number): string {
  const points = Array.from(text)

  return points.length <= width ? text : `${points.slice(0, Math.max(0, width - 1)).join('')}…`
}

/** Pads to a width in code points. */
const padTo = (text: string, width: number) => text + ' '.repeat(Math.max(0, width - lengthOf(text)))

/** Breaks text into lines of at most `width` code points at spaces, so each line can carry the guide. */
export function wrapWords(text: string, width: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(/\s+/).filter(one => one !== '')) {
    if (line === '') line = fitTo(word, width)
    else if (lengthOf(line) + 1 + lengthOf(word) <= width) line = `${line} ${word}`
    else {
      lines.push(line)
      line = fitTo(word, width)
    }
  }
  if (line !== '') lines.push(line)

  return lines
}

/** The source the link points at, if it is one of the mod's sources. */
export function linkedSource(row: ModRow): Source | null {
  const link = row.link

  return link.kind === 'link' ? (row.sources.find(one => one.dir === link.target) ?? null) : null
}

type LinkWord = { word: string; color: 'success' | 'warning' | 'error' | null }

/** What new sessions load, as the row's coloured word: MAIN, WT, OFF, ELSEWHERE or NOT A LINK. */
export function linkWordOf(row: ModRow): LinkWord {
  if (row.link.kind === 'none') return { word: 'OFF', color: null }
  if (row.link.kind === 'blocked') return { word: 'NOT A LINK', color: 'error' }
  const label = linkedSource(row)?.label ?? ''
  if (label === 'main') return { word: 'MAIN', color: 'success' }
  if (label.startsWith('wt ')) return { word: 'WT', color: 'warning' }

  return { word: 'ELSEWHERE', color: 'error' }
}

/** The source the open mod's buttons act on: the chosen one, else the linked one, else the first. */
export function sourceOf(view: ModsView, row: ModRow): Source | null {
  return row.sources.find(one => one.label === view.source) ?? linkedSource(row) ?? row.sources[0] ?? null
}

/** The key of a source toggle: by index, since a label holds spaces. */
export const sourceKeyOf = (index: number) => `mods:source:${index}`

export const rowKeyOf = (name: string) => `mods:open:${name}`

export const runKeyOf = (command: string) => `mods:run:${command}`

/** Loaded in this session. */
const isLoaded = (row: ModRow) => row.commands.length > 0

/** New sessions load it too: a link, or a real folder the pane leaves alone. */
const isKept = (row: ModRow) => row.link.kind !== 'none'

type Group = { key: string; title: string; note: string; rows: ModRow[]; isAlwaysShown: boolean }

/** The list's groups, in drawing order. */
export function groupsOf(rows: ModRow[]): Group[] {
  return [
    { key: 'loaded', title: 'Loaded here', note: '', rows: rows.filter(one => isLoaded(one) && isKept(one)), isAlwaysShown: true },
    { key: 'unlinked', title: 'Loaded here, not linked', note: 'gone in new sessions', rows: rows.filter(one => isLoaded(one) && !isKept(one)), isAlwaysShown: false },
    { key: 'pending', title: 'Linked, not loaded here', note: 'loads in new sessions', rows: rows.filter(one => !isLoaded(one) && isKept(one)), isAlwaysShown: false },
    { key: 'off', title: 'Off', note: '', rows: rows.filter(one => !isLoaded(one) && !isKept(one)), isAlwaysShown: true },
  ]
}

/** `✓ validate main: 0 errors, 1 warning`: the check's first line with its kind and source. */
export function checkLineOf(check: Check): string {
  if (check.state === 'running') return `${check.kind} ${check.source}: running…`
  const mark = check.state === 'pass' ? '✓' : '✗'
  const head = (check.lines[0] ?? '').replace(/^[✓✗] /, '').replace(/^(not )?valid: /, '')

  return `${mark} ${check.kind} ${check.source}: ${head}`
}

type Columns = { name: number; word: number; version: number }

export function drawPane(ui: PaneUi, view: ModsView, columns: number) {
  const { Box } = ui
  const width = Math.max(32, columns)

  return (
    <Box key="mods" flexDirection="column" width={width}>
      {drawList(ui, view, width)}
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
  const { Box, Text } = ui
  const rows = view.rows ?? []
  const cols: Columns = {
    name: Math.max(3, ...rows.map(one => lengthOf(one.name))),
    word: Math.max(4, ...rows.map(one => linkWordOf(one).word.length)),
    version: Math.max(3, ...rows.map(one => lengthOf(one.version))),
  }
  const linked = rows.filter(one => one.link.kind === 'link').length
  const loaded = rows.filter(isLoaded).length

  let note: RenderChildren = null
  if (view.error !== null) note = <Text color="error">{`✗ ${view.error}`}</Text>
  else if (view.rows === null) note = <Text dimColor>Reading the mods…</Text>
  else if (rows.length === 0) note = <Text dimColor>No mods in ~/.terminal/claude/mods or its worktrees.</Text>

  const hasRows = view.rows !== null && rows.length > 0
  let isFirst = true
  const groups = hasRows
    ? groupsOf(rows)
        .filter(group => group.isAlwaysShown || group.rows.length > 0)
        .map(group => (
          <Box key={`group:${group.key}`} flexDirection="column" width={width}>
            <Text>
              <Text bold>{group.title}</Text>
              <Text dimColor>{` · ${group.rows.length}${group.note === '' ? '' : `  ${group.note}`}`}</Text>
            </Text>
            {group.rows.map(one => {
              const isOpen = one.name === view.selected
              const drawn = [drawRow(ui, one, cols, width, isOpen, isFirst), isOpen ? drawOpen(ui, view, one, width) : null]
              isFirst = false

              return drawn
            })}
          </Box>
        ))
    : []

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
    hasRows ? (
      <Box key="colhead" marginTop={1}>
        <Text dimColor>{fitTo(`  ${padTo('MOD', cols.name)}  ${padTo('LINK', cols.word)}  ${padTo('VER', cols.version)}  DESCRIPTION`, width)}</Text>
      </Box>
    ) : null,
    ...groups,
    hasRows ? (
      <Box key="foot" marginTop={1}>
        <Text dimColor>A new link loads in new sessions only; removing a link also drops the mod from running sessions.</Text>
      </Box>
    ) : null,
  ]
}

/** One mod's row: marker, name, coloured link word, version, description cut to the width. */
function drawRow({ Button, Text }: PaneUi, row: ModRow, cols: Columns, width: number, isOpen: boolean, isFirst: boolean) {
  const { word, color } = linkWordOf(row)
  const name = `${padTo(fitTo(row.name, cols.name), cols.name)}  `
  const tail = `  ${padTo(row.version, cols.version)}  ${row.description}`
  const room = Math.max(0, width - 2 - lengthOf(name) - cols.word)

  return (
    <Button key={rowKeyOf(row.name)} plain onPress={noop} {...(isFirst ? { autoFocus: true as const } : {})}>
      <Text>
        <Text dimColor={!isOpen}>{isOpen ? '▾ ' : '› '}</Text>
        {name}
        <Text bold {...(color === null ? { dimColor: true } : { color })}>
          {padTo(word, cols.word)}
        </Text>
        {fitTo(tail, room)}
      </Text>
    </Button>
  )
}

/** A body line of the open mod: the guide, then its content. */
function guided({ Box, Text }: PaneUi, key: string, content: RenderChildren) {
  return (
    <Box key={key} flexDirection="row">
      <Text dimColor>{GUIDE}</Text>
      {content}
    </Box>
  )
}

/** The open mod, in place under its row: description, where it loads, sources, actions, check. */
function drawOpen(ui: PaneUi, view: ModsView, row: ModRow, width: number): RenderChildren {
  const { Box, Button, Text } = ui
  const inner = Math.max(16, width - GUIDE.length)
  const source = sourceOf(view, row)
  const linked = linkedSource(row)
  const isBlocked = row.link.kind === 'blocked'

  // Lit or not, a source stays a Button, so the focus stays on it after a press; the lit one is bold.
  const toggle = (key: string, label: string, isOn: boolean) =>
    isOn ? (
      <Button key={key} plain onPress={noop}>
        <Text bold>{`● ${label}`}</Text>
      </Button>
    ) : (
      <Button key={key} plain dimColor label={`○ ${label}`} onPress={noop} />
    )

  const lines: RenderChildren[] = wrapWords(row.description, inner).map((line, index) =>
    guided(ui, `mods:desc:${index}`, <Text>{line}</Text>),
  )
  lines.push(
    guided(
      ui,
      'mods:loaded',
      <Text dimColor={!isLoaded(row)}>{isLoaded(row) ? fitTo(`Loaded here: ${row.commands.map(one => `/${one}`).join(' ')}`, inner) : 'Not loaded in this session'}</Text>,
    ),
  )
  lines.push(
    guided(
      ui,
      'mods:sources',
      <Box flexDirection="row" columnGap={2} flexWrap="wrap" width={inner}>
        <Text dimColor>Source</Text>
        {row.sources.map((one, index) => toggle(sourceKeyOf(index), linked?.dir === one.dir ? `${one.label} (linked)` : one.label, source?.dir === one.dir))}
      </Box>,
    ),
  )

  if (view.confirm !== null && view.confirm.mod === row.name) {
    const label = wrapWords(view.confirm.label, Math.max(8, inner - 4))
    // The card is label lines + the Yes/Cancel line + two border lines tall; the guide matches it.
    const guide = Array.from({ length: label.length + 3 }, () => GUIDE).join('\n')
    lines.push(
      <Box key="confirm" flexDirection="row">
        <Text dimColor>{guide}</Text>
        <Box flexDirection="column" borderStyle="round" borderColor="warning" paddingX={1} width={inner}>
          {label.map((line, index) => (
            <Text key={`mods:ask:${index}`}>{line}</Text>
          ))}
          <Box flexDirection="row" columnGap={3}>
            <Button key="mods:yes" plain autoFocus onPress={noop}>
              <Text bold>Yes</Text>
            </Button>
            <Button key="mods:no" plain label="Cancel" onPress={noop} />
          </Box>
        </Box>
      </Box>,
    )
  } else {
    // One link key: switch when another source is chosen, else unlink a link, else link the source.
    let link: RenderChildren = null
    if (!isBlocked && source !== null && row.link.kind === 'link' && linked?.dir !== source.dir) {
      link = <Button key="mods:link" plain hotkey="l" label={`switch link to ${source.label}`} onPress={noop} />
    } else if (row.link.kind === 'link') {
      link = <Button key="mods:unlink" plain hotkey="l" label="unlink" onPress={noop} />
    } else if (!isBlocked && source !== null) {
      link = <Button key="mods:link" plain hotkey="l" label={`link ${source.label}`} onPress={noop} />
    }
    lines.push(
      guided(
        ui,
        'mods:actions',
        <Box flexDirection="row" columnGap={2} flexWrap="wrap" width={inner}>
          {link}
          {source === null ? null : <Button key="mods:validate" plain hotkey="v" label="validate" onPress={noop} />}
          {source === null ? null : <Button key="mods:test" plain hotkey="t" label="test" onPress={noop} />}
          {row.commands.map(command => (
            <Button key={runKeyOf(command)} plain label={`/${command}`} onPress={noop} />
          ))}
        </Box>,
      ),
    )
  }

  if (view.notice !== null) {
    lines.push(guided(ui, 'mods:notice', <Text color={view.notice.isError ? 'error' : 'success'}>{fitTo(view.notice.text, inner)}</Text>))
  }

  const check = view.check !== null && view.check.mod === row.name ? view.check : null
  if (check !== null) {
    const head = fitTo(checkLineOf(check), inner - 3)
    const style = check.state === 'running' ? { dimColor: true as const } : { color: check.state === 'pass' ? ('success' as const) : ('error' as const) }
    const more = check.state !== 'running' && check.lines.length > 1
    lines.push(
      guided(
        ui,
        'mods:checkline',
        more ? (
          <Button key="mods:check" plain onPress={noop}>
            <Text>
              <Text {...style}>{head}</Text>
              <Text dimColor>{view.isCheckOpen ? '  ▾' : '  ›'}</Text>
            </Text>
          </Button>
        ) : (
          <Text {...style}>{head}</Text>
        ),
      ),
    )
    if (more && view.isCheckOpen) {
      check.lines.slice(1).forEach((line, index) => {
        lines.push(guided(ui, `mods:line:${index}`, <Text>{fitTo(`  ${line}`, inner)}</Text>))
      })
    }
  }

  return lines
}
