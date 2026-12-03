import { expect, mock, test } from 'claude-code/testing'

import { parseArgs, USAGE } from '../hooks/parse'
import {
  afterRule,
  buildPrompt,
  DENY_REASON,
  frontmatterOf,
  HANDLING_NOTE,
  isCapFull,
  isEditCall,
  noteReport,
  pickModel,
  READ_ONLY_RULE,
  skillOf,
  slugOf,
  WRITE_RULE,
} from '../hooks/plan'
import { agentFile, BRIEF, BRIEF_PATH, fail, HOME, ok, SESSION, skillText } from './fixture'

type Body = Extract<Parameters<typeof test>[1], (...args: any[]) => unknown>
type Kit = Parameters<Body>[0]
type On = Parameters<Body>[1]
type RunInput = Parameters<Kit['command']['run']>[0]

type Arrange = {
  /** path → text; a path missing here does not exist. */
  files?: Record<string, string>
  /** argv joined by spaces → answer; anything else fails. */
  git?: Record<string, ReturnType<typeof ok>>
  /** What the next spawns answer, in order. */
  spawns?: ({ agentId: string } | { deny: string })[]
  /** Agent ids the mod already tracks (the kit's spawn answer carries none). */
  running?: string[]
  /** Of those, the ones started without `--edits`. */
  readOnly?: string[]
}

function arrange(on: On, { files = {}, git = {}, spawns = [{ agentId: 'agent-1' }], running = [], readOnly = [] }: Arrange = {}) {
  const held: Record<string, string[]> = { running, readOnly }
  const toasts: string[] = []
  const spawned: Record<string, unknown>[] = []
  const ran: string[] = []
  const queue = [...spawns]
  const known = { [BRIEF_PATH]: BRIEF, ...files }
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('env.get', (_$, e) => ({ value: (e as { name: string }).name === 'HOME' ? HOME : undefined }) as never)
  on('process.hookEnv', () => ({ value: { CLAUDE_CODE_SESSION_ID: SESSION } }) as never)
  on('fs.exists', (_$, e) => ({ value: (e as { path: string }).path in known }) as never)
  on('fs.read', (_$, e) => ({ value: known[(e as { path: string }).path as keyof typeof known] ?? '' }) as never)
  mock.clock(on)
  on('ui.toast', (_$, e) => {
    toasts.push(JSON.stringify(e))

    return { value: undefined } as never
  })
  // Nothing beneath the mod answers a report; a foreign one comes back as the mod passed it.
  on('agent.report', (_$, e) => ({ text: (e as { text: string }).text }) as never)
  // Nothing beneath the mod answers a tool check; whatever reaches here is allowed.
  on('tool.check', () => ({ decision: 'allow' }) as never)
  on('state.get', (_$, e) => ({ value: { value: held[(e as unknown as { key: string }).key] ?? [] } }) as never)
  on('state.set', (_$, e) => {
    const { key, value } = e as unknown as { key: string; value: string[] }
    held[key] = value

    return { value: undefined } as never
  })
  on('process.run', (_$, e) => {
    const key = e.argv.join(' ')
    ran.push(key)

    return { value: git[key] ?? ok() } as never
  })
  on('agent.spawn', (_$, e) => {
    spawned.push(e as unknown as Record<string, unknown>)
    const next = queue.shift() ?? { agentId: `agent-${spawned.length}` }

    // The spawn hook answers with the spawn's own result, not a { value } wrapper.
    return ('deny' in next ? next : { model: 'claude-x', ...next }) as never
  })

  return { toasts, spawned, ran, held }
}

const run = ($: Kit, args: string) => $.command.run({ command: 'subagent', args } as RunInput)

// ---- parse -----------------------------------------------------------------

test('parseArgs takes the flags off the front and keeps the task verbatim', () => {
  expect(parseArgs('--wt --edits --model opus @~/a.md fix  the thing --edits')).toEqual({
    value: { model: 'opus', isWorktree: true, mayEdit: true, agentFile: '~/a.md', task: 'fix  the thing --edits' },
    error: null,
  })
  expect(parseArgs('/explain x')).toEqual({
    value: { model: null, isWorktree: false, mayEdit: false, agentFile: null, task: '/explain x' },
    error: null,
  })
})

