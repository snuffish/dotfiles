import type { On } from 'claude-code'

import { mark, status, unmark, WAITING_TOOLS } from './mark'

export function register(on: On) {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'needs-me',
      description: "Show what the needs-me mod did last to this session's sidebar row (pin and 🔴 title)",
      immediate: true,
    })

    return next(e)
  })

  on('command.run', { command: 'needs-me' }, async $ => ({ text: await status($) }))

  // A finished main-agent turn waits for you; a stopped one means you are already here.
  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined && !e.isAborted) await mark($)

    return next(e)
  })

  // A question or a plan to approve also waits for you, inside the turn.
  on('tool.call', async ($, e, next) => {
    if (e.agentId !== undefined || !WAITING_TOOLS.includes(e.tool)) return next(e)
    await mark($)
    try {
      return await next(e)
    } finally {
      await unmark($)
    }
  })

  // A new main-agent turn means the session is working again. `prompt.submit` would miss the desktop app's
  // messages: it sends them over stream-json, not through the prompt's Enter path.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) await unmark($)

    return next(e)
  })
}
