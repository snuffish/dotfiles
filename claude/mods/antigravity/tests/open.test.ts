import { expect, test } from 'claude-code/testing'

import { shortOf } from '../hooks/register'

type Body = Extract<Parameters<typeof test>[1], (...args: any[]) => unknown>
type Kit = Parameters<Body>[0]
type On = Parameters<Body>[1]
type RunInput = Parameters<Kit['command']['run']>[0]

const HOME = '/home/me'
const WORKTREE = `${HOME}/.terminal/.claude/worktrees/fix-x`

type Answer = { exitCode: number; stdout: string; stderr: string }
const ok = (stdout = ''): Answer => ({ exitCode: 0, stdout, stderr: '' })

type Arrange = {
  cwd?: string
  /** Paths that exist. */
  files?: string[]
  /** argv joined by spaces → answer; anything else exits 0 with no output. */
  runs?: Record<string, Answer>
}

function arrange(on: On, { cwd = `${WORKTREE}/src`, files = [`${HOME}/.local/bin/antigravity`], runs = {} }: Arrange = {}) {
  const ran: { argv: string; cwd?: string }[] = []
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('env.get', (_$, e) => ({ value: (e as { name: string }).name === 'HOME' ? HOME : undefined }) as never)
  on('session.cwd', () => ({ value: cwd }))
  on('fs.exists', (_$, e) => ({ value: files.includes((e as { path: string }).path) }) as never)
  on('process.run', (_$, e) => {
    const argv = e.argv.join(' ')
    ran.push({ argv, cwd: (e as { options?: { cwd?: string } }).options?.cwd })

    return { value: runs[argv] ?? ok() } as never
  })

  return { ran }
}

const run = ($: Kit) => $.command.run({ command: 'antigravity', args: '' } as RunInput)
const TOP = `git -C ${WORKTREE}/src rev-parse --show-toplevel`

test('opens the git root of the session folder, not the subfolder', async ($, on) => {
  const { ran } = arrange(on, { runs: { [TOP]: ok(`${WORKTREE}\n`) } })
  const result = await run($)
  expect(ran.map(one => one.argv)).toEqual([TOP, `${HOME}/.local/bin/antigravity ${WORKTREE}`])
  expect(result.text).toBe('Opened ~/.terminal/.claude/worktrees/fix-x in Antigravity')
})

test('outside git it opens the session folder itself', async ($, on) => {
  const { ran } = arrange(on, { cwd: '/tmp/notes', runs: { 'git -C /tmp/notes rev-parse --show-toplevel': { exitCode: 128, stdout: '', stderr: 'not a git repository' } } })
  const result = await run($)
  expect(ran.at(-1)?.argv).toBe(`${HOME}/.local/bin/antigravity /tmp/notes`)
  expect(result.text).toBe('Opened /tmp/notes in Antigravity')
})

test('on a Mac without the CLI it opens the app by name', async ($, on) => {
  const { ran } = arrange(on, { files: ['/Applications', '/usr/bin/open'], runs: { [TOP]: ok(WORKTREE) } })
  await run($)
  expect(ran.at(-1)?.argv).toBe(`/usr/bin/open -a Antigravity ${WORKTREE}`)
})

test('says so when no editor is found, and runs nothing but git', async ($, on) => {
  const { ran } = arrange(on, { files: [], runs: { [TOP]: ok(WORKTREE) } })
  const result = await run($)
  expect(ran.map(one => one.argv)).toEqual([TOP])
  expect(result.text).toContain('no Antigravity CLI found')
})

test('a failing editor CLI reports its last stderr lines', async ($, on) => {
  arrange(on, { runs: { [TOP]: ok(WORKTREE), [`${HOME}/.local/bin/antigravity ${WORKTREE}`]: { exitCode: 1, stdout: '', stderr: 'boom\n' } } })
  const result = await run($)
  expect(result.text).toBe('could not open ~/.terminal/.claude/worktrees/fix-x: boom')
})

test('shortOf shortens only paths under home', () => {
  expect(shortOf(HOME, `${HOME}/a`)).toBe('~/a')
  expect(shortOf(HOME, '/home/meow/a')).toBe('/home/meow/a')
  expect(shortOf('', '/x')).toBe('/x')
})
