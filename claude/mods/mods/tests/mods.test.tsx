import { expect, mock, test } from 'claude-code/testing'

import { summarizeTest, summarizeValidate } from '../hooks/scan'

type Body = Extract<Parameters<typeof test>[1], (...args: any[]) => unknown>
type Kit = Parameters<Body>[0]
type On = Parameters<Body>[1]
type RunInput = Parameters<Kit['command']['run']>[0]

const HOME = '/home/u'
const MAIN = `${HOME}/.terminal/claude/mods`
const WT = `${HOME}/.terminal/.claude/worktrees/wt1`
const SKILLS = `${HOME}/.claude/skills`
const BIN = `${HOME}/.local/bin/claude`

const plugin = (name: string) => JSON.stringify({ name, version: '0.1.0', description: `The ${name} mod` })

/**
 * A fake disk: main has tail and thread-state; worktree wt1 changed tail and adds needs-me, and holds an
 * unchanged thread-state copy. In the skills folder tail links to main, needs-me to wt1, extra to a mod
 * outside ~/.terminal, commit is a skill link, and thread-state is a real folder.
 */
function disk() {
  const files = new Map<string, string>()
  const dirs = new Set<string>([`${HOME}/.terminal/.claude/worktrees`, SKILLS, `${SKILLS}/thread-state`, `${HOME}/skills/commit`])
  const links = new Map<string, string>([
    [`${SKILLS}/tail`, `${MAIN}/tail`],
    [`${SKILLS}/needs-me`, `${WT}/claude/mods/needs-me`],
    [`${SKILLS}/commit`, `${HOME}/skills/commit`],
    [`${SKILLS}/extra`, `${HOME}/elsewhere/extra`],
  ])
  const mod = (root: string, name: string) => {
    dirs.add(root)
    dirs.add(`${root}/${name}`)
    dirs.add(`${root}/${name}/.claude-plugin`)
    dirs.add(`${root}/${name}/hooks`)
    files.set(`${root}/${name}/.claude-plugin/plugin.json`, plugin(name))
    files.set(`${root}/${name}/hooks/hooks.json`, '{}')
  }
  mod(MAIN, 'tail')
  mod(MAIN, 'thread-state')
  mod(`${WT}/claude/mods`, 'tail')
  mod(`${WT}/claude/mods`, 'thread-state')
  mod(`${WT}/claude/mods`, 'needs-me')
  mod(`${HOME}/elsewhere`, 'extra')
  dirs.add(`${MAIN}/tail/tests`)
  dirs.add(WT)
  files.set(`${HOME}/skills/commit/SKILL.md`, '')
  files.set(BIN, '')
  dirs.add(`${HOME}/.local/bin`)

  const resolve = (path: string): string => {
    for (const [link, target] of links) {
      if (path === link || path.startsWith(`${link}/`)) return resolve(target + path.slice(link.length))
    }

    return path
  }
  const parentOf = (path: string) => path.slice(0, path.lastIndexOf('/'))

  return { files, dirs, links, resolve, parentOf }
}

type Disk = ReturnType<typeof disk>

