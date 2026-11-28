import type { EngineInterface, On, Timer } from 'claude-code'

import type { AdoRepo, LocalState, PrRemote, PrReport } from '../types'
import { drawBand } from './band'
import { adoRepoOf, az, DEFAULT_BRANCHES, git, REPOSITORIES } from './commands'
import {
  branchOf,
  browserOf,
  input,
  loadPrefs,
  PANE,
  PANE_TITLE,
  patch,
  press,
  refreshPane,
  repoOf,
  select,
  setPaneRows,
  getPaneRows,
  startPaneTick,
} from './control'
import { drawPane } from './pane'
import { azErrorOf, buildsOf, ciOf, nextStep, pickPr, threadsOf, withDescription, workItemsOf } from './status'

const REPORT = { plugin: 'pull-requests', key: 'report' } as const
const IS_EXPANDED = { plugin: 'pull-requests', key: 'isExpanded' } as const

const GIT_TIMEOUT_MS = 15_000
const AZ_TIMEOUT_MS = 45_000
/** git is cheap: every tick. */
const TICK_MS = 20_000
/** az costs a few seconds and a network round trip: this often at most while nothing changes. */
const REMOTE_MAX_AGE_MS = 5 * 60_000
/** While a build runs, the CI mark is read this often. */
const REMOTE_RUNNING_AGE_MS = 60_000
/** A Bash call that changes the branch or the PR re-reads it; after a push, both sides. */
const LOCAL_CHANGE = /\bgit\s+(commit|push|pull|merge|rebase|switch|checkout|reset|revert|cherry-pick|stash|add|restore|rm|mv)\b/
const REMOTE_CHANGE = /\bgit\s+push\b|\baz\s+(repos|pipelines|boards|devops)\b/

type Run = { exitCode: number; stdout: string; stderr?: string }

let tick: Timer | null = null
let pending: Timer | null = null
let isRefreshing = false
let isQueued = false
let wantsRemote = false
let lastRemoteKey = ''

const count = (run: Run) => (run.exitCode === 0 ? Number(run.stdout.trim()) || 0 : 0)

async function readLocal($: EngineInterface): Promise<{ repo: AdoRepo; local: LocalState } | null> {
  const cwd = await $.session.cwd()
  const top = await $.process.run([...git.top], { cwd, timeoutMs: GIT_TIMEOUT_MS })
  if (top.exitCode !== 0) return null
  const root = top.stdout.trim()
  const options = { cwd: root, timeoutMs: GIT_TIMEOUT_MS }
  const origin = await $.process.run([...git.origin], options)
  const repo = origin.exitCode === 0 ? adoRepoOf(origin.stdout) : null
  if (repo === null || !REPOSITORIES.has(repo.repository)) return null

  const [branch, head, status, upstream, ahead, commits, behindMain] = await Promise.all([
    $.process.run([...git.branch], options),
    $.process.run([...git.head], options),
    $.process.run([...git.status], options),
    $.process.run([...git.upstream], options),
    $.process.run([...git.ahead], options),
    $.process.run([...git.commits], options),
    $.process.run([...git.behindMain], options),
  ])
  const name = branch.exitCode === 0 ? branch.stdout.trim() : null

  return {
    repo,
    local: {
      root,
      branch: name,
      head: head.stdout.trim(),
      isDefaultBranch: name !== null && DEFAULT_BRANCHES.has(name),
      dirty: status.stdout.split('\n').filter(one => one.trim() !== '').length,
      ahead: upstream.exitCode === 0 ? count(ahead) : null,
      upstream: upstream.exitCode === 0 ? upstream.stdout.trim() : null,
      commits: count(commits),
      behindMain: count(behindMain),
    },
  }
}

