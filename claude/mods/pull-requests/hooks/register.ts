import type { EngineInterface, On, Timer } from 'claude-code'

import type { AdoRepo, BrowserState, BrowseTab, LocalState, PrRemote, PrReport, PrRow } from '../types'
import { drawBand } from './band'
import { actionsFor, detailOf, EMPTY_BROWSER, neighborsOf, policiesOf, rowsFor, rowsOf } from './browse'
import { adoRepoOf, az, DEFAULT_BRANCHES, git, REPOSITORIES } from './commands'
import { descriptionWindowOf, drawPane, listWindowOf } from './pane'
import { azErrorOf, buildsOf, ciOf, nextStep, pickPr, threadsOf, withDescription, workItemsOf } from './status'

const REPORT = { plugin: 'pull-requests', key: 'report' } as const
const IS_EXPANDED = { plugin: 'pull-requests', key: 'isExpanded' } as const
const BROWSER = { plugin: 'pull-requests', key: 'browser' } as const

/** The /prs pane's id, and the list's age before opening the pane re-reads it. */
const PANE = 'prs'
const PANE_TITLE = 'Pull requests'
const LIST_MAX_AGE_MS = 2 * 60_000
/** How often the open pane redraws its "read 2m ago" and checks the list's age. */
const PANE_TICK_MS = 60_000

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
let paneTick: Timer | null = null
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

async function toggleExpanded($: EngineInterface) {
  const held = await $.state.get(IS_EXPANDED)
  await $.state.set(IS_EXPANDED, !(held.value ?? false), { ifVersion: held.version })
}

// ---- The /prs pane ----

/** Rows the pane had at its last drawing, so Up and Down move by one window. */
let paneRows = 30
const reading = new Set<string>()

async function browserOf($: EngineInterface): Promise<BrowserState> {
  return ((await $.state.get(BROWSER)).value ?? EMPTY_BROWSER) as BrowserState
}

/** Read, merge, write: every change to the pane's state goes through here. */
async function patch($: EngineInterface, change: (held: BrowserState) => Partial<BrowserState>) {
  const held = await browserOf($)
  await $.state.set(BROWSER, { ...held, ...change(held) })
}

/** The Azure DevOps repository of the session's checkout, on any branch; null outside GR.PRIIS. */
async function repoOf($: EngineInterface): Promise<{ repo: AdoRepo; root: string } | null> {
  const top = await $.process.run([...git.top], { cwd: await $.session.cwd(), timeoutMs: GIT_TIMEOUT_MS })
  if (top.exitCode !== 0) return null
  const root = top.stdout.trim()
  const origin = await $.process.run([...git.origin], { cwd: root, timeoutMs: GIT_TIMEOUT_MS })
  const repo = origin.exitCode === 0 ? adoRepoOf(origin.stdout) : null

  return repo !== null && REPOSITORIES.has(repo.repository) ? { repo, root } : null
}

/** Runs one named read at a time, with its name in the pane's header while it runs. */
async function once($: EngineInterface, name: string, label: string, read: () => Promise<void>) {
  if (reading.has(name)) return
  reading.add(name)
  await patch($, () => ({ loading: label }))
  try {
    await read()
  } finally {
    reading.delete(name)
    await patch($, () => ({ loading: reading.size > 0 ? 'reading' : null }))
  }
}

async function readMe($: EngineInterface, at: { repo: AdoRepo; root: string }) {
  const run = await $.process.run([...az.me(at.repo)], { cwd: at.root, timeoutMs: AZ_TIMEOUT_MS })
  const id = run.exitCode === 0 ? run.stdout.trim() : ''
  await patch($, () => ({ me: /^[0-9a-f-]{36}$/i.test(id) ? id : null }))
}

async function readList($: EngineInterface, at: { repo: AdoRepo; root: string }, which: 'active' | 'completed') {
  await once($, `list:${which}`, `reading ${which}`, async () => {
    const run = await $.process.run([...az.list(at.repo, which)], { cwd: at.root, timeoutMs: AZ_TIMEOUT_MS })
    const fetchedAt = await $.clock.now()
    const read =
      run.exitCode === 0
        ? { rows: rowsOf(run.stdout), error: null, fetchedAt }
        : { rows: [], error: azErrorOf(run.stderr ?? ''), fetchedAt }
    await patch($, () => (which === 'active' ? { active: read } : { completed: read }))
  })
}

async function readDetail($: EngineInterface, at: { repo: AdoRepo; root: string }, row: PrRow) {
  await once($, `detail:${row.id}`, `reading !${row.id}`, async () => {
    const options = { cwd: at.root, timeoutMs: AZ_TIMEOUT_MS }
    const [shown, policies, workItems, threads] = await Promise.all([
      $.process.run([...az.show(at.repo, row.id)], options),
      $.process.run([...az.policies(at.repo, row.id)], options),
      $.process.run([...az.workItems(at.repo, row.id)], options),
      $.process.run([...az.threads(at.repo, row.id)], options),
    ])
    const detail = detailOf(at.repo, row, shown.exitCode === 0 ? shown.stdout : '', {
      policies: policies.exitCode === 0 ? policiesOf(policies.stdout) : [],
      workItems: workItems.exitCode === 0 ? workItemsOf(workItems.stdout) : [],
      threads: threads.exitCode === 0 ? threadsOf(threads.stdout) : { open: 0, resolved: 0 },
    })
    await patch($, held => ({
      detail: shown.exitCode === 0 ? detail : { ...detail, error: azErrorOf(shown.stderr ?? '') },
      // The list read has no thread counts: keep each detail's, for the cards.
      openThreads: threads.exitCode === 0 ? { ...held.openThreads, [String(row.id)]: detail.openThreads } : held.openThreads,
    }))
  })
}

