import type { Model } from '../types'

/** MY-RULES.md: at most five agents at once. */
export const MAX_RUNNING = 5
const SLUG_MAX = 40
const SKILL_NAME = /^[a-z0-9:_-]+$/
const VERIFY_SKILLS: readonly string[] = ['spec-verification', 'verify-assumptions']

/** Added to every brief: the parent, not the agent, runs outward writes after the user's go-ahead. */
export const WRITE_RULE = [
  '## Outward writes',
  '',
  'Before any write to a PR or a tracker (a description, a comment or thread, a status, a work item), stop. Put the exact command or the full body in your report; the parent runs it after the user says so.',
].join('\n')

/** `/skill args` → the skill's name, or null for free text. `bad` marks a name that must not reach a path. */
export function skillOf(task: string): { name: string; isBad: boolean } | null {
  const match = /^\/(\S+)/.exec(task)
  if (match === null) return null
  const name = match[1] ?? ''

  return { name, isBad: !SKILL_NAME.test(name) }
}

/** Frontmatter keys of a SKILL.md or an agent file: the lines between the first two `---` lines. */
export function frontmatterOf(text: string): Record<string, string> {
  const lines = text.split('\n')
  if (lines[0]?.trim() !== '---') return {}
  const fields: Record<string, string> = {}
  for (const line of lines.slice(1)) {
    if (line.trim() === '---') break
    const match = /^([A-Za-z-]+):\s*(.*)$/.exec(line)
    if (match !== null) fields[match[1] ?? ''] = (match[2] ?? '').trim().replace(/^["']|["']$/g, '')
  }

  return fields
}

const isReviewSkill = (name: string) => name.includes('review') || VERIFY_SKILLS.includes(name)

/**
 * `--model` wins, then the agent file's `model:`, then a review or verify skill keeps the session model
 * (null: pass none, the engine falls back to `inherit`), else sonnet.
 */
export function pickModel(flag: Model | null, fileModel: string | null, skill: string | null): string | null {
  if (flag !== null) return flag
  if (fileModel !== null && fileModel !== '') return fileModel
  if (skill !== null && isReviewSkill(skill)) return null

  return 'sonnet'
}

/** True when another agent may not start; `reserved` counts launches still waiting for the engine. */
export const isCapFull = (running: number, reserved: number) => running + reserved >= MAX_RUNNING

/** `[a-z0-9-]`, at most 40 characters; the task text is untrusted and never reaches a path as it is. */
export function slugOf(task: string): string {
  const slug = task
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/g, '')

  return slug === '' ? 'task' : slug
}

/** The brief as `on_pc.py after_rule` reads it: everything after the first `---` line, rules dropped. */
export function afterRule(text: string): string {
  const parts = text.split('\n---\n')
  const body = parts.length > 1 ? parts.slice(1).join('\n') : text

  return body.trim()
}

export type PromptParts = { brief: string; context: string | null; task: string }

/** The brief, the write rule, the worktree block when there is one, then `Task:` with the task last. */
export function buildPrompt({ brief, context, task }: PromptParts): string {
  const body = afterRule(brief).replace(/\n*Task:\s*$/, '')

  return [body, WRITE_RULE, ...(context === null ? [] : [context]), `Task:\n${task}`].join('\n\n')
}

/** Said once under each own report: the main model otherwise reads it as noise. */
export const HANDLING_NOTE = [
  'Handling note from /subagent: the user started this agent with /subagent; it is not noise.',
  '- Re-open every cited `path:line` before relaying it; drop what does not hold.',
  '- `BLOCKED:` → a go-ahead (commit, push, PR or tracker write) goes to the user through AskUserQuestion; anything else, answer from code or ask the user.',
  '- A drafted PR or tracker write: ask the user, then run it.',
  '- Drop any "Reply `/proceed`" gate line the agent printed: that gate is not open here.',
].join('\n')

export const noteReport = (text: string) => `${text}\n\n${HANDLING_NOTE}`

export type Launch = { model: string | null; where: string; mayDo: string }

/** The one launch line for the toast. */
export const launchLine = ({ model, where, mayDo }: Launch) => `subagent: ${model ?? 'session model'} · ${where} · ${mayDo}`