async function readRemote($: EngineInterface, repo: AdoRepo, local: LocalState): Promise<PrRemote> {
  const options = { cwd: local.root, timeoutMs: AZ_TIMEOUT_MS }
  const empty = (error: string | null): PrRemote => ({
    pr: null,
    builds: [],
    ci: 'none',
    openThreads: 0,
    resolvedThreads: 0,
    workItems: [],
    isHeadMoved: false,
    error,
    fetchedAt: Date.now(),
  })
  if (local.branch === null) return empty(null)

  const prs = await $.process.run([...az.prs(repo, local.branch)], options)
  if (prs.exitCode !== 0) return empty(azErrorOf(prs.stderr ?? ''))
  const listed = pickPr(prs.stdout, repo)
  if (listed === null) return empty(null)

  const [shown, policies, workItems, threads, hasHead] = await Promise.all([
    $.process.run([...az.description(repo, listed.id)], options),
    $.process.run([...az.policies(repo, listed.id)], options),
    $.process.run([...az.workItems(repo, listed.id)], options),
    $.process.run([...az.threads(repo, listed.id)], options),
    listed.head === '' ? Promise.resolve({ exitCode: 0, stdout: '' }) : $.process.run([...git.hasCommit(listed.head)], options),
  ])
  const pr = shown.exitCode === 0 ? withDescription(listed, shown.stdout) : listed
  const builds = policies.exitCode === 0 ? buildsOf(policies.stdout) : []
  const counted = threads.exitCode === 0 ? threadsOf(threads.stdout) : { open: 0, resolved: 0 }

  return {
    pr,
    builds,
    ci: ciOf(builds),
    openThreads: counted.open,
    resolvedThreads: counted.resolved,
    workItems: workItems.exitCode === 0 ? workItemsOf(workItems.stdout) : [],
    // Only an active PR's head matters; the PR can only move ahead of a checkout that pushed to it.
    isHeadMoved: pr.status === 'active' && hasHead.exitCode !== 0,
    error: null,
    fetchedAt: Date.now(),
  }
}

/** Whether the az side is due: asked for, a different branch, old, or a build is running. */
function isRemoteDue(held: PrReport | null, key: string, nowMs: number): boolean {
  if (wantsRemote || held?.remote == null || key !== lastRemoteKey) return true
  const age = nowMs - held.remote.fetchedAt

  return age >= REMOTE_MAX_AGE_MS || (held.remote.ci === 'running' && age >= REMOTE_RUNNING_AGE_MS)
}

/** Reads git every time and az when due, then stores the report if it changed. */
async function refresh($: EngineInterface) {
  if (isRefreshing) {
    isQueued = true

    return
  }
  isRefreshing = true
  try {
    const read = await readLocal($)
    const held = ((await $.state.get(REPORT)).value ?? null) as PrReport | null
    let report: PrReport | null = null
    if (read !== null) {
      const key = `${read.local.root}\0${read.local.branch ?? ''}`
      let remote = held !== null && key === lastRemoteKey ? held.remote : null
      if (read.local.branch !== null && !read.local.isDefaultBranch && isRemoteDue(held, key, Date.now())) {
        wantsRemote = false
        lastRemoteKey = key
        remote = await readRemote($, read.repo, read.local)
      }
      report = { repo: read.repo, local: read.local, remote }
    }
    if (JSON.stringify(report) !== JSON.stringify(held)) await $.state.set(REPORT, report)
  } finally {
    isRefreshing = false
    if (isQueued) {
      isQueued = false
      void refresh($)
    }
  }
}

function schedule($: EngineInterface, delayMs: number, isRemote = false) {
  if (isRemote) wantsRemote = true
  pending?.cancel()
  pending = $.clock.after(delayMs, () => void refresh($))
}

/** A pane handler's failure, under the pane's header. */
async function failed($: EngineInterface, error: unknown) {
  await patch($, () => ({ loading: null, notice: { text: error instanceof Error ? error.message : String(error), tone: 'error' as const } }))
}

async function toggleExpanded($: EngineInterface) {
  const held = await $.state.get(IS_EXPANDED)
  await $.state.set(IS_EXPANDED, !(held.value ?? false), { ifVersion: held.version })
}

