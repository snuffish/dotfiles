import type { EngineInterface } from 'claude-code'

import { parseArgs } from './parse'
import { buildPrompt, frontmatterOf, isCapFull, launchLine, pickModel, skillOf, slugOf } from './plan'

/** Agents this mod started and has not seen report; the report hook frees a slot. */
const RUNNING = { plugin: 'subagent', key: 'running' } as const
/** The running agents started without `--edits`; the `tool.check` hook denies their file-changing calls. */
const READ_ONLY = { plugin: 'subagent', key: 'readOnly' } as const
/** Launches that passed the cap check and wait for the engine; counted so two quick commands cannot both pass. */
let reserved = 0

async function idsOf($: EngineInterface): Promise<string[]> {
  return ((await $.state.get(RUNNING)).value ?? []) as string[]
}

async function readOnlyIds($: EngineInterface): Promise<string[]> {
  return ((await $.state.get(READ_ONLY)).value ?? []) as string[]
}

export async function isOwn($: EngineInterface, agentId: string): Promise<boolean> {
  return (await idsOf($)).includes(agentId)
}

/** True for an agent this mod started without `--edits` that has not reported yet. */
export async function isReadOnlyAgent($: EngineInterface, agentId: string): Promise<boolean> {
  return (await readOnlyIds($)).includes(agentId)
}

/** Takes the agent off both lists; true when it was one of ours. */
export async function forget($: EngineInterface, agentId: string): Promise<boolean> {
  const ids = await idsOf($)
  if (!ids.includes(agentId)) return false
  await $.state.set(RUNNING, ids.filter(one => one !== agentId))
  const readOnly = await readOnlyIds($)
  if (readOnly.includes(agentId)) await $.state.set(READ_ONLY, readOnly.filter(one => one !== agentId))

  return true
}

async function track($: EngineInterface, agentId: string, mayEdit: boolean) {
  // Read-only first: the agent's first tool call must already find it on the list.
  if (!mayEdit) await $.state.set(READ_ONLY, [...(await readOnlyIds($)), agentId])
  await $.state.set(RUNNING, [...(await idsOf($)), agentId])
}

const BRIEF = '.claude/skills/subagent/brief.md'
const textOf = (value: unknown): string | null => (typeof value === 'string' ? value : null)

type Run = { exitCode: number; stdout: string; stderr: string }

/** One git command by argv; the task text never reaches a shell. */
async function git($: EngineInterface, args: string[]): Promise<Run> {
  const run = await $.process.run(['git', ...args], { timeoutMs: 20_000 })

  return { exitCode: run.exitCode, stdout: run.stdout ?? '', stderr: run.stderr ?? '' }
}

async function readText($: EngineInterface, path: string): Promise<string | null> {
  try {
    if (!(await $.fs.exists(path))) return null

    return textOf(await $.fs.read(path))
  } catch {
    return null
  }
}

async function refuse($: EngineInterface, text: string) {
  await $.ui.toast(`subagent: ${text}`)

  return {}
}

type Tree = { dir: string; branch: string; context: string }

/**
 * Copied from `git-worktrees` › Workspace Lifecycle (a mod cannot load Modules): a locked workspace
 * worktree under `<repo>/.claude/worktrees/`, on a new branch made with `--no-track`.
 */
async function makeTree($: EngineInterface, slug: string, sessionId: string): Promise<Tree | string> {
  const top = await git($, ['rev-parse', '--show-toplevel'])
  if (top.exitCode !== 0) return 'not inside a git repository'
  const repo = top.stdout.trim()
  const dir = `${repo}/.claude/worktrees/${slug}`
  const branch = `subagent/${slug}`
  const day = new Date(await $.clock.now()).toISOString().slice(0, 10)
  const reason = `claude-skill:subagent ticket:none branch:${branch} started:${day} session:${sessionId}`
  await git($, ['-C', repo, 'worktree', 'prune'])
  const added = await git($, ['-C', repo, 'worktree', 'add', '--lock', '--reason', reason, '--no-track', '-b', branch, dir, 'HEAD'])
  if (added.exitCode !== 0) return `git worktree add failed: ${added.stderr.trim().split('\n')[0] ?? ''}`
  const context = [
    '[worktree-context]',
    `repo=${repo.split('/').pop() ?? ''}`,
    'mode=workspace',
    `repo-root=${dir}`,
    'workspace-path=',
    `main-checkout=${repo}`,
    `branch=${branch}`,
    'base=HEAD',
    '',
    'Work only under `repo-root`; never touch `main-checkout`; report paths relative to `repo-root`.',
  ].join('\n')

  return { dir, branch, context }
}

