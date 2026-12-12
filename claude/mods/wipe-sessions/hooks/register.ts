import type { On } from 'claude-code'

import { wipe } from './wipe'

export function register(on: On) {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'wipe-sessions',
      description: 'Desktop sessions: bare shows what would happen; ram | archive | delete | all frees idle processes, archives idle sessions (unpinned first), deletes archived ones (no model context)',
      immediate: true,
    })

    return next(e)
  })

  on('command.run', { command: 'wipe-sessions' }, async ($, e) => ({ text: await wipe($, e.args) }))
}
