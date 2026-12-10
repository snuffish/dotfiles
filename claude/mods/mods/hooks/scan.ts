import type { EngineInterface } from 'claude-code'

import type { CheckKind, LinkState, ModRow, Source } from '../types'

/**
 * Where mods live, under $HOME: the source tree, its worktrees, and the skills folder whose links make
 * Claude Code load a mod in every new session (see claude/mods/tail/README.md › Develop).
 */
const MAIN = '.terminal/claude/mods'
const WORKTREES = '.terminal/.claude/worktrees'
const SKILLS = '.claude/skills'
/** The CLI by its full path: `claude` is a zsh alias the CLI refuses to run from. */
const CLAUDE_BINS = ['.local/bin/claude', '/opt/homebrew/bin/claude', '/usr/local/bin/claude']
const VALIDATE_MS = 180_000
const TEST_MS = 300_000
const GIT_MS = 15_000
/** Lines of a check's output the pane keeps. */
const CHECK_LINES = 14

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export type Read<T> = { value: T; error: null } | { value: null; error: string }

const fail = <T>(error: string): Read<T> => ({ value: null, error })
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** A folder name the pane will put in a path or an argv. */
export function isModName(name: string): boolean {
  return NAME.test(name)
}

export async function homeOf($: EngineInterface): Promise<string> {
  const home = await $.env.get('HOME')
  if (home === undefined || home === '') throw new Error('mods: cannot find the home folder')

  return home
}

export function linkPathOf(home: string, name: string): string {
  return `${home}/${SKILLS}/${name}`
}

/** `~/…` for a path under home. */
export function shortOf(home: string, path: string): string {
  return home !== '' && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}

async function dirsIn($: EngineInterface, path: string): Promise<string[]> {
  if (!(await $.fs.exists(path))) return []
  const entries = await $.fs.list(path)

  return entries.filter(one => one.kind === 'dir' && isModName(one.name)).map(one => one.name)
}

/**
 * A path with every link resolved, or the path itself when it cannot be resolved. `fs.stat` leaves
 * `realPath` out for a link (claude 2.1.341), so `realpath` resolves it. The path is absolute, so it
 * cannot read as an option.
 */
async function realOf($: EngineInterface, path: string): Promise<string> {
  try {
    const stat = await $.fs.stat(path)
    if (stat.realPath !== undefined) return stat.realPath
    const run = await $.process.run(['realpath', path], { timeoutMs: GIT_MS })
    const real = run.stdout.trim()

    return run.exitCode === 0 && real.startsWith('/') ? real : path
  } catch {
    return path
  }
}

type Manifest = { plugin: string; version: string; description: string }

/** A mod is a folder with a plugin manifest and a hooks module list; anything else is not listed. */
async function manifestOf($: EngineInterface, dir: string): Promise<Manifest | null> {
  const manifest = `${dir}/.claude-plugin/plugin.json`
  if (!(await $.fs.exists(manifest)) || !(await $.fs.exists(`${dir}/hooks/hooks.json`))) return null
  try {
    const raw = await $.fs.read(manifest)
    const json = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw as Uint8Array)) as Record<string, unknown>

    return {
      plugin: typeof json.name === 'string' ? json.name : '',
      version: typeof json.version === 'string' ? json.version : '',
      description: typeof json.description === 'string' ? json.description : '',
    }
  } catch {
    return { plugin: '', version: '', description: '(plugin.json does not parse)' }
  }
}

/** Mods a worktree changed against main: committed on its branch, uncommitted, or new. */
async function changedIn($: EngineInterface, worktree: string): Promise<Set<string>> {
  const changed = new Set<string>()
  const runs = [
    ['git', '-C', worktree, 'diff', '--name-only', 'main...HEAD', '--', 'claude/mods'],
    ['git', '-C', worktree, 'status', '--porcelain', '-uall', '--', 'claude/mods'],
  ]
  for (const argv of runs) {
    try {
      const run = await $.process.run(argv, { timeoutMs: GIT_MS })
      if (run.exitCode !== 0) continue
      for (const line of run.stdout.split('\n')) {
        const found = /claude\/mods\/([^/\s]+)\//.exec(line)
        if (found?.[1] !== undefined) changed.add(found[1])
      }
    } catch {
      // A worktree git cannot read shows only the mods main lacks.
    }
  }

  return changed
}

