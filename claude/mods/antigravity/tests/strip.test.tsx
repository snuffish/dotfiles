import { expect, mock, test } from 'claude-code/testing'

import { STRIP_KEYS } from '../hooks/strip'

type Body = Extract<Parameters<typeof test>[1], (...args: any[]) => unknown>
type Kit = Parameters<Body>[0]
type On = Parameters<Body>[1]

const HOME = '/home/me'
const WORKTREE = `${HOME}/.terminal/.claude/worktrees/fix-x`
const CWD = `${WORKTREE}/src`
const EDITOR = `${HOME}/.local/bin/antigravity`

function arrange(on: On) {
  const ran: string[] = []
  const toasts: string[] = []
  const clock = mock.clock(on)
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('session.start', () => ({ cwd: CWD }))
  on('ui.invalidate', () => ({ value: undefined }))
  on('env.get', (_$, e) => ({ value: (e as { name: string }).name === 'HOME' ? HOME : undefined }) as never)
  on('session.cwd', () => ({ value: CWD }))
  on('fs.exists', (_$, e) => ({ value: (e as { path: string }).path === EDITOR }) as never)
  on('process.run', (_$, e) => {
    const argv = e.argv.join(' ')
    ran.push(argv)
    const stdout = argv.startsWith('git ') ? `${WORKTREE}\n` : ''

    return { value: { exitCode: 0, stdout, stderr: '' } } as never
  })
  on('ui.toast', (_$, e) => {
    toasts.push(String((e as unknown as { text?: string }).text ?? JSON.stringify(e)))

    return { value: undefined } as never
  })

  return { ran, toasts, clock }
}

const strip = ($: Kit) =>
  $.ui.mount({
    plugin: 'antigravity',
    surface: 'desktop',
    component: 'AbovePrompt',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 30, bodyColumns: 120, scroll: { offset: 0, bodyRows: 30 }, view: {} },
    viewport: { columns: 120, rows: 40 },
  })

test('the strip shows the worktree root and a plain Open in Antigravity button on a', async ($, on) => {
  const { clock } = arrange(on)
  await $.session.start({ source: 'startup', cwd: CWD } as never)
  await clock.settle()
  const drawn = await strip($)
  expect((await drawn.find({ key: STRIP_KEYS.row }))?.text).toContain('⌂ ~/.terminal/.claude/worktrees/fix-x')
  const open = await drawn.find({ key: STRIP_KEYS.open })
  expect(open?.text).toContain('Open in Antigravity')
  expect(open?.props.hotkey).toBe('a')
  expect(open?.props.plain).toBe(true)
  await drawn.unmount()
})

test('pressing the button opens the worktree and says so in a toast', async ($, on) => {
  const { clock, ran, toasts } = arrange(on)
  await $.session.start({ source: 'startup', cwd: CWD } as never)
  await clock.settle()
  const drawn = await strip($)
  await drawn.press({ key: STRIP_KEYS.open })
  await clock.settle()
  expect(ran).toContain(`${EDITOR} ${WORKTREE}`)
  expect(toasts.join('\n')).toContain('antigravity: Opened ~/.terminal/.claude/worktrees/fix-x in Antigravity')
  await drawn.unmount()
})
