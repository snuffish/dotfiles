import type { EngineInterface, Timer } from 'claude-code'

import type { AdoRepo, BrowserState, BrowseTab, DetailTab, PanePrefs, PaneForm, PendingWrite, PrDetail, PrReport, PrRow } from '../types'
import {
  commitsOf,
  contextOf,
  diffLinesOf,
  enrichmentOf,
  failedStepsOf,
  filesOf,
  gitPr,
  logTailOf,
  type RestCall,
  type RestResult,
  repoMetaOf,
  skillGapsWiql,
  threadsOfRest,
  titleSearchWiql,
  tokenArgv,
  urls,
} from './ado'
import { actionsFor, checksOf, DEFAULT_PREFS, detailOf, EMPTY_BROWSER, neighborsOf, policiesOf, rowsFor, rowsOf, statusOfTab } from './browse'
import { adoRepoOf, az, git, REPOSITORIES } from './commands'
import { shownThreadsOf } from './detail'
import { listWindowOf } from './pane'
import { branchInfoOf, isChoreOf, PO, prefilledDescriptionOf, suggestedTitleOf, WAITING_LABEL } from './priis'
import { azErrorOf, threadsOf, workItemsOf } from './status'
import { restErrorOf, runWrite, searchWorkItems } from './writes'

/**
 * The /prs pane's behaviour: its reads (az for the lists and the PR, REST for
 * threads, logs, enrichment and work items, git for files and commits), and
 * the answer to every press, input and select by its key. Writes are only
 * stored as `pending` here and sent from `confirm`.
 */

const BROWSER = { plugin: 'pull-requests', key: 'browser' } as const
const REPORT = { plugin: 'pull-requests', key: 'report' } as const
const PREFS_KEY = 'prefs'

export const PANE = 'prs'
export const PANE_TITLE = 'Pull requests'
const LIST_MAX_AGE_MS = 2 * 60_000
/** How often the open pane redraws its "read 2m ago", checks the list's age and polls a running build. */
export const PANE_TICK_MS = 20_000
/** While a policy runs, the open PR is read this often (the Antigravity browser's polling). */
const DETAIL_POLL_MS = 20_000
/** A PR's CI, threads and work items in the list are read again after this long. */
const ENRICH_MAX_AGE_MS = 30_000
const ENRICH_CONCURRENCY = 5

const GIT_TIMEOUT_MS = 15_000
const FETCH_TIMEOUT_MS = 60_000
const AZ_TIMEOUT_MS = 45_000

export type At = { repo: AdoRepo; root: string }

/** Rows the pane had at its last drawing, so Up and Down move by one window. */
let paneRows = 30
export const setPaneRows = (rows: number) => {
  paneRows = rows
}
export const getPaneRows = () => paneRows

let paneTick: Timer | null = null
const reading = new Set<string>()
let token: { value: string; expiresAt: number } | null = null
let meta: { key: string; value: { repoId: string; projectId: string } } | null = null

export async function browserOf($: EngineInterface): Promise<BrowserState> {
  const held = ((await $.state.get(BROWSER)).value ?? null) as Partial<BrowserState> | null

  // State from an older version of the mod lacks the newer fields.
  return { ...EMPTY_BROWSER, ...(held ?? {}) }
}

/** Read, merge, write: every change to the pane's state goes through here. */
export async function patch($: EngineInterface, change: (held: BrowserState) => Partial<BrowserState>) {
  const held = await browserOf($)
  await $.state.set(BROWSER, { ...held, ...change(held) })
}

export async function branchOf($: EngineInterface) {
  return (((await $.state.get(REPORT)).value ?? null) as PrReport | null)?.local.branch ?? null
}

