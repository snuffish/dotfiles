import type { EngineInterface, On } from 'claude-code'

import type { CheckKind, ModsView } from '../types'
import { drawPane, linkedSource, rowKeyOf, sourceOf } from './pane'
import { homeOf, isModName, runCheck, scan, setLink, shortOf } from './scan'

const PANE = 'mods'
const VIEW = { plugin: 'mods', key: 'view' } as const

const EMPTY: ModsView = {
  rows: null,
  error: null,
  selected: null,
  source: null,
  confirm: null,
  check: null,
  isCheckOpen: false,
  notice: null,
  readAt: 0,
  home: '',
}

let paneId = PANE
let isScanning = false
let isChecking = false

async function viewOf($: EngineInterface): Promise<ModsView> {
  return ((await $.state.get(VIEW)).value ?? EMPTY) as ModsView
}

/** Read, merge, write: every change to the pane's state goes through here. */
async function patch($: EngineInterface, change: (held: ModsView) => Partial<ModsView>) {
  const held = await viewOf($)
  await $.state.set(VIEW, { ...held, ...change(held) })
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Scans once at a time; a failure shows in the pane until the next scan. */
async function refresh($: EngineInterface) {
  if (isScanning) return
  isScanning = true
  try {
    const got = await scan($)
    const now = await $.clock.now()
    await patch($, () => (got.error === null ? { rows: got.value, error: null, readAt: now } : { error: got.error, readAt: now }))
  } finally {
    isScanning = false
  }
}

/** Moves the focus to a button of the new view; the pressed one may have left the drawing. */
async function focusOn($: EngineInterface, key: string) {
  try {
    await $.ui.focus({ requestId: PANE, key })
  } catch {
    // A key the drawing lacks leaves the focus where it is.
  }
}

/** One check at a time; its output stays under the mod until the next one. */
async function check($: EngineInterface, kind: CheckKind) {
  if (isChecking) return
  const view = await viewOf($)
  const row = (view.rows ?? []).find(one => one.name === view.selected)
  const source = row === undefined ? null : sourceOf(view, row)
  if (row === undefined || source === null) return
  isChecking = true
  try {
    await patch($, () => ({ check: { kind, mod: row.name, source: source.label, state: 'running', lines: [] }, isCheckOpen: false }))
    const got = await runCheck($, kind, source.dir)
    await patch($, () => ({ check: { kind, mod: row.name, source: source.label, state: got.isPass ? 'pass' : 'fail', lines: got.lines } }))
  } finally {
    isChecking = false
  }
}

/** Asks first: a link change decides what every new session loads. */
async function askLink($: EngineInterface, isUnlink: boolean) {
  const view = await viewOf($)
  const row = (view.rows ?? []).find(one => one.name === view.selected)
  if (row === undefined || row.link.kind === 'blocked') return
  const path = `~/.claude/skills/${row.name}`
  if (isUnlink) {
    if (row.link.kind !== 'link') return
    await patch($, () => ({
      confirm: { mod: row.name, dir: null, label: `Remove the link ${path}? The folder stays; running sessions drop it too, and new ones stop loading it.` },
      notice: null,
    }))
  } else {
    const source = sourceOf(view, row)
    if (source === null) return
    const from = linkedSource(row)
    const label =
      row.link.kind === 'link'
        ? `Point ${path} at ${source.label} instead of ${from?.label ?? shortOf(view.home, row.link.target)}? New sessions load that copy; running sessions may drop the old one.`
        : `Link ${path} → ${source.label}? New sessions load it.`
    await patch($, () => ({ confirm: { mod: row.name, dir: source.dir, label }, notice: null }))
  }
  await focusOn($, 'mods:yes')
}

async function applyLink($: EngineInterface) {
  const view = await viewOf($)
  const confirm = view.confirm
  if (confirm === null) return
  await patch($, () => ({ confirm: null }))
  const got = await setLink($, confirm.mod, confirm.dir)
  await patch($, () => ({ notice: got.error === null ? { text: got.value, isError: false } : { text: `✗ ${got.error}`, isError: true } }))
  await refresh($)
  await focusOn($, rowKeyOf(confirm.mod))
}

async function press($: EngineInterface, element: string) {
  if (element === 'mods:close') {
    await $.ui.close({ id: paneId })

    return
  }
  if (element === 'mods:refresh') {
    void refresh($).catch(() => undefined)

    return
  }
  const view = await viewOf($)
  if (element.startsWith('mods:open:')) {
    // A row opens in place under itself; pressing the open row closes it. The focus stays on the row.
    const name = element.slice('mods:open:'.length)
    if (!(view.rows ?? []).some(one => one.name === name)) return
    await patch($, held => ({ selected: held.selected === name ? null : name, source: null, confirm: null, notice: null }))
  } else if (element === 'mods:check') {
    await patch($, held => ({ isCheckOpen: !held.isCheckOpen }))
  } else if (element.startsWith('mods:source:')) {
    const row = (view.rows ?? []).find(one => one.name === view.selected)
    const source = row?.sources[Number(element.slice('mods:source:'.length))]
    if (source !== undefined) await patch($, () => ({ source: source.label, confirm: null }))
  } else if (element === 'mods:link' || element === 'mods:unlink') {
    await askLink($, element === 'mods:unlink')
  } else if (element === 'mods:yes') {
    await applyLink($)
  } else if (element === 'mods:no') {
    await patch($, () => ({ confirm: null }))
    if (view.selected !== null) await focusOn($, rowKeyOf(view.selected))
  } else if (element === 'mods:validate' || element === 'mods:test') {
    // Answers the press at once; the result fills in as it lands.
    void check($, element === 'mods:validate' ? 'validate' : 'test').catch(() => undefined)
  } else if (element.startsWith('mods:run:')) {
    const command = element.slice('mods:run:'.length)
    const row = (view.rows ?? []).find(one => one.name === view.selected)
    if (row === undefined || !row.commands.includes(command)) return
    const ran = await $.command.run({ command, args: '' })
    if (typeof ran.text === 'string' && ran.text !== '') await patch($, () => ({ notice: { text: ran.text ?? '', isError: false } }))
  }
}

export function register(on: On) {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'mods',
      description: 'Open the Mods pane: every Claude Code mod grouped by whether it is loaded here and linked, opening in place with keys to link, unlink, switch to a worktree copy, validate and test it (no model context)',
      argumentHint: '[<mod>]',
    })

    return next(e)
  })

  on('command.run', { command: 'mods' }, async ($, e) => {
    const name = e.args.trim()
    if (name !== '' && !isModName(name)) return { text: `mods: ${name.replace(/[^\w.-]/g, '?').slice(0, 40)} is not a mod name` }
    // Focused, so `q` (the close button's hotkey) works without first moving into the pane.
    const opened = await $.ui.open({ id: PANE, title: 'Mods', focus: true })
    paneId = 'id' in opened && typeof opened.id === 'string' ? opened.id : PANE
    const home = await homeOf($).catch(() => '')
    await patch($, held => ({ ...EMPTY, check: held.check, home, selected: name === '' ? null : name }))
    // The pane draws at once; the scan fills it in as it lands.
    void refresh($).catch(() => undefined)

    return {}
  })

  on('ui.press', { plugin: 'mods', element: /^mods:/ }, async ($, e) => {
    try {
      await press($, e.element)
    } catch (error) {
      await patch($, () => ({ notice: { text: `✗ ${messageOf(error)}`, isError: true } })).catch(() => undefined)
    }

    return { element: e.element }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)

    return drawPane({ Box, Button, Text }, await viewOf($), e.props.bodyColumns)
  })
}
