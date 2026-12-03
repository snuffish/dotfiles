import type { Model, Parsed } from '../types'

export const USAGE = 'usage: /subagent [--model opus|sonnet|haiku|fable] [--edits] [--wt] [@<agent-file>] <task | /skill args>'

const MODELS: readonly string[] = ['opus', 'sonnet', 'haiku', 'fable']

export type Parse = { value: Parsed; error: null } | { value: null; error: string }

const fail = (error: string): Parse => ({ value: null, error })

/**
 * Takes `--model <m>`, `--edits`, `--wt` and `@<agent-file>` off the front of the line; what remains is
 * the task, verbatim. Options after the first word of the task belong to the task.
 */
export function parseArgs(line: string): Parse {
  let rest = line.trim()
  let model: Model | null = null
  let isWorktree = false
  let mayEdit = false
  let agentFile: string | null = null
  for (;;) {
    const word = /^(\S+)\s*/.exec(rest)
    if (word === null) break
    const [whole, token = ''] = word
    if (token === '--wt') {
      isWorktree = true
      rest = rest.slice(whole.length)
    } else if (token === '--edits') {
      mayEdit = true
      rest = rest.slice(whole.length)
    } else if (token === '--model') {
      const value = /^\S+\s+(\S+)\s*/.exec(rest)?.[1] ?? ''
      if (!MODELS.includes(value)) return fail(`--model takes one of ${MODELS.join(', ')}`)
      model = value as Model
      rest = rest.replace(/^\S+\s+\S+\s*/, '')
    } else if (token.startsWith('@') && token.length > 1) {
      agentFile = token.slice(1)
      rest = rest.slice(whole.length)
    } else {
      break
    }
  }
  if (rest === '') return fail(USAGE)

  return { value: { model, isWorktree, mayEdit, agentFile, task: rest }, error: null }
}