async function linkOf($: EngineInterface, path: string): Promise<LinkState> {
  const entry = (await $.fs.list(path.slice(0, path.lastIndexOf('/')))).find(one => one.name === path.slice(path.lastIndexOf('/') + 1))
  if (entry === undefined) return { kind: 'none' }
  if (!entry.isLink) return { kind: 'blocked' }

  return { kind: 'link', target: await realOf($, path) }
}

type Found = { name: string; sources: Source[] }

/**
 * Every mod: the ones in main, a worktree's copy when that worktree changed it (or main lacks it),
 * and a mod some other skills link points at.
 */
export async function scan($: EngineInterface): Promise<Read<ModRow[]>> {
  try {
    const home = await homeOf($)
    const found = new Map<string, Found>()
    const add = (name: string, source: Source) => {
      const held = found.get(name) ?? { name, sources: [] }
      if (!held.sources.some(one => one.dir === source.dir)) held.sources.push(source)
      found.set(name, held)
    }

    const main = await realOf($, `${home}/${MAIN}`)
    const inMain = new Set(await dirsIn($, main))
    for (const name of inMain) add(name, { label: 'main', dir: `${main}/${name}` })

    const worktrees = await realOf($, `${home}/${WORKTREES}`)
    for (const tree of await dirsIn($, worktrees)) {
      const mods = await dirsIn($, `${worktrees}/${tree}/claude/mods`)
      if (mods.length === 0) continue
      const changed = await changedIn($, `${worktrees}/${tree}`)
      for (const name of mods) {
        if (!inMain.has(name) || changed.has(name)) add(name, { label: `wt ${tree}`, dir: `${worktrees}/${tree}/claude/mods/${name}` })
      }
    }

    const skills = `${home}/${SKILLS}`
    const entries = (await $.fs.exists(skills)) ? await $.fs.list(skills) : []
    const links = new Map(entries.map(one => [one.name, one]))
    // Most links are skills: read through the link first, so only a link to a mod costs a realpath.
    for (const entry of entries) {
      if (!entry.isLink || !isModName(entry.name) || found.has(entry.name)) continue
      if ((await manifestOf($, `${skills}/${entry.name}`)) === null) continue
      const target = await realOf($, `${skills}/${entry.name}`)
      const isKnown = [...found.values()].some(one => one.sources.some(source => source.dir === target))
      if (!isKnown) add(entry.name, { label: 'other', dir: target })
    }

    const commands = await $.command.list()
    const rows: ModRow[] = []
    for (const one of found.values()) {
      // A wt copy may add a mod main lacks; its manifest is read from the first source that has one.
      let manifest: Manifest | null = null
      const sources: Source[] = []
      for (const source of one.sources) {
        const read = await manifestOf($, source.dir)
        if (read === null) continue
        manifest ??= read
        sources.push(source)
      }
      if (manifest === null) continue
      const plugin = manifest.plugin === '' ? one.name : manifest.plugin
      rows.push({
        name: one.name,
        plugin,
        version: manifest.version,
        description: manifest.description,
        sources,
        link: links.has(one.name) ? await linkOf($, `${skills}/${one.name}`) : { kind: 'none' },
        commands: commands.filter(command => command.plugin === plugin).map(command => command.name),
      })
    }

    return { value: rows.sort((a, b) => a.name.localeCompare(b.name)), error: null }
  } catch (error) {
    return fail(messageOf(error))
  }
}

/**
 * Points ~/.claude/skills/<name> at `dir`, or removes it when `dir` is null. Only ever a link: a real
 * folder or file there is left alone. Takes effect in sessions started afterwards.
 */