/** The Azure DevOps repository of the session's checkout, on any branch; null outside GR.PRIIS. */
export async function repoOf($: EngineInterface): Promise<At | null> {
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

// ---- REST ----

/** An Azure DevOps token from `az`, kept until two minutes before it expires. */
async function tokenOf($: EngineInterface, at: At, isFresh: boolean): Promise<string | null> {
  const now = await $.clock.now()
  if (!isFresh && token !== null && token.expiresAt > now) return token.value
  const run = await $.process.run([...tokenArgv], { cwd: at.root, timeoutMs: AZ_TIMEOUT_MS })
  if (run.exitCode !== 0) return null
  try {
    const parsed = JSON.parse(run.stdout) as { token?: unknown; expires?: unknown }
    if (typeof parsed.token !== 'string' || parsed.token === '') return null
    const expires = Number(parsed.expires)
    token = { value: parsed.token, expiresAt: Number.isFinite(expires) && expires > 0 ? expires * 1000 - 120_000 : now + 10 * 60_000 }

    return token.value
  } catch {
    return null
  }
}

/** One REST call with the az token; a 401 gets one fresh token and a retry. */
export async function rest($: EngineInterface, at: At, call: RestCall): Promise<RestResult> {
  const send = async (value: string): Promise<RestResult> => {
    const headers: Record<string, string> = { Authorization: `Bearer ${value}`, Accept: call.isText ? 'text/plain' : 'application/json' }
    if (call.body !== undefined) headers['Content-Type'] = call.contentType ?? 'application/json'
    const response = await $.http.fetch(call.url, {
      method: call.method,
      headers,
      ...(call.body === undefined ? {} : { body: JSON.stringify(call.body) }),
    })
    const text = response.text
    let json: unknown = null
    if (!call.isText && text !== '') {
      try {
        json = JSON.parse(text)
      } catch {
        json = null
      }
    }

    return { ok: response.ok, status: response.status, json, text }
  }
  let value = await tokenOf($, at, false)
  if (value === null) return { ok: false, status: 401, json: null, text: 'az: not signed in (az login)' }
  let result = await send(value)
  if (result.status === 401) {
    value = await tokenOf($, at, true)
    if (value !== null) result = await send(value)
  }

  return result
}

async function metaOf($: EngineInterface, at: At) {
  const key = `${at.repo.org}/${at.repo.project}/${at.repo.repository}`
  if (meta?.key === key) return meta.value
  const read = await rest($, at, { method: 'GET', url: urls.repoMeta(at.repo) })
  const value = read.ok ? repoMetaOf(read.json) : null
  if (value === null) throw new Error(read.ok ? 'The repository id could not be read' : restErrorOf(read))
  meta = { key, value }

  return value
}

function git$($: EngineInterface, at: At, argv: readonly string[], timeoutMs = GIT_TIMEOUT_MS) {
  return $.process.run([...argv], { cwd: at.root, timeoutMs })
}

// ---- reads ----

async function readMe($: EngineInterface, at: At) {
  const run = await $.process.run([...az.me(at.repo)], { cwd: at.root, timeoutMs: AZ_TIMEOUT_MS })
  const id = run.exitCode === 0 ? run.stdout.trim() : ''
  await patch($, () => ({ me: /^[0-9a-f-]{36}$/i.test(id) ? id : null }))
}

async function readList($: EngineInterface, at: At, which: 'active' | 'completed' | 'abandoned') {
  await once($, `list:${which}`, `reading ${which}`, async () => {
    const run = await $.process.run([...az.list(at.repo, which)], { cwd: at.root, timeoutMs: AZ_TIMEOUT_MS })
    const fetchedAt = await $.clock.now()
    const read =
      run.exitCode === 0 ? { rows: rowsOf(run.stdout), error: null, fetchedAt } : { rows: [], error: azErrorOf(run.stderr ?? ''), fetchedAt }
    await patch($, () => ({ [which]: read }))
  })
  if (which === 'active') void enrich($, at).catch(() => undefined)
}

/**
 * The Antigravity browser's list enrichment: per active PR, its CI, open
 * human threads and linked work items, five PRs at a time, kept 30 seconds.
 */
async function enrich($: EngineInterface, at: At) {
  await once($, 'enrich', 'reading CI', async () => {
    const state = await browserOf($)
    const now = await $.clock.now()
    const due = (state.active?.rows ?? []).filter(row => {
      const held = state.enrichment[String(row.id)]

      return held === undefined || now - held.fetchedAt >= ENRICH_MAX_AGE_MS
    })
    if (due.length === 0) return
    const ids = await metaOf($, at)
    const queue = [...due]
    const worker = async () => {
      for (let row = queue.shift(); row !== undefined; row = queue.shift()) {
        const [evaluations, threads, items] = await Promise.all([
          rest($, at, { method: 'GET', url: urls.evaluations(at.repo, ids.projectId, row.id) }),
          rest($, at, { method: 'GET', url: urls.threads(at.repo, row.id) }),
          rest($, at, { method: 'GET', url: urls.prWorkItems(at.repo, row.id) }),
        ])
        if (!evaluations.ok && !threads.ok && !items.ok) continue
        const one = enrichmentOf(evaluations.json, threads.json, items.json, await $.clock.now())
        const id = String(row.id)
        await patch($, held => ({ enrichment: { ...held.enrichment, [id]: one } }))
      }
    }
    await Promise.all(Array.from({ length: Math.min(ENRICH_CONCURRENCY, queue.length) }, worker))
  })
}

async function readDetail($: EngineInterface, at: At, row: PrRow) {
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
    const fetchedAt = await $.clock.now()
    await patch($, held => ({
      detail: shown.exitCode === 0 ? { ...detail, fetchedAt } : { ...detail, fetchedAt, error: azErrorOf(shown.stderr ?? '') },
      // The list read has no thread counts: keep each detail's, for the cards.
      openThreads: threads.exitCode === 0 ? { ...held.openThreads, [String(row.id)]: detail.openThreads } : held.openThreads,
    }))
  })
}