function arrange(on: On, options: { validate?: string; testExit?: number } = {}) {
  const d = disk()
  const ran: string[][] = []
  const opened: string[] = []
  const closed: string[] = []
  const clock = mock.clock(on)
  on('env.get', () => ({ value: HOME }) as never)
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('command.list', () => ({ value: [{ name: 'tail', description: '', source: 'plugin', plugin: 'tail' }] }) as never)
  on('ui.open', ($, e) => {
    opened.push((e as { id: string }).id)

    return { value: { id: (e as { id: string }).id } } as never
  })
  on('ui.close', ($, e) => {
    closed.push((e as { id: string }).id)

    return { value: undefined } as never
  })
  on('fs.exists', ($, e) => {
    const path = d.resolve(pathOf(e))

    return { value: d.files.has(path) || d.dirs.has(path) } as never
  })
  on('fs.stat', ($, e) => {
    const raw = pathOf(e)
    const path = d.resolve(raw)

    // Like claude 2.1.341: no realPath for a link, so the mod has to ask realpath.
    const isLink = d.links.has(raw)

    return { value: { kind: d.dirs.has(path) ? 'dir' : 'file', size: 0, mtimeMs: 0, isLink, ...(isLink ? {} : { realPath: path }) } } as never
  })
  on('fs.list', ($, e) => {
    const asked = pathOf(e)
    const path = d.resolve(asked)
    const children = new Map<string, { name: string; kind: string; size: number; mtimeMs: number; isLink: boolean }>()
    for (const one of [...d.dirs, ...d.files.keys()]) {
      if (d.parentOf(one) === path) children.set(one, { name: one.slice(path.length + 1), kind: d.dirs.has(one) ? 'dir' : 'file', size: 0, mtimeMs: 0, isLink: false })
    }
    for (const [link, target] of d.links) {
      if (d.parentOf(link) === asked) children.set(link, { name: link.slice(asked.length + 1), kind: d.dirs.has(d.resolve(target)) ? 'dir' : 'file', size: 0, mtimeMs: 0, isLink: true })
    }

    return { value: [...children.values()] } as never
  })
  on('fs.read', ($, e) => ({ value: d.files.get(d.resolve(pathOf(e))) ?? '' }) as never)
  on('process.run', ($, e) => {
    const argv = [...e.argv]
    ran.push(argv)

    return { value: answer(d, argv, options) }
  })

  return { d, ran, opened, closed, clock }
}

/** The path of an fs call, whichever shape the kit passes it in. */
function pathOf(e: unknown): string {
  const one = e as { path?: string; args?: unknown[] }

  return one.path ?? String(one.args?.[0] ?? '')
}

const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })

function answer(d: Disk, argv: string[], options: { validate?: string; testExit?: number }) {
  const [cmd] = argv
  if (cmd === 'realpath') return ok(`${d.resolve(argv[1] ?? '')}\n`)
  if (cmd === 'git' && argv.includes('diff')) return ok(argv[2] === WT ? 'claude/mods/tail/hooks/register.ts\n' : '')
  if (cmd === 'git' && argv.includes('status')) return ok(argv[2] === WT ? '?? claude/mods/needs-me/hooks/hooks.json\n' : '')
  if (cmd === 'ln') {
    d.links.set(argv[4] ?? '', argv[3] ?? '')

    return ok('')
  }
  if (cmd === 'rm') {
    d.links.delete(argv[2] ?? '')

    return ok('')
  }
  if (cmd === BIN && argv[2] === 'validate') return ok(options.validate ?? JSON.stringify({ success: true, manifest: { errors: [], warnings: [] }, contents: [] }))
  if (cmd === BIN && argv[2] === 'test') return { ...ok('3 passed'), exitCode: options.testExit ?? 0 }

  return { ...ok(''), exitCode: 1, stderr: `no fixture: ${argv.join(' ')}` }
}

const pane = ($: Kit) =>
  $.ui.mount({
    plugin: 'mods',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'mods',
    props: { title: 'Mods', isFocused: true, bodyColumns: 120, placement: 'dock', scroll: { offset: 0, bodyRows: 40 } } as never,
    viewport: { columns: 120, rows: 40 },
  })

type Drawn = Awaited<ReturnType<typeof pane>>

const textOf = async (drawn: Drawn) => (await drawn.find({ key: 'mods' }))?.text ?? ''

async function open($: Kit, clock: ReturnType<typeof mock.clock>, args = '') {
  const result = await $.command.run({ command: 'mods', args } as RunInput)
  await clock.settle()

  return result
}

const rowOf = async (drawn: Drawn, name: string) => (await drawn.find({ key: `mods:open:${name}` }))?.text ?? ''

