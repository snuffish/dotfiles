import type { On } from 'claude-code'

import { forget, isReadOnlyAgent, launch } from './launch'
import { DENY_REASON, isEditCall, noteReport } from './plan'

export function register(on: On) {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'subagent',
      description: 'Start one background sub-agent now, even while a turn runs: sonnet unless --model, read-only unless --edits, optional worktree',
      argumentHint: '[--model opus|sonnet|haiku|fable] [--edits] [--wt] [@<agent-file>] <task | /skill args>',
      immediate: true,
    })

    return next(e)
  })

  on('command.run', { command: 'subagent' }, async ($, e) => launch($, e.args))

  // An agent started without --edits may not change files; every other call goes on to the normal checks.
  on('tool.check', async ($, e, next) => {
    if (e.agentId === undefined || !isEditCall({ tool: e.tool, op: e.op, isReadOnly: e.isReadOnly })) return next(e)
    const isReadOnly = await isReadOnlyAgent($, e.agentId).catch(() => false)
    if (!isReadOnly) return next(e)

    return { decision: 'deny', reason: DENY_REASON }
  })

  // Only an agent this mod started gets the note; any other report passes untouched.
  on('agent.report', async ($, e, next) => {
    if (!(await forget($, e.agentId))) return next(e)

    return { text: noteReport(e.text) }
  })
}