export async function setLink($: EngineInterface, name: string, dir: string | null): Promise<Read<string>> {
  if (!isModName(name)) return fail(`mods: ${name.slice(0, 40)} is not a mod name`)
  try {
    const home = await homeOf($)
    const path = linkPathOf(home, name)
    const now = await linkOf($, path)
    if (now.kind === 'blocked') return fail(`${shortOf(home, path)} is not a link; the pane leaves it alone`)
    if (dir === null) {
      if (now.kind === 'none') return { value: `${name} was not linked`, error: null }
      // No -r: rm removes the link itself, never the folder it points at.
      const run = await $.process.run(['rm', '--', path], { timeoutMs: GIT_MS })
      if (run.exitCode !== 0) return fail((run.stderr ?? '').trim() || `rm exited ${run.exitCode}`)

      return { value: `Unlinked ${name}: running sessions drop it and new sessions do not load it`, error: null }
    }
    if ((await manifestOf($, dir)) === null) return fail(`${shortOf(home, dir)} is not a mod folder`)
    // -n replaces an existing link to a folder instead of creating a link inside it.
    const run = await $.process.run(['ln', '-sfn', '--', dir, path], { timeoutMs: GIT_MS })
    if (run.exitCode !== 0) return fail((run.stderr ?? '').trim() || `ln exited ${run.exitCode}`)
    const after = await linkOf($, path)
    if (after.kind !== 'link' || after.target !== (await realOf($, dir))) return fail(`${shortOf(home, path)} did not end up pointing at ${shortOf(home, dir)}`)

    return { value: `Linked ${name} → ${shortOf(home, dir)}: new sessions load it, running ones do not`, error: null }
  } catch (error) {
    return fail(messageOf(error))
  }
}

async function claudeBin($: EngineInterface, home: string): Promise<string | null> {
  for (const one of CLAUDE_BINS) {
    const path = one.startsWith('/') ? one : `${home}/${one}`
    if (await $.fs.exists(path)) return path
  }

  return null
}

type Finding = { message?: unknown }
type ValidateFile = { file?: unknown; errors?: Finding[]; warnings?: Finding[] }

const baseOf = (file: unknown) => (typeof file === 'string' ? file.slice(file.lastIndexOf('/') + 1) : '')

/** `claude plugin validate --json`, cut to the errors and warnings. A TypeScript error counts as a failure. */
export function summarizeValidate(stdout: string): { isPass: boolean; lines: string[] } {
  let json: { success?: unknown; manifest?: ValidateFile; contents?: ValidateFile[] }
  try {
    json = JSON.parse(stdout)
  } catch {
    return { isPass: false, lines: ['validate did not print JSON'] }
  }
  const files = [json.manifest, ...(json.contents ?? [])].filter((one): one is ValidateFile => typeof one === 'object' && one !== null)
  const errors: string[] = []
  const warnings: string[] = []
  for (const file of files) {
    for (const one of file.errors ?? []) errors.push(`✗ ${baseOf(file.file)}: ${String(one.message)}`)
    for (const one of file.warnings ?? []) {
      const message = String(one.message)
      ;(message.startsWith('error TS') ? errors : warnings).push(`${message.startsWith('error TS') ? '✗' : '!'} ${baseOf(file.file)}: ${message}`)
    }
  }
  const isPass = json.success === true && errors.length === 0
  const head = `${isPass ? '✓ valid' : '✗ not valid'}: ${errors.length} error${errors.length === 1 ? '' : 's'}, ${warnings.length} warning${warnings.length === 1 ? '' : 's'}`

  return { isPass, lines: [head, ...errors, ...warnings].slice(0, CHECK_LINES) }
}

/** The last lines of a test run, blank lines dropped. */
export function summarizeTest(exitCode: number, stdout: string, stderr: string): { isPass: boolean; lines: string[] } {
  const lines = `${stdout}\n${stderr}`.split('\n').map(line => line.trimEnd()).filter(line => line !== '')

  return { isPass: exitCode === 0, lines: [exitCode === 0 ? '✓ tests pass' : `✗ tests failed (exit ${exitCode})`, ...lines.slice(-(CHECK_LINES - 1))] }
}

/** Runs `claude plugin validate` or `claude plugin test` on one mod folder. */
export async function runCheck($: EngineInterface, kind: CheckKind, dir: string): Promise<{ isPass: boolean; lines: string[] }> {
  try {
    const home = await homeOf($)
    const bin = await claudeBin($, home)
    if (bin === null) return { isPass: false, lines: ['cannot find the claude CLI'] }
    if (kind === 'test' && !(await $.fs.exists(`${dir}/tests`))) return { isPass: true, lines: ['no tests/ folder'] }
    const argv = kind === 'validate' ? [bin, 'plugin', 'validate', '--json', dir] : [bin, 'plugin', 'test', dir]
    const run = await $.process.run(argv, { cwd: dir, timeoutMs: kind === 'validate' ? VALIDATE_MS : TEST_MS })

    return kind === 'validate' ? summarizeValidate(run.stdout) : summarizeTest(run.exitCode ?? 1, run.stdout, run.stderr ?? '')
  } catch (error) {
    return { isPass: false, lines: [messageOf(error)] }
  }
}