test('parseArgs gives the usage for an empty task and refuses an unknown model', () => {
  expect(parseArgs('')).toEqual({ value: null, error: USAGE })
  expect(parseArgs('--wt   ')).toEqual({ value: null, error: USAGE })
  expect(parseArgs('--model gpt do it').error).toContain('--model takes one of')
  expect(parseArgs('--model').error).toContain('--model takes one of')
})

// ---- pure rules ------------------------------------------------------------

test('the model pick follows --model, then the agent file, else sonnet', () => {
  expect(pickModel('haiku', 'opus')).toBe('haiku')
  expect(pickModel(null, 'opus')).toBe('opus')
  expect(pickModel(null, '')).toBe('sonnet')
  expect(pickModel(null, null)).toBe('sonnet')
})

test('an edit call is a file tool, an fs.write, or a shell call the engine does not mark read-only', () => {
  expect(isEditCall({ tool: 'Edit' })).toBe(true)
  expect(isEditCall({ tool: 'Write' })).toBe(true)
  expect(isEditCall({ tool: 'NotebookEdit' })).toBe(true)
  expect(isEditCall({ tool: 'Agent' })).toBe(true)
  expect(isEditCall({ tool: 'Workflow' })).toBe(true)
  expect(isEditCall({ tool: 'mcp__x__save', op: 'fs.write' })).toBe(true)
  expect(isEditCall({ tool: 'Bash' })).toBe(true)
  expect(isEditCall({ tool: 'Bash', isReadOnly: true })).toBe(false)
  expect(isEditCall({ tool: 'Read', op: 'fs.read', isReadOnly: true })).toBe(false)
  expect(isEditCall({ tool: 'Grep' })).toBe(false)
})

test('a skill name is read from the task and checked before any path is built', () => {
  expect(skillOf('/explain x')).toEqual({ name: 'explain', isBad: false })
  expect(skillOf('/plugin:thing x')).toEqual({ name: 'plugin:thing', isBad: false })
  expect(skillOf('/../../etc/passwd')?.isBad).toBe(true)
  expect(skillOf('/Bad_Name')?.isBad).toBe(true)
  expect(skillOf('just text')).toBeNull()
})

test('the slug is [a-z0-9-], at most 40 characters, and never empty', () => {
  expect(slugOf('Fix the $(rm -rf /) bug; now')).toBe('fix-the-rm-rf-bug-now')
  expect(slugOf('x'.repeat(100))).toHaveLength(40)
  expect(slugOf('-- ;; --')).toBe('task')
  expect(slugOf('a'.repeat(39) + '!!b')).toMatch(/^[a-z0-9-]+$/)
})

test('the prompt drops the brief header, adds the write and read-only rules before Task: and keeps the task last', () => {
  const prompt = buildPrompt({ brief: BRIEF, context: '[worktree-context]\nrepo-root=/w', mayEdit: false, task: 'do $(x); y' })
  expect(prompt).not.toContain('Standing brief')
  expect(prompt).not.toContain('\n---\n')
  expect(prompt.indexOf(WRITE_RULE)).toBeGreaterThan(prompt.indexOf('You are a sub-agent'))
  expect(prompt.indexOf(READ_ONLY_RULE)).toBeGreaterThan(prompt.indexOf(WRITE_RULE))
  expect(prompt.indexOf('[worktree-context]')).toBeGreaterThan(prompt.indexOf(READ_ONLY_RULE))
  expect(prompt.endsWith('Task:\ndo $(x); y')).toBe(true)
  expect(afterRule(BRIEF)).toContain('You are a sub-agent')
  expect(buildPrompt({ brief: BRIEF, context: null, mayEdit: true, task: 'x' })).not.toContain(READ_ONLY_RULE)
})

test('frontmatter reads quoted and plain values and stops at the second rule', () => {
  expect(frontmatterOf(skillText(true))['disable-model-invocation']).toBe('true')
  expect(frontmatterOf(skillText(false))['disable-model-invocation']).toBeUndefined()
  expect(frontmatterOf('no frontmatter')).toEqual({})
})

test('the cap counts running and reserved launches', () => {
  expect(isCapFull(4, 0)).toBe(false)
  expect(isCapFull(4, 1)).toBe(true)
  expect(isCapFull(5, 0)).toBe(true)
})

// ---- command ---------------------------------------------------------------