/** The spawn was denied after the tree was made: leave nothing behind. */
async function dropTree($: EngineInterface, tree: Tree) {
  const repo = tree.dir.replace(/\/\.claude\/worktrees\/[^/]+$/, '')
  await git($, ['-C', repo, 'worktree', 'unlock', tree.dir])
  await git($, ['-C', repo, 'worktree', 'remove', tree.dir])
  await git($, ['-C', repo, 'branch', '-d', tree.branch])
}

type Checked = { fileName: string | null; fileModel: string | null; note: string | null } | string

/** Refuses a user-only `/skill` and an agent file with no `name:`; an unknown skill launches with a note. */
async function check($: EngineInterface, home: string, task: string, agentFile: string | null): Promise<Checked> {
  const skill = skillOf(task)
  let note: string | null = null
  if (skill !== null) {
    if (skill.isBad) return `${skill.name.slice(0, 40).replace(/[^\w:.-]/g, '?')} is not a skill name`
    const text = skill.name.includes(':') ? null : await readText($, `${home}/.claude/skills/${skill.name}/SKILL.md`)
    if (text === null) note = `/${skill.name} not checked`
    else if (frontmatterOf(text)['disable-model-invocation'] === 'true') return `/${skill.name} is user-only: a sub-agent cannot run it; run it in the main session`
  }
  let fileName: string | null = null
  let fileModel: string | null = null
  if (agentFile !== null) {
    const path = agentFile.startsWith('~/') ? `${home}/${agentFile.slice(2)}` : agentFile
    const text = await readText($, path)
    const fields = text === null ? {} : frontmatterOf(text)
    if (fields.name === undefined || fields.name === '') return `agent file ${agentFile.slice(0, 80)} is missing or has no name:`
    fileName = fields.name
    fileModel = fields.model ?? null
  }

  return { fileName, fileModel, note }
}

/** `/subagent <line>`: validate, take a slot, make the tree, spawn; every refusal is a toast and no model turn. */
export async function launch($: EngineInterface, line: string) {
  const parsed = parseArgs(line)
  if (parsed.error !== null) return refuse($, parsed.error)
  const { model, isWorktree, mayEdit, agentFile, task } = parsed.value
  if (isCapFull((await idsOf($)).length, reserved)) return refuse($, 'five agents are running; wait for one to finish')
  reserved += 1
  let tree: Tree | null = null
  try {
    const home = (await $.env.get('HOME')) ?? ''
    if (home === '') return await refuse($, 'cannot find the home folder')
    const checked = await check($, home, task, agentFile)
    if (typeof checked === 'string') return await refuse($, checked)
    const brief = await readText($, `${home}/${BRIEF}`)
    if (brief === null) return await refuse($, `cannot read ${BRIEF}`)
    if (isWorktree) {
      // The lock reason carries the session so wt-sweep and the statusline know the owner. The engine's own
      // env has no session id (claude 2.1.333); the env it gives hooks and tools does.
      const hookEnv = await $.process.hookEnv()
      const sessionId = hookEnv.CLAUDE_CODE_SESSION_ID ?? hookEnv.CLAUDE_SESSION_ID ?? ''
      if (!/^[0-9a-f-]{8,40}$/.test(sessionId)) return await refuse($, 'cannot read the session id for the worktree lock')
      const made = await makeTree($, slugOf(task), sessionId)
      if (typeof made === 'string') return await refuse($, made)
      tree = made
    }
    const picked = pickModel(model, checked.fileModel)
    const prompt = buildPrompt({ brief, context: tree?.context ?? null, mayEdit, task })
    const got = await $.agent.spawn({
      prompt,
      description: task.slice(0, 60),
      model: picked,
      ...(checked.fileName === null ? {} : { subagentType: checked.fileName }),
      ...(tree === null ? {} : { cwd: tree.dir }),
    })
    if ('deny' in got) {
      if (tree !== null) await dropTree($, tree)
      tree = null

      return await refuse($, `the engine refused the agent: ${String(got.deny).slice(0, 120)}`)
    }
    // Without an id the agent still runs; only its slot and its handling note are lost.
    if (typeof got.agentId === 'string') await track($, got.agentId, mayEdit)
    const where = tree === null ? 'in place' : `worktree ${tree.dir}`
    const mayDo = !mayEdit ? 'read-only' : tree === null ? 'may edit' : 'may edit in the worktree'
    await $.ui.toast(`${launchLine({ model: picked, where, mayDo })}${checked.note === null ? '' : ` · ${checked.note}`}`)

    return {}
  } catch (error) {
    if (tree !== null) await dropTree($, tree).catch(() => undefined)

    return await refuse($, error instanceof Error ? error.message : String(error))
  } finally {
    reserved -= 1
  }
}