/** The PR's threads (REST) and its files and commits (git, from refs/pull/<id>/merge). */
async function readExtra($: EngineInterface, at: At, id: number) {
  await once($, `extra:${id}`, `reading !${id} threads and files`, async () => {
    await patch($, held => (held.extra?.id === id ? {} : { extra: { id, threads: null, mergeSha: '', files: null, commits: null, error: null }, file: null, diff: null }))
    const threadsRead = rest($, at, { method: 'GET', url: urls.threads(at.repo, id) })
    const fetched = await git$($, at, gitPr.fetch(id), FETCH_TIMEOUT_MS)
    const sha = fetched.exitCode === 0 ? (await git$($, at, gitPr.fetched)).stdout.trim() : ''
    let files = null
    let commits = null
    if (sha !== '') {
      const [names, counts, log] = await Promise.all([git$($, at, gitPr.nameStatus(sha)), git$($, at, gitPr.numstat(sha)), git$($, at, gitPr.commits(sha))])
      files = names.exitCode === 0 ? filesOf(names.stdout, counts.stdout) : []
      commits = log.exitCode === 0 ? commitsOf(log.stdout) : []
    }
    const threads = await threadsRead
    const errors = [
      threads.ok ? '' : `Threads: ${restErrorOf(threads)}`,
      sha !== '' ? '' : `Files: git fetch of refs/pull/${id}/merge failed${fetched.stderr ? ` (${(fetched.stderr ?? '').split('\n')[0]})` : ''}`,
    ].filter(one => one !== '')
    await patch($, held =>
      held.selected !== id
        ? {}
        : {
            extra: {
              id,
              threads: threads.ok ? threadsOfRest(threads.json) : [],
              mergeSha: sha,
              files: files ?? [],
              commits: commits ?? [],
              error: errors.length === 0 ? null : errors.join(' · '),
            },
          },
    )
  })
}

async function readDiff($: EngineInterface, at: At, path: string) {
  const state = await browserOf($)
  const sha = state.extra?.mergeSha ?? ''
  await patch($, () => ({ file: path, diff: { path, lines: null, error: null } }))
  if (sha === '') {
    await patch($, () => ({ diff: { path, lines: null, error: 'The PR merge ref is not fetched yet' } }))

    return
  }
  const run = await git$($, at, gitPr.diff(sha, path))
  await patch($, held =>
    held.file !== path
      ? {}
      : { diff: run.exitCode === 0 ? { path, lines: diffLinesOf(run.stdout), error: null } : { path, lines: null, error: (run.stderr ?? 'git diff failed').split('\n')[0] ?? '' } },
  )
}

/** The failed steps of a build and the tail of each one's log (pr_get_build_failure). */
async function readFailure($: EngineInterface, at: At, buildId: number) {
  await once($, `failure:${buildId}`, `reading build ${buildId}`, async () => {
    const timeline = await rest($, at, { method: 'GET', url: urls.timeline(at.repo, buildId) })
    const failure = !timeline.ok
      ? { buildId, steps: [], error: restErrorOf(timeline) }
      : {
          buildId,
          error: null,
          steps: await Promise.all(
            failedStepsOf(timeline.json).map(async step => {
              const log = step.logId === null ? null : await rest($, at, { method: 'GET', url: urls.log(at.repo, buildId, step.logId), isText: true })

              return { name: step.name, result: step.result, issues: step.issues, logTail: log?.ok ? logTailOf(log.text) : [] }
            }),
          ),
        }
    await patch($, held => ({ failures: { ...held.failures, [String(buildId)]: failure } }))
  })
}

const rowById = (state: BrowserState, id: number) =>
  state.active?.rows.find(one => one.id === id) ??
  state.completed?.rows.find(one => one.id === id) ??
  state.abandoned?.rows.find(one => one.id === id) ??
  null

/** Re-reads what the pane shows: the user id until known, the tab's list, and the open PR. */
export async function refreshPane($: EngineInterface, at: At, isForced: boolean) {
  const state = await browserOf($)
  const which = statusOfTab(state.tab)
  const read = state[which]
  const reads: Promise<void>[] = []
  if (state.me === null) reads.push(readMe($, at))
  const now = await $.clock.now()
  if (isForced || read === null || now - read.fetchedAt >= LIST_MAX_AGE_MS) reads.push(readList($, at, which))
  const row = state.selected === null ? null : rowById(state, state.selected)
  if (row !== null) {
    const isRunning = state.detail?.id === row.id && state.detail.policies.some(one => one.status === 'running' || one.status === 'queued')
    const isPollDue = isRunning && state.detail !== null && now - state.detail.fetchedAt >= DETAIL_POLL_MS
    if (isForced || state.detail?.id !== row.id || isPollDue) reads.push(readDetail($, at, row))
    if (isForced && state.extra?.id === row.id) reads.push(readExtra($, at, row.id))
  }
  await Promise.all(reads)
}

