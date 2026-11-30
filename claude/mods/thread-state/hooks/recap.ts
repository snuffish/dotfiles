import type { Plan, Recap } from '../types'

/**
 * The /state answer's six lines: read from Claude's answer when you ran /state,
 * or written by a Haiku call from the transcript's tail and the task list. Pure.
 */

const FIELDS = { doing: 'Doing', step: 'Step', done: 'Done', status: 'Status', eta: 'ETA', next: 'Next' } as const

type Fields = Pick<Recap, keyof typeof FIELDS>

/** The six `Label: value` lines, wherever they sit in the text (code fence or not); null unless Doing and Next are there. */
export function parseRecap(text: string): Fields | null {
  const found: Partial<Fields> = {}
  for (const [key, label] of Object.entries(FIELDS) as [keyof Fields, string][]) {
    const line = new RegExp(`^[\\s>*_\`-]*${label}\\*{0,2}:\\*{0,2}\\s*(.+?)\\s*$`, 'mi').exec(text)
    const value = line?.[1]?.replace(/[*_`]+$/, '').trim()
    if (value) found[key] = value
  }
  if (!found.doing || !found.next) return null

  return {
    doing: found.doing,
    step: found.step ?? 'no plan',
    done: found.done ?? 'no plan',
    status: found.status ?? 'unknown',
    eta: found.eta ?? 'unknown',
    next: found.next,
  }
}

/** The /state skill's instructions (~/.terminal/skills/state/SKILL.md), for a model that reads another session's transcript. */
export const SYSTEM = `You recap a coding session between a user and an AI agent. From the transcript tail and the task list, remind the user in plain english what the thread is doing, how far along it is, and what's next. Answer in exactly this shape and nothing else:

Doing: …
Step: N of M, <current phase/step> → last: <final phase/step>
Done: ~N%
Status: on track / blocked on X / waiting on you for X
ETA: …
Next: …

- Step: name the plan phase or to-do item in progress, its number out of the total, and the last one. With no task list, write "no plan".
- Done: finished items against the total. With no task list, write "no plan".
- ETA: base it on the work left, e.g. "2 steps left". Write "unknown" when you can't tell. Never give a clock time.
- Status: if the next step needs the user (an approval, a run they must do, a review, a question the agent asked), say so.
Be extremely concise: each line under 80 characters.`

const MARK = { done: '✓', doing: '▸', todo: '○', dropped: '✗' } as const

export function planText(plan: Plan | null): string {
  if (plan === null) return 'Task list: none'
  const title = plan.name === '' ? plan.source : `${plan.source} "${plan.name}"`

  return [`Task list (${title}):`, ...plan.tasks.map((one, index) => `${index + 1}. ${MARK[one.status]} ${one.title} (${one.status})`)].join('\n')
}

export type Turn = { role: string; text: string; tools: number }

const CLIP = 700
const TAIL = 30

/** The newest turns, each clipped, oldest first. */
export function transcriptText(turns: readonly Turn[]): string {
  return turns
    .filter(one => one.text.trim() !== '' || one.tools > 0)
    .slice(-TAIL)
    .map(one => {
      const text = one.text.trim().replace(/\s+/g, ' ')
      const clipped = text.length > CLIP ? `${text.slice(0, CLIP)}…` : text
      const tools = one.tools > 0 ? ` [${one.tools} tool call${one.tools === 1 ? '' : 's'}]` : ''

      return `${one.role}: ${clipped}${tools}`
    })
    .join('\n')
}

export function recapPrompt(turns: readonly Turn[], plan: Plan | null): string {
  return `${planText(plan)}\n\nTranscript tail (oldest first):\n${transcriptText(turns)}\n\nWrite the recap now.`
}
