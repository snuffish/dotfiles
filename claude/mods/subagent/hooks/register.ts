import type { On } from 'claude-code'

import { forget, launch } from './launch'
import { noteReport } from './plan'

export function register(on: On) {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'subagent',
      description: 'Start one background sub-agent now, even while a turn runs: standing brief, model pick, optional worktree',
      argumentHint: '[--model opus|sonnet|haiku|fable] [--wt] [@<agent-file>] <task | /skill args>',
      immediate: true,
    })

    return next(e)
  })

  on('command.run', { command: 'subagent' }, async ($, e) => launch($, e.args))

  // Only an agent this mod started gets the note; any other report passes untouched.
  on('agent.report', async ($, e, next) => {
    if (!(await forget($, e.agentId))) return next(e)

    return { text: noteReport(e.text) }
  })
}