async function openPr($: EngineInterface, at: At | null, state: BrowserState, id: number) {
  await patch($, held => ({ selected: id, form: null, pending: null, notice: null, ...(held.extra?.id === id ? {} : { extra: null, file: null, diff: null }) }))
  const row = rowById(state, id)
  if (at === null || row === null) return
  await readDetail($, at, row)
  // Threads, files and commits feed the tabs and the label check; read them behind the Overview.
  void readExtra($, at, id).catch(() => undefined)
}

/** Loads the saved prefs into the pane state. */
export async function loadPrefs($: EngineInterface) {
  try {
    const saved = (await $.store.get(PREFS_KEY)) as Partial<PanePrefs> | undefined
    if (saved && typeof saved === 'object') await patch($, () => ({ prefs: { ...DEFAULT_PREFS, ...saved } }))
  } catch {
    // No store: the defaults stand.
  }
}

async function savePrefs($: EngineInterface, change: (prefs: PanePrefs) => Partial<PanePrefs>) {
  let next: PanePrefs = DEFAULT_PREFS
  await patch($, held => {
    next = { ...held.prefs, ...change(held.prefs) }

    return { prefs: next }
  })
  try {
    await $.store.set(PREFS_KEY, next)
  } catch {
    // Kept for this session only.
  }
}

/**
 * While the pane is open, every PANE_TICK_MS: redraw ("read 2m ago"), re-read
 * the list once it is LIST_MAX_AGE_MS old and poll the open PR while a build
 * runs. Stops when the pane is gone; skips while it is hidden.
 */
async function paneTickOnce($: EngineInterface, at: At, paneId: string) {
  try {
    const pane = (await $.ui.panes()).find(one => one.id === paneId)
    if (pane === undefined) {
      stopPaneTick()

      return
    }
    if (!pane.isShown) return
    const now = await $.clock.now()
    await patch($, () => ({ clockAt: now }))
    await refreshPane($, at, false)
  } catch {
    stopPaneTick()
  }
}

export function startPaneTick($: EngineInterface, at: At, paneId: string) {
  paneTick?.cancel()
  paneTick = $.clock.every(PANE_TICK_MS, () => void paneTickOnce($, at, paneId))
}

function stopPaneTick() {
  paneTick?.cancel()
  paneTick = null
}

// ---- writes ----

const detailOfState = (state: BrowserState): PrDetail | null => (state.detail !== null && state.detail.id === state.selected ? state.detail : null)

async function ask($: EngineInterface, write: PendingWrite, change: Partial<BrowserState> = {}) {
  await patch($, () => ({ pending: write, notice: null, ...change }))
}

/** Sends the waiting write, then re-reads what it changed. */
async function confirm($: EngineInterface, at: At) {
  const state = await browserOf($)
  const write = state.pending
  if (write === null) return
  await patch($, () => ({ loading: 'sending' }))
  try {
    const text = await runWrite(write, {
      repo: at.repo,
      rest: call => rest($, at, call),
      me: state.me,
      detail: detailOfState(state),
      completion: state.completion,
      meta: () => metaOf($, at),
      git: argv => git$($, at, argv, FETCH_TIMEOUT_MS),
    })
    const prId = write.kind === 'create-pr' ? Number(/!(\d+)/.exec(text)?.[1] ?? 0) : 'id' in write ? write.id : 0
    await patch($, held => {
      const enrichment = { ...held.enrichment }
      delete enrichment[String(prId)]

      return { pending: null, form: null, loading: null, notice: { text, tone: 'success' }, enrichment }
    })
    if (write.kind === 'push') return
    await readList($, at, 'active')
    const after = await browserOf($)
    if (write.kind === 'create-pr' && prId > 0) await openPr($, at, after, prId)
    else if (after.selected !== null) {
      const row = rowById(after, after.selected)
      if (row !== null) await readDetail($, at, row)
      if (['reply', 'thread', 'thread-status'].includes(write.kind) && after.selected !== null) {
        await patch($, held => (held.extra === null ? {} : { extra: { ...held.extra, threads: null } }))
        reading.delete(`extra:${after.selected}`)
        await readExtra($, at, after.selected)
      }
    }
  } catch (error) {
    await patch($, () => ({ loading: null, notice: { text: error instanceof Error ? error.message : String(error), tone: 'error' } }))
  }
}