test('an empty task toasts the usage and spawns nothing', async ($, on) => {
  const { toasts, spawned } = arrange(on)
  expect(await run($, '  ')).toEqual({})
  expect(toasts[0]).toContain('usage: /subagent')
  expect(spawned).toHaveLength(0)
})

test('a plain task launches read-only on sonnet in place with the brief and both rules', async ($, on) => {
  const { toasts, spawned } = arrange(on)
  expect(await run($, 'list the files')).toEqual({})
  expect(spawned).toHaveLength(1)
  expect(spawned[0]).toMatchObject({ model: 'sonnet', description: 'list the files' })
  expect(spawned[0]).not.toHaveProperty('cwd')
  expect(String(spawned[0]?.prompt)).toContain(WRITE_RULE)
  expect(String(spawned[0]?.prompt)).toContain(READ_ONLY_RULE)
  expect(String(spawned[0]?.prompt).endsWith('Task:\nlist the files')).toBe(true)
  expect(toasts[0]).toContain('sonnet · in place · read-only')
})

test('--edits drops the read-only rule; --model still wins over the sonnet default', async ($, on) => {
  const { toasts, spawned } = arrange(on, { files: { [`${HOME}/.claude/skills/code-review/SKILL.md`]: skillText(false) } })
  await run($, '--edits fix the typo')
  await run($, '/code-review 123')
  await run($, '--model opus /code-review 123')
  expect(String(spawned[0]?.prompt)).not.toContain(READ_ONLY_RULE)
  expect(toasts[0]).toContain('sonnet · in place · may edit')
  expect(spawned[1]).toMatchObject({ model: 'sonnet' })
  expect(spawned[2]).toMatchObject({ model: 'opus' })
})

test('a read-only agent is denied file-changing calls; an --edits agent and the main session are not', async ($, on) => {
  arrange(on, { running: ['ro', 'rw'], readOnly: ['ro'] })
  const check = (agentId: string | undefined, tool: string, isReadOnly?: true) =>
    $.tool.check({ tool, input: {}, tool_use_id: 't', ...(agentId === undefined ? {} : { agentId }), ...(isReadOnly ? { isReadOnly } : {}) } as never)
  expect(await check('ro', 'Edit')).toMatchObject({ decision: 'deny', reason: DENY_REASON })
  expect(await check('ro', 'Write')).toMatchObject({ decision: 'deny' })
  expect(await check('ro', 'Bash')).toMatchObject({ decision: 'deny' })
  expect(await check('ro', 'Bash', true)).toMatchObject({ decision: 'allow' })
  expect(await check('ro', 'Read', true)).toMatchObject({ decision: 'allow' })
  expect(await check('rw', 'Edit')).toMatchObject({ decision: 'allow' })
  expect(await check(undefined, 'Edit')).toMatchObject({ decision: 'allow' })
  // A report frees the agent: its id no longer gates anything.
  await $.agent.report({ agentId: 'ro', subagentType: 'general-purpose', status: 'completed', text: 'x' } as never)
  expect(await check('ro', 'Edit')).toMatchObject({ decision: 'allow' })
})

test('a user-only skill is refused and spawns nothing', async ($, on) => {
  const { toasts, spawned } = arrange(on, { files: { [`${HOME}/.claude/skills/pr-fix-pipeline/SKILL.md`]: skillText(true) } })
  await run($, '/pr-fix-pipeline x')
  expect(spawned).toHaveLength(0)
  expect(toasts[0]).toContain('user-only')
})

test('a normal skill launches; an unknown or plugin skill launches with a not-checked note', async ($, on) => {
  const { toasts, spawned } = arrange(on, { files: { [`${HOME}/.claude/skills/explain/SKILL.md`]: skillText(false) } })
  await run($, '/explain x')
  await run($, '/plugin:thing y')
  expect(spawned).toHaveLength(2)
  expect(toasts[0]).not.toContain('not checked')
  expect(toasts[1]).toContain('/plugin:thing not checked')
})

test('a bad skill name never reaches a path', async ($, on) => {
  const { spawned, toasts } = arrange(on)
  await run($, '/../../etc/passwd x')
  expect(spawned).toHaveLength(0)
  expect(toasts[0]).toContain('is not a skill name')
})

