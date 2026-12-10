import type { On } from 'claude-code'

import { endsOnQuestion, isAppTurn, isAskingPermission, show, status, WAITING_TOOLS } from './mark'

export function register(on: On) {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'needs-me',
      description: "Show what the needs-me mod did last to this session's sidebar row (🔴🟡🟢 title, pin on 🔴🟢 until you act)",
      immediate: true,
    })

    return next(e)
  })

  on('command.run', { command: 'needs-me' }, async $ => ({ text: await status($) }))

  // `prompt.submit` would miss the desktop app's messages: it sends them over stream-json, not through the prompt's
  // Enter path. `turn.start` fires for every main-agent turn however its prompt arrived; a turn the app started keeps
  // the pin, since you have not acted yet.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) await show($, 'working', { isAppTurn: isAppTurn(e.text) })

    return next(e)
  })

  // A tool call that stops for your permission waits for you, whichever agent made it. No event fires when you answer:
  // the next tool call to finish turns the row 🟡 again (`tool.call` below).
  on('classic.PermissionRequest', async ($, e, next) => {
    await show($, 'waiting', { isPermission: true })

    return next(e)
  })

  // A turn that ends on a question waits for you; any other end, a stopped turn included, is done.
  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) await show($, !e.isAborted && endsOnQuestion(e.answer) ? 'waiting' : 'done')

    return next(e)
  })

  // A question or a plan to approve waits for you inside the turn; the turn goes on working once you answer. Any
  // finished tool call also ends a permission prompt's 🔴.
  on('tool.call', async ($, e, next) => {
    const isQuestion = e.agentId === undefined && WAITING_TOOLS.includes(e.tool)
    if (isQuestion) await show($, 'waiting')
    try {
      return await next(e)
    } finally {
      if (isQuestion || (await isAskingPermission($))) await show($, 'working')
    }
  })
}