async function copy($: EngineInterface, text: string, shown = text) {
  try {
    await $.ui.copy({ text })
    await patch($, () => ({ notice: { text: `Copied: ${shown}`, tone: 'success' } }))
  } catch {
    await patch($, () => ({ notice: { text: `Copy failed; the text is: ${shown}`, tone: 'error' } }))
  }
}

/** The work-item form, as the browser opens it: a Task titled after the PR, and for a chore the sprint's skill-gaps story as parent. */
async function openWorkItemForm($: EngineInterface, at: At, detail: PrDetail) {
  const title = detail.title.replace(/^#\d+:\s*/, '').replace(/^Chore:\s*/i, '')
  await patch($, () => ({ form: { kind: 'work-item', id: detail.id, mode: 'create', parentId: '', title, query: '', hits: null, appendResolved: true } }))
  if (isChoreOf(detail.source, detail.title)) await findSkillGaps($, at, false)
}

async function findSkillGaps($: EngineInterface, at: At, isAsked: boolean) {
  try {
    const hits = await searchWorkItems({ repo: at.repo, rest: call => rest($, at, call) }, 'skill-gaps', () => skillGapsWiql(at.repo.project))
    const one = hits.length === 1 ? hits[0] : undefined
    if (one !== undefined) {
      await patch($, held => (held.form?.kind === 'work-item' ? { form: { ...held.form, parentId: String(one.id) }, notice: { text: `Found skill-gaps story #${one.id}`, tone: 'success' } } : {}))
    } else if (isAsked) {
      await patch($, () => ({ notice: { text: hits.length === 0 ? 'No sprint skill-gaps story found' : `${hits.length} skill-gaps stories: type the parent id`, tone: 'error' } }))
    }
  } catch (error) {
    if (isAsked) await patch($, () => ({ notice: { text: error instanceof Error ? error.message : String(error), tone: 'error' } }))
  }
}

/** The New PR form, filled in from this checkout as the browser does (pr_local_git inspect). */
async function openNewPrForm($: EngineInterface, at: At) {
  const branch = (await branchOf($)) ?? ''
  const info = branchInfoOf(branch)
  const report = ((await $.state.get(REPORT)).value ?? null) as PrReport | null
  const [changed, template] = await Promise.all([git$($, at, gitPr.changedSinceMain), git$($, at, gitPr.template)])
  const paths = changed.exitCode === 0 ? changed.stdout.split('\n').filter(one => one.trim() !== '') : []
  const isBug = info.prefix === 'bugfix' || info.prefix === 'hotfix'
  const labels = [...new Set(paths.flatMap(one => (one.startsWith('backend/') ? ['Backend'] : one.startsWith('frontend/') ? ['Frontend'] : one.startsWith('docs-app/') ? ['Docs'] : [])))]
  if (isBug) labels.push('Bugfix')
  const notes = [
    report?.local.upstream === null ? 'The branch has no upstream on origin: push it first.' : '',
    (report?.local.ahead ?? 0) > 0 ? `${report?.local.ahead} local commit(s) not pushed.` : '',
    (report?.local.dirty ?? 0) > 0 ? `${report?.local.dirty} uncommitted file(s).` : '',
  ].filter(one => one !== '')
  await patch($, () => ({
    form: {
      kind: 'new-pr',
      source: branch,
      target: 'main',
      title: suggestedTitleOf(branch),
      description: prefilledDescriptionOf(template.exitCode === 0 ? template.stdout : '', info.workItemId, isBug, labels),
      workItemId: info.workItemId === null ? '' : String(info.workItemId),
      isDraft: true,
      labels,
      note: notes.join(' '),
    },
    pending: null,
  }))
}

const formOf = <K extends PaneForm['kind']>(state: BrowserState, kind: K) =>
  state.form?.kind === kind ? (state.form as Extract<PaneForm, { kind: K }>) : null

/** One press in the pane, by the pressed element's key. */
export async function press($: EngineInterface, key: string) {
  const at = await repoOf($)
  const parts = key.split(':')
  const kind = parts[1] ?? ''
  const arg = parts[2] ?? ''
  // Labels and paths may hold a colon: the rest of the key is the value.
  const rest3 = parts.slice(2).join(':')
  const state = await browserOf($)
  const detail = detailOfState(state)
  const listSize = listWindowOf(paneRows)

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
    case 'label':
      await patch($, held => ({ label: held.label === rest3 ? null : rest3, top: 0 }))
      break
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
      await patch($, () => ({ selected: null, form: null, pending: null, notice: null }))
      break
    case 'act': {
      if (detail === null) break
      const action = actionsFor(detail, await branchOf($)).find(one => one.key === arg)
      if (action !== undefined) await $.prompt.fill({ text: action.prompt })
      break
    }
    case 'refresh':
      if (at !== null) await refreshPane($, at, true)
      break
    case 'notice-close':
      await patch($, () => ({ notice: null }))
      break
    case 'settings':
      await patch($, held => ({ form: held.form?.kind === 'settings' ? null : { kind: 'settings' }, pending: null }))
      break
    case 'new-pr':
      if (at !== null) await openNewPrForm($, at)
      break
    case 'form-close':
      await patch($, () => ({ form: null }))
      break
    case 'cancel':
      await patch($, () => ({ pending: null }))
      break
    case 'confirm':
      if (at !== null) await confirm($, at)
      break
    case 'detail-tab':
      await patch($, () => ({ detailTab: arg as DetailTab }))
      if (at !== null && state.selected !== null && state.extra?.id !== state.selected) await readExtra($, at, state.selected)
      break
    case 'switch': {
      const row = state.selected === null ? null : (detail ?? rowById(state, state.selected))
      if (row !== null) await copy($, `git fetch origin && git switch ${row.source}`)
      break
    }
    case 'copy-context':
      if (detail !== null) await copy($, contextOf(detail, state.extra?.id === detail.id ? state.extra.threads : null), `the context of !${detail.id}`)
      break
    case 'copy-sha': {
      const commit = state.extra?.commits?.[Number(arg)]
      if (commit !== undefined) await copy($, commit.id, commit.id.slice(0, 7))
      break
    }
    case 'edit-title':
      if (detail !== null) await patch($, () => ({ form: { kind: 'title', id: detail.id, value: detail.title }, pending: null }))
      break
    case 'edit-description':
      if (detail !== null) await patch($, () => ({ form: { kind: 'description', id: detail.id, value: detail.description }, pending: null }))
      break
    case 'form': {
      // prs:form:po: the browser's "Insert PO mention".
      const form = formOf(state, 'description')
      if (arg === 'po' && form !== null) {
        const mention = form.value.includes(`@${PO.adoId}`) ? `${PO.name} (PO)` : `the PO @${PO.adoId}`
        await patch($, () => ({ form: { ...form, value: `${form.value}${form.value.endsWith(' ') || form.value === '' ? '' : ' '}${mention}` } }))
      }
      break
    }
    case 'draft': {
      if (detail === null) break
      const isPublish = detail.isDraft
      const isWiFormOpen = state.form?.kind === 'work-item' && state.form.id === detail.id
      // "Every PR has a work item": publishing without one opens the work-item form first; a second Publish goes ahead.
      if (isPublish && detail.workItems.length === 0 && !isChoreOf(detail.source, detail.title) && !isWiFormOpen && at !== null) {
        await openWorkItemForm($, at, detail)
        await patch($, () => ({ notice: { text: 'Every PR has a work item: link or create one, or press Publish again to publish without', tone: 'error' } }))
        break
      }
      await ask($, { kind: 'draft', id: detail.id, isDraft: !isPublish })
      break
    }
    case 'waiting':
      if (detail !== null) await ask($, { kind: 'label', id: detail.id, label: WAITING_LABEL, isAdd: !detail.labels.includes(WAITING_LABEL) })
      break
    case 'labels':
      if (detail !== null) await patch($, held => ({ form: held.form?.kind === 'labels' ? null : { kind: 'labels', id: detail.id, custom: '' }, pending: null }))
      break
    case 'label-toggle':
      if (detail !== null) await ask($, { kind: 'label', id: detail.id, label: rest3, isAdd: !detail.labels.includes(rest3) })
      break
    case 'autocomplete':
    case 'complete': {
      if (detail === null) break
      const completion = {
        mergeStrategy: state.prefs.mergeStrategy,
        deleteSourceBranch: state.prefs.deleteSourceBranch,
        transitionWorkItems: state.prefs.transitionWorkItems,
        message: `Merged PR ${detail.id}: ${detail.title}`,
      }
      await ask($, kind === 'complete' ? { kind: 'complete', id: detail.id } : { kind: 'autocomplete', id: detail.id, isSet: detail.autoCompleteBy === '' }, { completion })
      break
    }
    case 'completion':
      await patch($, held => ({
        completion:
          arg === 'delete'
            ? { ...held.completion, deleteSourceBranch: !held.completion.deleteSourceBranch }
            : { ...held.completion, transitionWorkItems: !held.completion.transitionWorkItems },
      }))
      break
    case 'abandon':
    case 'reactivate':
      if (detail !== null) await ask($, { kind, id: detail.id })
      break
    case 'fix': {
      if (detail === null) break
      const paths = state.extra?.id === detail.id && state.extra.files !== null ? state.extra.files.map(one => one.path) : null
      const fix = checksOf(detail, paths)[Number(arg)]?.fix
      if (fix?.kind === 'labels') await ask($, { kind: 'labels', id: detail.id, labels: fix.labels })
      else if (fix?.kind === 'description') await ask($, { kind: 'description', id: detail.id, description: fix.description, reason: fix.reason })
      break
    }
    case 'logs': {
      const policy = detail?.policies[Number(arg)]
      if (policy?.buildId == null || at === null) break
      const id = String(policy.buildId)
      if (state.failures[id] !== undefined) {
        await patch($, held => {
          const failures = { ...held.failures }
          delete failures[id]

          return { failures }
        })
      } else await readFailure($, at, policy.buildId)
      break
    }
    case 'requeue': {
      const policy = detail?.policies[Number(arg)]
      if (detail !== null && policy !== undefined && policy.evaluationId !== '') {
        await ask($, { kind: 'requeue', id: detail.id, evaluationId: policy.evaluationId, name: policy.name })
      }
      break
    }
    case 'work-items':
      if (detail !== null && at !== null) {
        if (state.form?.kind === 'work-item') await patch($, () => ({ form: null }))
        else await openWorkItemForm($, at, detail)
      }
      break
    case 'wi-mode': {
      const form = formOf(state, 'work-item')
      if (form !== null) await patch($, () => ({ form: { ...form, mode: arg === 'link' ? 'link' : 'create' } }))
      break
    }
    case 'wi-resolved': {
      const form = formOf(state, 'work-item')
      if (form !== null) await patch($, () => ({ form: { ...form, appendResolved: !form.appendResolved } }))
      break
    }
    case 'wi-skill-gaps':
      if (at !== null) await findSkillGaps($, at, true)
      break
    case 'wi-link': {
      const form = formOf(state, 'work-item')
      if (form !== null) await ask($, { kind: 'wi-link', id: form.id, workItemId: Number(arg), appendResolved: form.appendResolved })
      break
    }
    case 'wi-state': {
      const item = detail?.workItems.find(one => one.id === Number(arg))
      if (detail !== null && item !== undefined) {
        await ask($, { kind: 'wi-state', id: detail.id, workItemId: item.id, state: item.state === 'Pull Request' ? 'Active' : 'Pull Request' })
      }
      break
    }
    case 'thread-status':
      await patch($, () => ({ threadStatus: arg as BrowserState['threadStatus'] }))
      break
    case 'pref': {
      const name = arg as keyof PanePrefs
      if (typeof state.prefs[name] === 'boolean') await savePrefs($, prefs => ({ [name]: !prefs[name] }))
      break
    }
    case 'expand-all': {
      const threads = state.extra?.threads ?? []
      await patch($, held => ({ expanded: held.expanded.length > 0 ? [] : shownThreadsOf(held, threads).map(one => one.id) }))
      break
    }
    case 'expand': {
      const id = Number(arg)
      await patch($, held => ({ expanded: held.expanded.includes(id) ? held.expanded.filter(one => one !== id) : [...held.expanded, id] }))
      break
    }
    case 'new-thread':
      if (detail !== null) await patch($, () => ({ form: { kind: 'thread', id: detail.id, path: '', line: null, value: '' }, pending: null }))
      break
    case 'reply':
      if (detail !== null) await patch($, () => ({ form: { kind: 'reply', id: detail.id, threadId: Number(arg), value: '' }, pending: null }))
      break
    case 'goto-file': {
      const thread = state.extra?.threads?.find(one => one.id === Number(arg))
      if (thread !== undefined && at !== null) {
        await patch($, () => ({ detailTab: 'files' }))
        await readDiff($, at, thread.path)
      }
      break
    }
    case 'file': {
      const file = state.extra?.files?.[Number(arg)]
      if (file !== undefined && at !== null) await readDiff($, at, file.path)
      break
    }
    case 'comment-file':
      if (detail !== null && state.file !== null) await patch($, () => ({ form: { kind: 'thread', id: detail.id, path: state.file ?? '', line: null, value: '' }, pending: null }))
      break
    case 'new-pr-draft': {
      const form = formOf(state, 'new-pr')
      if (form !== null) await patch($, () => ({ form: { ...form, isDraft: !form.isDraft } }))
      break
    }
    case 'new-pr-label': {
      const form = formOf(state, 'new-pr')
      if (form !== null) {
        await patch($, () => ({ form: { ...form, labels: form.labels.includes(arg) ? form.labels.filter(one => one !== arg) : [...form.labels, arg] } }))
      }
      break
    }
    case 'new-pr-create': {
      const form = formOf(state, 'new-pr')
      if (form === null) break
      const id = Number(form.workItemId.trim().replace(/^#/, ''))
      const hasId = Number.isInteger(id) && id > 0
      if (form.source.trim() === '' || form.title.trim() === '') {
        await patch($, () => ({ notice: { text: 'A new PR needs a source branch and a title', tone: 'error' } }))
        break
      }
      if (!hasId && !isChoreOf(form.source, form.title)) {
        await patch($, () => ({ notice: { text: 'Enter a work item id (every PR has a work item), or make it a chore', tone: 'error' } }))
        break
      }
      await ask($, {
        kind: 'create-pr',
        source: form.source.trim(),
        target: form.target.trim() || 'main',
        title: form.title.trim(),
        description: form.description,
        isDraft: form.isDraft,
        labels: form.labels,
        workItemId: hasId ? id : null,
      })
      break
    }
    case 'new-pr-push': {
      const form = formOf(state, 'new-pr')
      if (form !== null && form.source.trim() !== '') await ask($, { kind: 'push', branch: form.source.trim() })
      break
    }
  }
}

/** A change or a submit in one of the pane's Inputs. */
export async function input($: EngineInterface, key: string, kind: 'submit' | 'change', value: string) {
  const parts = key.split(':')
  const state = await browserOf($)
  if (parts[1] === 'search') {
    await patch($, () => ({ query: value, top: 0 }))

    return
  }
  if (parts[1] === 'completion-message') {
    await patch($, held => ({ completion: { ...held.completion, message: value } }))

    return
  }
  if (parts[1] !== 'form' || state.form === null) return
  const field = parts[2] ?? ''
  const form = state.form

  if (kind === 'change') {
    if (form.kind === 'thread' && field === 'line') {
      const line = Number(value.trim())
      await patch($, () => ({ form: { ...form, line: value.trim() === '' || !Number.isInteger(line) || line < 1 ? null : line } }))
    } else if (field in form) {
      await patch($, () => ({ form: { ...form, [field]: value } as PaneForm }))
    }

    return
  }

  const text = value.trim()
  switch (form.kind) {
    case 'title':
      if (text !== '') await ask($, { kind: 'title', id: form.id, title: text }, { form: { ...form, value } })
      break
    case 'description':
      await ask($, { kind: 'description', id: form.id, description: value, reason: 'Save the description' }, { form: { ...form, value } })
      break
    case 'labels':
      if (text !== '') await ask($, { kind: 'label', id: form.id, label: text, isAdd: true })
      break
    case 'reply':
      if (text !== '') await ask($, { kind: 'reply', id: form.id, threadId: form.threadId, content: value }, { form: { ...form, value } })
      break
    case 'thread':
      if (field === 'value' && text !== '') await ask($, { kind: 'thread', id: form.id, content: value, path: form.path, line: form.line }, { form: { ...form, value } })
      break
    case 'work-item': {
      const at = await repoOf($)
      if (field === 'query' && at !== null && text !== '') {
        try {
          const hits = await searchWorkItems({ repo: at.repo, rest: call => rest($, at, call) }, text, query => titleSearchWiql(at.repo.project, query))
          await patch($, held => (held.form?.kind === 'work-item' ? { form: { ...held.form, query: value, hits } } : {}))
        } catch (error) {
          await patch($, () => ({ notice: { text: error instanceof Error ? error.message : String(error), tone: 'error' } }))
        }
      } else if (field === 'title' && text !== '') {
        const parent = Number(form.parentId.trim().replace(/^#/, ''))
        await ask($, { kind: 'wi-create', id: form.id, parentId: Number.isInteger(parent) && parent > 0 ? parent : null, title: text, appendResolved: form.appendResolved }, { form: { ...form, title: value } })
      }
      break
    }
    default:
      break
  }
}

/** A choice in one of the pane's Selects. */
export async function select($: EngineInterface, key: string, value: string) {
  const parts = key.split(':')
  const state = await browserOf($)
  const detail = detailOfState(state)
  switch (parts[1]) {
    case 'vote':
      if (detail !== null) await ask($, { kind: 'vote', id: detail.id, vote: Number(value) })
      break
    case 'thread-set':
      if (detail !== null) await ask($, { kind: 'thread-status', id: detail.id, threadId: Number(parts[2]), status: value })
      break
    case 'merge-strategy':
      await patch($, held => ({ completion: { ...held.completion, mergeStrategy: value as PanePrefs['mergeStrategy'] } }))
      break
    case 'settings-merge':
      await savePrefs($, () => ({ mergeStrategy: value as PanePrefs['mergeStrategy'] }))
      break
  }
}