const rowById = (state: BrowserState, id: number) =>
  state.active?.rows.find(one => one.id === id) ?? state.completed?.rows.find(one => one.id === id) ?? null

/** Re-reads what the pane shows: the user id until known, the tab's list, and the open PR. */
async function refreshPane($: EngineInterface, at: { repo: AdoRepo; root: string }, isForced: boolean) {
  const state = await browserOf($)
  const which = state.tab === 'completed' ? 'completed' : 'active'
  const read = state[which]
  const reads: Promise<void>[] = []
  if (state.me === null) reads.push(readMe($, at))
  if (isForced || read === null || (await $.clock.now()) - read.fetchedAt >= LIST_MAX_AGE_MS) reads.push(readList($, at, which))
  const row = state.selected === null ? null : rowById(state, state.selected)
  if (row !== null && (isForced || state.detail?.id !== row.id)) reads.push(readDetail($, at, row))
  await Promise.all(reads)
}

async function openPr($: EngineInterface, at: { repo: AdoRepo; root: string } | null, state: BrowserState, id: number) {
  await patch($, () => ({ selected: id, descriptionTop: 0 }))
  const row = rowById(state, id)
  if (at !== null && row !== null) await readDetail($, at, row)
}

/**
 * While the pane is open, once a minute: redraw ("read 2m ago") and re-read
 * the list once it is LIST_MAX_AGE_MS old. Stops when the pane is gone; skips
 * while it is hidden.
 */
async function paneTickOnce($: EngineInterface, at: { repo: AdoRepo; root: string }, paneId: string) {
  try {
    const pane = (await $.ui.panes()).find(one => one.id === paneId)
    if (pane === undefined) {
      paneTick?.cancel()
      paneTick = null

      return
    }
    if (!pane.isShown) return
    const now = await $.clock.now()
    await patch($, () => ({ clockAt: now }))
    await refreshPane($, at, false)
  } catch {
    paneTick?.cancel()
    paneTick = null
  }
}

const branchOf = async ($: EngineInterface) => (((await $.state.get(REPORT)).value ?? null) as PrReport | null)?.local.branch ?? null

/** One press in the pane, by the pressed element's key. */
async function press($: EngineInterface, key: string) {
  const at = await repoOf($)
  const [, kind = '', arg = ''] = key.split(':')
  const state = await browserOf($)
  const listSize = listWindowOf(paneRows)
  const descriptionSize = descriptionWindowOf()

  switch (kind) {
    case 'go-review':
    case 'tab': {
      const tab = kind === 'go-review' ? 'review' : (arg as BrowseTab)
      await patch($, () => ({ tab, top: 0 }))
      if (at !== null) await refreshPane($, at, false)
      break
    }
    case 'drafts':
      await patch($, held => ({ isDraftsHidden: !held.isDraftsHidden, top: 0 }))
      break
    case 'label': {
      // Labels may hold a colon: the rest of the key is the label.
      const label = key.split(':').slice(2).join(':')
      await patch($, held => ({ label: held.label === label ? null : label, top: 0 }))
      break
    }
    case 'up':
      await patch($, held => ({ top: Math.max(0, held.top - listSize) }))
      break
    case 'down':
      await patch($, held => ({ top: Math.min(Math.max(0, rowsFor(held).length - listSize), held.top + listSize) }))
      break
    case 'open':
      await openPr($, at, state, Number(arg))
      break
    case 'prev':
    case 'next': {
      if (state.selected === null) break
      const near = neighborsOf(state, state.selected)
      const id = kind === 'prev' ? near.prev : near.next
      if (id === null) break
      await openPr($, at, state, id)
      // Keep the list's window on the PR, so Back lands next to it.
      const index = rowsFor(state).findIndex(one => one.id === id)
      await patch($, held => ({ top: index < held.top || index >= held.top + listSize ? Math.max(0, index - listSize + 1) : held.top }))
      break
    }
    case 'back':
      await patch($, () => ({ selected: null }))
      break
    case 'desc-up':
      await patch($, held => ({ descriptionTop: Math.max(0, held.descriptionTop - descriptionSize) }))
      break
    case 'desc-down':
      await patch($, held => ({ descriptionTop: held.descriptionTop + descriptionSize }))
      break
    case 'act': {
      if (state.detail === null || state.detail.id !== state.selected) break
      const action = actionsFor(state.detail, await branchOf($)).find(one => one.key === arg)
      if (action !== undefined) await $.prompt.fill({ text: action.prompt })
      break
    }
    case 'refresh':
      if (at !== null) await refreshPane($, at, true)
      break
  }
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
      description: "Open the Pull requests pane: GR.PRIIS's PRs by tab, and one PR's checks, policies, reviewers and description",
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
    // The pane draws at once; the reads fill it in as they land.
    void refreshPane($, at, false).catch(() => undefined)
    paneTick?.cancel()
    const paneId = 'id' in opened && typeof opened.id === 'string' ? opened.id : PANE
    paneTick = $.clock.every(PANE_TICK_MS, () => void paneTickOnce($, at, paneId))

    return {}
  })

  on('ui.press', { plugin: 'pull-requests', element: /^prs:/ }, async ($, e) => {
    try {
      await press($, e.element)
    } catch (error) {
      await patch($, () => ({ loading: `failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 60) }))
    }

    return { element: e.element }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    paneRows = e.props.scroll?.bodyRows ?? paneRows

    return drawPane({ Box, Button, Text }, await browserOf($), {
      bodyColumns: e.props.bodyColumns,
      bodyRows: paneRows,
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