export function register(on: On) {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'pull-requests',
      description: "Open or close the details of this branch's pull request and re-read it from Azure DevOps",
      argumentHint: '[refresh]',
    })
    await $.command.register({
      name: 'prs',
      description:
        "Open the Pull requests pane: GR.PRIIS's PRs by tab, and one PR's checks, policies, threads, files and commits, with votes and other changes behind Confirm",
    })
    tick?.cancel()
    schedule($, 0, true)
    tick = $.clock.every(TICK_MS, () => void refresh($))

    return next(e)
  })

  on('command.run', { command: 'pull-requests' }, async ($, e, next) => {
    wantsRemote = true
    await refresh($)
    const report = ((await $.state.get(REPORT)).value ?? null) as PrReport | null
    if (report === null) return { text: 'pull-requests: not in a GR.PRIIS checkout.' }
    if (!/^\s*refresh\b/.test(e.args)) await toggleExpanded($)

    return {}
  })

  on('command.run', { command: 'prs' }, async $ => {
    const at = await repoOf($)
    if (at === null) return { text: 'prs: not in a GR.PRIIS checkout.' }
    const opened = await $.ui.open({ id: PANE, title: PANE_TITLE })
    await loadPrefs($)
    // The pane draws at once; the reads fill it in as they land.
    void refreshPane($, at, false).catch(() => undefined)
    startPaneTick($, at, 'id' in opened && typeof opened.id === 'string' ? opened.id : PANE)

    return {}
  })

  on('ui.press', { plugin: 'pull-requests', element: /^prs:/ }, async ($, e) => {
    try {
      await press($, e.element)
    } catch (error) {
      await failed($, error)
    }

    return { element: e.element }
  })

  on('ui.input', { plugin: 'pull-requests', element: /^prs:/ }, async ($, e) => {
    try {
      await input($, e.element, e.kind, e.value)
    } catch (error) {
      await failed($, error)
    }

    return { element: e.element, value: e.value }
  })

  on('ui.select', { plugin: 'pull-requests', element: /^prs:/ }, async ($, e) => {
    try {
      await select($, e.element, e.value)
    } catch (error) {
      await failed($, error)
    }

    return { element: e.element, value: e.value }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Input, Link, Markdown, Select, Text } = $.ui.resolve(e)
    setPaneRows(e.props.scroll?.bodyRows ?? getPaneRows())

    return drawPane({ Box, Button, Input, Link, Markdown, Select, Text }, await browserOf($), {
      bodyColumns: e.props.bodyColumns,
      bodyRows: getPaneRows(),
      nowMs: await $.clock.now(),
      branch: await branchOf($),
    })
  })

  on('turn.complete', ($, e, next) => {
    schedule($, 0)

    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    // Never let the band's bookkeeping fail a tool call.
    try {
      if (e.tool === 'Bash') {
        const command = e.command
        if (REMOTE_CHANGE.test(command)) schedule($, 3000, true)
        else if (LOCAL_CHANGE.test(command)) schedule($, 1500)
      } else if (e.tool === 'Edit' || e.tool === 'Write' || e.tool === 'NotebookEdit') {
        schedule($, 1500)
      }
    } catch {
      // The next tick reads the state anyway.
    }

    return ran
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    if (e.surface !== 'terminal' && e.surface !== 'desktop') return next(e)
    const report = ((await $.state.get(REPORT)).value ?? null) as PrReport | null
    if (report === null || report.local.branch === null || report.local.isDefaultBranch) return next(e)
    const isOpen = (await $.state.get(IS_EXPANDED)).value ?? false
    const { Box, Button, Text } = $.ui.resolve(e)

    return drawBand(
      { Box, Button, Text },
      report,
      nextStep(report),
      { isOpen, surface: e.surface, bodyColumns: e.props.bodyColumns, nowMs: Date.now() },
      {
        toggle: () => void toggleExpanded($),
        fill: text => void $.prompt.fill({ text }).catch(() => undefined),
        refresh: () => schedule($, 0, true),
      },
    )
  })
}