test('/mods opens the pane and answers with nothing for the model', async ($, on) => {
  const { opened, clock } = arrange(on)
  expect(await open($, clock)).toEqual({})
  expect(opened).toEqual(['mods'])
})

test('the list shows each mod, where its link points and whether it is loaded here', async ($, on) => {
  const { clock } = arrange(on)
  await open($, clock)
  const drawn = await pane($)
  const text = await textOf(drawn)
  expect(text).toContain('4 mods · 3 linked · 1 loaded here')
  expect(await rowOf(drawn, 'extra')).toContain('● other')
  expect(await rowOf(drawn, 'tail')).toContain('● main')
  expect(await rowOf(drawn, 'tail')).toContain('loaded')
  expect(await rowOf(drawn, 'needs-me')).toContain('● wt wt1')
  expect(await rowOf(drawn, 'needs-me')).not.toContain('loaded')
  expect(await rowOf(drawn, 'thread-state')).toContain('✗ not a link')
  // A skill link is not a mod.
  expect(text).not.toContain('commit')
})

test('a worktree copy is a source only when the worktree changed it', async ($, on) => {
  const { clock } = arrange(on)
  await open($, clock)
  const drawn = await pane($)
  await drawn.press({ key: 'mods:open:tail' })
  let text = await textOf(drawn)
  expect(text).toContain('main (linked)')
  expect(text).toContain('wt wt1')
  expect(text).toContain('Loaded here: /tail')

  await drawn.press({ key: 'mods:back' })
  await drawn.press({ key: 'mods:open:thread-state' })
  text = await textOf(drawn)
  expect(text).not.toContain('wt wt1')
})

test('switching to a worktree copy asks first, then repoints the link with ln -sfn', async ($, on) => {
  const { d, ran, clock } = arrange(on)
  await open($, clock)
  const drawn = await pane($)
  await drawn.press({ key: 'mods:open:tail' })
  await drawn.press({ key: 'mods:source:1' })
  await drawn.press({ key: 'mods:link' })
  expect(await textOf(drawn)).toContain('Point ~/.claude/skills/tail at wt wt1 instead of main?')
  expect(ran.some(argv => argv[0] === 'ln')).toBe(false)

  await drawn.press({ key: 'mods:yes' })
  await clock.settle()
  expect(ran.find(argv => argv[0] === 'ln')).toEqual(['ln', '-sfn', '--', `${WT}/claude/mods/tail`, `${SKILLS}/tail`])
  expect(d.links.get(`${SKILLS}/tail`)).toBe(`${WT}/claude/mods/tail`)
  const text = await textOf(drawn)
  expect(text).toContain('Linked tail → ~/.terminal/.claude/worktrees/wt1/claude/mods/tail')
  expect(text).toContain('wt wt1 (linked)')
})

test('unlink asks first; Cancel runs nothing and Yes removes only the link', async ($, on) => {
  const { d, ran, clock } = arrange(on)
  await open($, clock)
  const drawn = await pane($)
  await drawn.press({ key: 'mods:open:tail' })
  await drawn.press({ key: 'mods:unlink' })
  expect(await textOf(drawn)).toContain("Remove the link ~/.claude/skills/tail? The mod's folder stays")
  await drawn.press({ key: 'mods:no' })
  expect(ran.some(argv => argv[0] === 'rm')).toBe(false)

  await drawn.press({ key: 'mods:unlink' })
  await drawn.press({ key: 'mods:yes' })
  await clock.settle()
  expect(ran.find(argv => argv[0] === 'rm')).toEqual(['rm', '--', `${SKILLS}/tail`])
  expect(d.dirs.has(`${MAIN}/tail`)).toBe(true)
  const text = await textOf(drawn)
  expect(text).toContain('Unlinked tail')
  expect(text).toContain('no link, so new sessions do not load it')
  expect(await drawn.find({ key: 'mods:link' })).toBeTruthy()
})

