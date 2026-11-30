import { contract } from './contract'

/**
 * The script's output as the mod reads it: tests/contract.ts is written by
 * skills/tail-check/scripts/test_tail_task.py from the real script, so a
 * drifted JSON shape fails there before it fails here.
 */

export const HOME = '/home/test'
const SCRIPT = `${HOME}/.claude/skills/tail-check/scripts/tail_task.py`

export const SESSION = '11111111-aaaa-4bbb-8ccc-222222222222'
export const PC_RUN = '20270115-080000-ab12'

type Run = { exitCode: number; stdout: string; stderr: string; isStdoutTruncated: boolean; isStderrTruncated: boolean }

export const ok = (stdout: string): Run => ({ exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })
export const fail = (stderr: string, exitCode = 2): Run => ({ exitCode, stdout: '', stderr, isStdoutTruncated: false, isStderrTruncated: false })

/** The argv the mod runs, joined with spaces: the key every mocked read answers to. */
export const listArgv = (hasPc = false) => ['python3', '-I', SCRIPT, 'list', '--json', '--hours', '6', ...(hasPc ? ['--pc'] : [])].join(' ')

export const showArgv = (id: string, session = '') =>
  ['python3', '-I', SCRIPT, 'show', '--json', '-n', '80', ...(session === '' ? [] : ['--session', session]), '--', id].join(' ')

export const LIST = contract.list
export const SHOWN = contract.show as Record<string, { id: string; kind: string; state: string; session: string; lines: string[] }>

export const listOf = (hasPc: boolean) => LIST.filter(row => hasPc || row.kind !== 'pc')

/** One detail answer with these lines and this state. */
export const showOf = (id: string, state: string, lines: string[], session = SESSION) => ({
  id,
  kind: 'bash',
  state,
  session,
  lines,
})
