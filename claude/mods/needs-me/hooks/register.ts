import type { On } from 'claude-code'

import { endsOnQuestion, isAppTurn, logCheck, show, status, WAITING_TOOLS } from './mark'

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

  // Temporary: log each permission check's values (`logCheck` in mark.ts) to learn which ones mean a prompt.
  on('tool.check', async ($, e, next) => {
    const startedAt = await $.clock.now()
    const got = await next(e)
    await logCheck($, {
      event: 'check',
      tool: e.tool,
      op: e.op,
      approver: e.approver,
      isReadOnly: e.isReadOnly,
      agentId: e.agentId,
      ceiling: e.ceiling,
      decision: got.decision,
      reason: got.reason,
      rule: got.rule,
      hook: got.hook,
      setting: got.setting,
      ms: (await $.clock.now()) - startedAt,
    })

    return got
  })

  // A turn that ends on a question waits for you; any other end, a stopped turn included, is done.
  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) await show($, !e.isAborted && endsOnQuestion(e.answer) ? 'waiting' : 'done')

    return next(e)
  })

  // A question or a plan to approve waits for you inside the turn; the turn goes on working once you answer.
  on('tool.call', async ($, e, next) => {
    await logCheck($, { event: 'call', tool: e.tool, agentId: e.agentId })
    if (e.agentId !== undefined || !WAITING_TOOLS.includes(e.tool)) return next(e)
    await show($, 'waiting')
    try {
      return await next(e)
    } finally {
      await show($, 'working')
    }
  })
}