test('a real folder in the skills folder gets no link buttons', async ($, on) => {
  const { clock } = arrange(on)
  await open($, clock)
  const drawn = await pane($)
  await drawn.press({ key: 'mods:open:thread-state' })
  expect(await textOf(drawn)).toContain('is a real folder, not a link')
  expect(await drawn.find({ key: 'mods:link' })).toBeFalsy()
  expect(await drawn.find({ key: 'mods:unlink' })).toBeFalsy()
  expect(await drawn.find({ key: 'mods:validate' })).toBeTruthy()
})

test('Validate runs claude plugin validate on the chosen source and shows its errors', async ($, on) => {
  const validate = JSON.stringify({
    success: true,
    manifest: { file: '/x/plugin.json', errors: [], warnings: [] },
    contents: [{ file: '/x/hooks/register.ts', errors: [], warnings: [{ message: "error TS2322: Type 'x' is wrong." }] }],
  })
  const { ran, clock } = arrange(on, { validate })
  await open($, clock)
  const drawn = await pane($)
  await drawn.press({ key: 'mods:open:needs-me' })
  await drawn.press({ key: 'mods:validate' })
  await clock.settle()
  expect(ran.find(argv => argv[0] === BIN)).toEqual([BIN, 'plugin', 'validate', '--json', `${WT}/claude/mods/needs-me`])
  const text = await textOf(drawn)
  expect(text).toContain('validate wt wt1')
  expect(text).toContain('✗ not valid: 1 error, 0 warnings')
  expect(text).toContain("register.ts: error TS2322: Type 'x' is wrong.")
})

test('Test reports a mod without tests/ and runs claude plugin test on one with them', async ($, on) => {
  const { ran, clock } = arrange(on, { testExit: 1 })
  await open($, clock)
  const drawn = await pane($)
  await drawn.press({ key: 'mods:open:needs-me' })
  await drawn.press({ key: 'mods:test' })
  await clock.settle()
  expect(await textOf(drawn)).toContain('no tests/ folder')

  await drawn.press({ key: 'mods:back' })
  await drawn.press({ key: 'mods:open:tail' })
  await drawn.press({ key: 'mods:test' })
  await clock.settle()
  expect(ran.find(argv => argv[0] === BIN && argv[2] === 'test')).toEqual([BIN, 'plugin', 'test', `${MAIN}/tail`])
  expect(await textOf(drawn)).toContain('✗ tests failed (exit 1)')
})

test('/mods <name> opens that mod; a bad name is refused before anything runs', async ($, on) => {
  const { ran, opened, clock } = arrange(on)
  expect(await open($, clock, '../etc')).toMatchObject({ text: 'mods: ..?etc is not a mod name' })
  expect(opened).toEqual([])
  await open($, clock, 'needs-me')
  expect(await textOf(await pane($))).toContain('Not loaded in this session')
  expect(ran.every(argv => argv[0] === 'git' || argv[0] === 'realpath')).toBe(true)
})

test('q closes the pane', async ($, on) => {
  const { closed, clock } = arrange(on)
  await open($, clock)
  const drawn = await pane($)
  expect((await drawn.find({ key: 'mods:close' }))?.props).toMatchObject({ hotkey: 'q' })
  await drawn.press({ key: 'mods:close' })
  expect(closed).toEqual(['mods'])
})

test('summarizeValidate counts TypeScript errors as failures and plain warnings as warnings', () => {
  const out = summarizeValidate(JSON.stringify({ success: true, contents: [{ file: '/a/b.ts', warnings: [{ message: 'no .catch' }] }] }))
  expect(out).toEqual({ isPass: true, lines: ['✓ valid: 0 errors, 1 warning', '! b.ts: no .catch'] })
  expect(summarizeValidate('nope').isPass).toBe(false)
  expect(summarizeTest(0, 'ok\n\n', '').lines).toEqual(['✓ tests pass', 'ok'])
})
