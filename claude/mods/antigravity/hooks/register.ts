import type { EngineInterface, On } from 'claude-code'

import { drawStrip } from './strip'

/**
 * The editor's CLI, first found wins. Full paths: the desktop app's sessions do not read .zshrc, so PATH may lack
 * ~/.local/bin. A path without a leading `/` is under $HOME.
 */
export const EDITOR_BINS = ['.local/bin/antigravity', '.antigravity/antigravity/bin/antigravity', '/usr/local/bin/antigravity', '/opt/homebrew/bin/antigravity', '/usr/bin/antigravity']
/** macOS without the CLI on disk: the app by name. */
const MAC_OPEN = '/usr/bin/open'
const MAC_APP = 'Antigravity'
const GIT_MS = 10_000
/** The CLI hands the folder to the running editor (or starts it detached) and exits. */
const OPEN_MS = 30_000

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** `~/…` for a path under home. */
export function shortOf(home: string, path: string): string {
  return home !== '' && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}

/** The argv that opens `dir`, or null when no editor CLI is on disk. */
async function editorArgv($: EngineInterface, home: string, dir: string): Promise<string[] | null> {
  for (const bin of EDITOR_BINS) {
    if (home === '' && !bin.startsWith('/')) continue
    const path = bin.startsWith('/') ? bin : `${home}/${bin}`
    if (await $.fs.exists(path)) return [path, dir]
  }
  if ((await $.fs.exists('/Applications')) && (await $.fs.exists(MAC_OPEN))) return [MAC_OPEN, '-a', MAC_APP, dir]

  return null
}

/** The worktree root holding the session's working folder; the folder itself outside git. */
async function rootOf($: EngineInterface, cwd: string): Promise<string> {
  try {
    const run = await $.process.run(['git', '-C', cwd, 'rev-parse', '--show-toplevel'], { timeoutMs: GIT_MS })
    const top = run.stdout.trim()

    return run.exitCode === 0 && top.startsWith('/') ? top : cwd
  } catch {
    return cwd
  }
}

/** Opens the session's worktree in Antigravity and says what it opened. */
export async function openWorktree($: EngineInterface): Promise<string> {
  const home = (await $.env.get('HOME')) ?? ''
  const cwd = await $.session.cwd()
  const dir = await rootOf($, cwd)
  const argv = await editorArgv($, home, dir)
  if (argv === null) return `no Antigravity CLI found (looked for ${EDITOR_BINS.join(', ')})`
  try {
    const run = await $.process.run(argv, { cwd: dir, timeoutMs: OPEN_MS })
    if (run.exitCode !== 0) {
      const why = `${run.stderr ?? ''}`.trim().split('\n').slice(-3).join(' ') || `exit ${run.exitCode}`

      return `could not open ${shortOf(home, dir)}: ${why}`
    }
  } catch (error) {
    return `could not open ${shortOf(home, dir)}: ${messageOf(error)}`
  }

  return `Opened ${shortOf(home, dir)} in Antigravity`
}

/** The strip's path, `~`-shortened; null until the first read lands. */
let stripLabel: string | null = null
let isLearning = false

/** Reads the folder /antigravity would open and redraws the strip when it changed. */
async function learnRoot($: EngineInterface) {
  if (isLearning) return
  isLearning = true
  try {
    const home = (await $.env.get('HOME')) ?? ''
    const label = shortOf(home, await rootOf($, await $.session.cwd()))
    if (label !== stripLabel) {
      stripLabel = label
      await $.ui.invalidate('ui.render')
    }
  } finally {
    isLearning = false
  }
}

async function openFromStrip($: EngineInterface) {
  await $.ui.toast(`antigravity: ${await openWorktree($)}`)
}

export function register(on: On) {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'antigravity',
      description: "Open this session's worktree (the git root of its working folder) in the Antigravity editor (no model context)",
      immediate: true,
    })
    const started = await next(e)
    void learnRoot($).catch(() => undefined)

    return started
  })

  // The working folder can move during a session (a worktree entered or left), so each turn reads it again.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) void learnRoot($).catch(() => undefined)

    return next(e)
  })

  on('command.run', { command: 'antigravity' }, async $ => ({ text: await openWorktree($) }))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    if (e.surface !== 'terminal' && e.surface !== 'desktop') return next(e)
    if (stripLabel === null) {
      void learnRoot($).catch(() => undefined)

      return next(e)
    }
    const { Box, Button, Text } = $.ui.resolve(e)

    return drawStrip({ Box, Button, Text }, stripLabel, () => void openFromStrip($).catch(() => undefined))
  })
}