test('an agent file with a name sets the type and model; a missing file or one without name: is refused', async ($, on) => {
  const { spawned, toasts } = arrange(on, { files: { '/a/ok.md': agentFile('reviewer', 'opus'), '/a/noname.md': agentFile(null, null) } })
  await run($, '@/a/ok.md look')
  expect(spawned[0]).toMatchObject({ subagent_type: 'reviewer', model: 'opus' })
  await run($, '@/a/gone.md look')
  await run($, '@/a/noname.md look')
  expect(spawned).toHaveLength(1)
  expect(toasts[1]).toContain('missing or has no name:')
  expect(toasts[2]).toContain('missing or has no name:')
})

test('--wt makes a locked worktree from argv and passes its cwd', async ($, on) => {
  const task = '--wt-looking $(touch /tmp/x); -rf'
  const { ran, spawned } = arrange(on, { git: { 'git rev-parse --show-toplevel': ok('/r\n') } })
  await run($, `--wt ${task}`)
  const add = ran.find(one => one.includes('worktree add'))
  expect(add).toContain('git -C /r worktree add --lock --reason claude-skill:subagent ticket:none branch:subagent/wt-looking-touch-tmp-x-rf')
  expect(add).toContain(`session:${SESSION} --no-track -b subagent/wt-looking-touch-tmp-x-rf /r/.claude/worktrees/wt-looking-touch-tmp-x-rf HEAD`)
  expect(add).not.toContain('$(')
  expect(spawned[0]).toMatchObject({ cwd: '/r/.claude/worktrees/wt-looking-touch-tmp-x-rf' })
  expect(String(spawned[0]?.prompt)).toContain('repo-root=/r/.claude/worktrees/wt-looking-touch-tmp-x-rf')
})

test('--wt then a denied spawn unlocks and removes the worktree', async ($, on) => {
  const { ran, toasts } = arrange(on, { git: { 'git rev-parse --show-toplevel': ok('/r\n') }, spawns: [{ deny: 'no' }] })
  await run($, '--wt fix it')
  expect(ran).toContain('git -C /r worktree unlock /r/.claude/worktrees/fix-it')
  expect(ran).toContain('git -C /r worktree remove /r/.claude/worktrees/fix-it')
  expect(toasts.at(-1)).toContain('refused')
})

test('a failing git worktree add toasts and spawns nothing', async ($, on) => {
  const dir = '/r/.claude/worktrees/fix-it'
  const reason = `claude-skill:subagent ticket:none branch:subagent/fix-it started:1970-01-01 session:${SESSION}`
  const { spawned, toasts } = arrange(on, {
    git: {
      'git rev-parse --show-toplevel': ok('/r\n'),
      [`git -C /r worktree add --lock --reason ${reason} --no-track -b subagent/fix-it ${dir} HEAD`]: fail('fatal: boom'),
    },
  })
  await run($, '--wt fix it')
  expect(spawned).toHaveLength(0)
  expect(toasts.at(-1)).toContain('git worktree add failed')
})

test('the sixth agent is refused and a finished agent frees a slot', async ($, on) => {
  // The kit's spawn answer carries no agent id, so the five running agents are seeded as a launch would have tracked them.
  const { spawned, toasts } = arrange(on, { running: ['c1', 'c2', 'c3', 'c4', 'c5'] })
  await run($, 'task 6')
  expect(spawned).toHaveLength(0)
  expect(toasts.at(-1)).toContain('five agents are running')
  await $.agent.report({ agentId: 'c1', subagentType: 'general-purpose', status: 'completed', text: 'x' } as never)
  await run($, 'task 7')
  expect(spawned).toHaveLength(1)
})

// ---- report ----------------------------------------------------------------

test('an own report gets the handling note and is never consumed; a foreign one passes untouched', async ($, on) => {
  arrange(on, { running: ['mine'] })
  const own = await $.agent.report({ agentId: 'mine', subagentType: 'general-purpose', status: 'completed', text: 'result' } as never)
  expect(own).toEqual({ text: noteReport('result') })
  expect(own).not.toHaveProperty('consumed')
  expect(noteReport('result')).toContain(HANDLING_NOTE)
  const foreign = await $.agent.report({ agentId: 'other', subagentType: 'general-purpose', status: 'completed', text: 'theirs' } as never)
  expect(foreign).toEqual({ text: 'theirs' })
})
