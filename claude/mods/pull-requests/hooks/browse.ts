import type { AdoRepo, BrowserState, BrowseTab, PanePrefs, PrDetail, PrPerson, PrPolicy, PrRow, PrWorkItem } from '../types'
import { prUrlOf } from './commands'
import { areaLabelsOf, branchInfoOf, fixPoMentions, isChoreOf, withResolvedLine } from './priis'

/**
 * The /prs pane's pure side: az JSON in, list rows, tab filters, the detail's
 * checks and the prompt each action button fills. No `$` here, so every rule
 * is tested on plain fixtures.
 */

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const asArray = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((one): one is Record<string, unknown> => typeof one === 'object' && one !== null) : []

const str = (value: unknown) => (typeof value === 'string' ? value : '')
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
const branchOf = (ref: unknown) => str(ref).replace(/^refs\/heads\//, '')

/** The Antigravity browser's defaults (agy-pull-requests src/server/state.ts) for what applies here. */
export const DEFAULT_PREFS: PanePrefs = {
  hideAiThreads: false,
  hideSystemThreads: true,
  hideCoverageBot: true,
  mergeStrategy: 'squash',
  deleteSourceBranch: true,
  transitionWorkItems: true,
}

export const EMPTY_BROWSER: BrowserState = {
  tab: 'active',
  isDraftsHidden: false,
  query: '',
  label: null,
  openThreads: {},
  clockAt: 0,
  top: 0,
  selected: null,
  me: null,
  active: null,
  completed: null,
  abandoned: null,
  detail: null,
  loading: null,
  enrichment: {},
  detailTab: 'overview',
  extra: null,
  threadStatus: 'all',
  expanded: [],
  file: null,
  diff: null,
  failures: {},
  prefs: DEFAULT_PREFS,
  completion: { mergeStrategy: 'squash', deleteSourceBranch: true, transitionWorkItems: true, message: '' },
  form: null,
  pending: null,
  notice: null,
}

/** The list read a tab shows: Active, Mine and Review share the active PRs. */
export const readOf = (state: { tab: BrowseTab; active: BrowserState['active']; completed: BrowserState['completed']; abandoned?: BrowserState['abandoned'] }) =>
  state.tab === 'completed' ? state.completed : state.tab === 'abandoned' ? (state.abandoned ?? null) : state.active

export const statusOfTab = (tab: BrowseTab): 'active' | 'completed' | 'abandoned' =>
  tab === 'completed' || tab === 'abandoned' ? tab : 'active'

function personOf(row: Record<string, unknown>): PrPerson {
  return { id: str(row.id), name: str(row.name), vote: num(row.vote), isRequired: row.isRequired === true }
}

function rowOf(row: Record<string, unknown>): PrRow {
  return {
    id: num(row.id),
    title: str(row.title),
    status: str(row.status),
    isDraft: row.isDraft === true,
    author: str(row.author),
    authorId: str(row.authorId),
    created: str(row.created),
    source: branchOf(row.source),
    target: branchOf(row.target),
    labels: Array.isArray(row.labels) ? row.labels.filter((one): one is string => typeof one === 'string') : [],
    reviewers: asArray(row.reviewers).map(personOf),
    mergeStatus: str(row.mergeStatus),
  }
}

/** `az repos pr list` output, newest PR first. */
export function rowsOf(json: string): PrRow[] {
  return asArray(parseJson(json))
    .map(rowOf)
    .filter(one => one.id > 0)
    .sort((a, b) => b.id - a.id)
}

/**
 * The rows a tab shows. Mine: PRs I created. Review: PRs someone else created
 * where I have not voted yet, as the Antigravity PR browser defines it. Mine and
 * Review show nothing until the user id is read. The search box and the label
 * chip filter last.
 */
export function rowsFor(state: ListFilter): PrRow[] {
  const query = (state.query ?? '').trim().toLowerCase().replace(/^!/, '')
  const rows = tabRowsOf(state).filter(
    row => query === '' || `${row.id} ${row.title} ${row.source} ${row.author}`.toLowerCase().includes(query),
  )

  return state.label === null ? rows : rows.filter(row => row.labels.includes(state.label ?? ''))
}

type ListFilter = Pick<BrowserState, 'tab' | 'isDraftsHidden' | 'label' | 'me' | 'active' | 'completed'> &
  Partial<Pick<BrowserState, 'abandoned' | 'query'>>

/** Someone else's PR the user has not voted on: the Review tab's rule. */
const isToReview = (row: PrRow, me: string | null) => {
  if (me === null || row.authorId === me) return false
  const mine = row.reviewers.find(one => one.id === me)

  return mine === undefined || mine.vote === 0
}

/** The tab's rows before the label chip filters them. */
function tabRowsOf(state: Omit<ListFilter, 'label'>): PrRow[] {
  const { tab, me } = state
  const rows = readOf(state)?.rows ?? []
  const shown = rows.filter(row => {
    if (tab === 'mine') return me !== null && row.authorId === me
    if (tab === 'review') return isToReview(row, me)

    return true
  })

  return state.isDraftsHidden ? shown.filter(row => !row.isDraft) : shown
}

/** The label chips: the eight most used on the tab's rows (as the Antigravity browser picks them), plus the chosen one. */
export function labelsOf(state: ListFilter): string[] {
  const counts = new Map<string, number>()
  for (const label of tabRowsOf(state).flatMap(row => row.labels)) counts.set(label, (counts.get(label) ?? 0) + 1)
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8)
  const labels = new Set(top.map(([label]) => label))
  if (state.label !== null) labels.add(state.label)

  return [...labels].sort((a, b) => a.localeCompare(b))
}

export type Attention = { toReview: number; conflicts: number; drafts: number }

/** What waits on the user across the active PRs: the strip above the list. Drafts are not counted as to review. */
export function attentionOf(state: Pick<BrowserState, 'me' | 'active'>): Attention {
  const rows = state.active?.rows ?? []

  return {
    toReview: rows.filter(row => !row.isDraft && isToReview(row, state.me)).length,
    conflicts: rows.filter(row => row.mergeStatus === 'conflicts').length,
    drafts: rows.filter(row => row.isDraft).length,
  }
}

export type Votes = { approved: number; waiting: number; rejected: number; none: number }

/** The reviewers' votes by kind: 10 and 5 approve, -5 waits for the author, -10 rejects. */
export function votesOf(reviewers: PrPerson[]): Votes {
  const votes: Votes = { approved: 0, waiting: 0, rejected: 0, none: 0 }
  for (const one of reviewers) {
    if (one.vote > 0) votes.approved++
    else if (one.vote === -5) votes.waiting++
    else if (one.vote < 0) votes.rejected++
    else votes.none++
  }

  return votes
}

export type Tone = 'success' | 'error' | 'warning' | 'claude' | 'suggestion' | 'dim'

export type Pill = { text: string; tone: Tone }

/** The one pill a card shows, most urgent first. */
export function pillOf(row: PrRow, me: string | null, branch: string | null): Pill | null {
  if (row.status === 'completed') return { text: 'MERGED', tone: 'success' }
  if (row.status === 'abandoned') return { text: 'ABANDONED', tone: 'dim' }
  if (row.mergeStatus === 'conflicts') return { text: 'CONFLICT', tone: 'error' }
  if (branch !== null && branch === row.source) return { text: '● THIS BRANCH', tone: 'claude' }
  if (row.isDraft) return { text: 'DRAFT', tone: 'dim' }
  if (isToReview(row, me)) return { text: 'REVIEW', tone: 'warning' }
  const votes = votesOf(row.reviewers)
  if (votes.rejected > 0) return { text: 'REJECTED', tone: 'error' }
  if (votes.waiting > 0) return { text: 'WAITING', tone: 'warning' }
  if (votes.approved > 0 && votes.none === 0) return { text: 'APPROVED', tone: 'success' }

  return null
}

/** The PRs before and after `id` in the tab, for ‹ › in the Overview; `at` is -1 when the filters hide it. */
export function neighborsOf(state: ListFilter, id: number): { at: number; count: number; prev: number | null; next: number | null } {
  const rows = rowsFor(state)
  const at = rows.findIndex(row => row.id === id)

  return {
    at,
    count: rows.length,
    prev: at > 0 ? (rows[at - 1]?.id ?? null) : null,
    next: at >= 0 && at < rows.length - 1 ? (rows[at + 1]?.id ?? null) : null,
  }
}

/** The PR's CI in one word, from its build policies (the detail's policy read). */
export function ciPillOf(policies: PrPolicy[]): Pill {
  const builds = policies.filter(one => one.buildId !== null && !one.isExpired)
  if (builds.length === 0) return { text: 'NO CI', tone: 'dim' }
  if (builds.some(one => one.status === 'rejected')) return { text: 'CI ✗', tone: 'error' }
  if (builds.some(one => one.status === 'running' || one.status === 'queued')) return { text: 'CI ⟳', tone: 'warning' }

  return { text: 'CI ✓', tone: 'success' }
}

export type Segment = { cells: number; tone: Tone }

/**
 * A bar of `width` cells for counts out of `total`: each part gets its share,
 * at least one cell when it has any, and the rest stays empty (`dim`).
 */
export function barOf(parts: { count: number; tone: Tone }[], total: number, width: number): Segment[] {
  if (total <= 0) return [{ cells: width, tone: 'dim' }]
  let left = width
  const segments: Segment[] = []
  for (const part of parts) {
    if (part.count <= 0) continue
    const cells = Math.min(left, Math.max(1, Math.round((part.count / total) * width)))
    if (cells > 0) segments.push({ cells, tone: part.tone })
    left -= cells
  }
  if (left > 0) segments.push({ cells: left, tone: 'dim' })

  return segments
}

/** The policies that apply (not `notApplicable`), and the bar's parts: passed, failed, running. */
export function policyBarOf(policies: PrPolicy[]): { passed: number; total: number; parts: { count: number; tone: Tone }[] } {
  const applied = policies.filter(one => one.status !== 'notApplicable')
  const passed = applied.filter(one => one.status === 'approved').length
  const failed = applied.filter(one => one.status === 'rejected').length
  const running = applied.filter(one => one.status === 'running' || one.status === 'queued').length

  return {
    passed,
    total: applied.length,
    parts: [
      { count: passed, tone: 'success' },
      { count: failed, tone: 'error' },
      { count: running, tone: 'warning' },
    ],
  }
}

/** `just now`, `3m ago`, `2h ago`: how old a read is. */
export function readAgoOf(fetchedAt: number, nowMs: number): string {
  const minutes = Math.floor(Math.max(0, nowMs - fetchedAt) / 60_000)
  if (minutes < 1) return 'just now'

  return minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`
}

/** Initials for a reviewer chip, first and last name: `Kim Lind` → `KL`, `Åsa van Berg` → `ÅB`. */
export function initialsOf(name: string): string {
  const words = name.split(/\s+/).filter(one => /^\p{L}/u.test(one))
  const picked = words.length > 1 ? [words[0], words[words.length - 1]] : words

  return picked.map(one => one?.[0]?.toUpperCase() ?? '').join('') || '?'
}

/** Every policy on the PR (`az repos pr policy list`), builds named by their pipeline. */
export function policiesOf(json: string): PrPolicy[] {
  return asArray(parseJson(json)).map(row => ({
    name: row.name === 'Build' ? str(row.display).replace(/^GR\.PRIIS - /, '') || 'Build' : str(row.name),
    status: str(row.status),
    isBlocking: row.isBlocking === true,
    buildId: typeof row.buildId === 'number' ? row.buildId : null,
    isExpired: row.isExpired === true,
    evaluationId: str(row.evaluationId),
  }))
}

/** The detail from `az repos pr show`; the list row fills what `show` leaves out (labels). */
export function detailOf(
  repo: AdoRepo,
  row: PrRow,
  shown: string,
  extra: { policies: PrPolicy[]; workItems: PrWorkItem[]; threads: { open: number; resolved: number } },
): PrDetail {
  const parsed = parseJson(shown)
  const fields = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  const fresh = fields === null ? row : rowOf(fields)

  return {
    ...fresh,
    labels: fresh.labels.length > 0 ? fresh.labels : row.labels,
    mergeStatus: fresh.mergeStatus || row.mergeStatus,
    description: fields === null ? '' : str(fields.description),
    url: prUrlOf(repo, row.id),
    policies: extra.policies,
    workItems: extra.workItems,
    openThreads: extra.threads.open,
    resolvedThreads: extra.threads.resolved,
    autoCompleteBy: fields === null ? '' : str(fields.autoComplete),
    error: null,
    fetchedAt: Date.now(),
  }
}

/** The PR description's cap in Azure DevOps. */
export const DESCRIPTION_CAP = 4000

/** `Resolved: #40001` (or `Resolves #…`), as CLAUDE.local.md's work-item rule writes it. */
const RESOLVED_LINE = /\bResolved?s?:?\s*#\d+/i

/** A check the pane can fix with one write: add the missing labels, or a corrected description. */
export type CheckFix = { kind: 'labels'; labels: string[] } | { kind: 'description'; description: string; reason: string }

export type Check = { tone: 'error' | 'warning'; text: string; fix?: CheckFix }

/**
 * The GR.PRIIS house rules a PR can break, worst first; none for a completed
 * or abandoned PR. `paths` (the changed files, once read) adds the area-label
 * check; the label, Resolved and PO checks carry the Antigravity browser's
 * fixes (agy-pull-requests src/server/priis.ts lintPullRequest).
 */
export function checksOf(detail: PrDetail, paths: string[] | null = null): Check[] {
  if (detail.status !== 'active' || detail.error !== null) return []
  const checks: Check[] = []
  if (detail.mergeStatus === 'conflicts') checks.push({ tone: 'error', text: `Merge conflicts with ${detail.target}` })
  const failed = detail.policies.filter(one => one.buildId !== null && one.status === 'rejected' && !one.isExpired)
  if (failed.length > 0) checks.push({ tone: 'error', text: `Failed build: ${failed.map(one => one.name).join(', ')}` })
  if (/no reason recorded/i.test(detail.description)) {
    checks.push({ tone: 'error', text: '"no reason recorded" in New tests: CI fails a raised test budget until a reason is written' })
  }
  const branch = branchInfoOf(detail.source)
  if (paths !== null && paths.length > 0) {
    const isBug = branch.prefix === 'bugfix' || branch.prefix === 'hotfix' || detail.workItems.some(one => one.type === 'Bug')
    const missing = areaLabelsOf(paths, isBug).filter(one => !detail.labels.includes(one))
    if (missing.length > 0) {
      checks.push({ tone: 'warning', text: `Missing label${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}`, fix: { kind: 'labels', labels: missing } })
    }
  }
  const isChore = isChoreOf(detail.source, detail.title)
  const primary = detail.workItems[0]?.id ?? branch.workItemId
  if (detail.workItems.length === 0 && !isChore) {
    checks.push({ tone: 'warning', text: 'No linked work item: every non-chore PR links a User Story, Task or Bug' })
  }
  if (!isChore && primary !== null && !new RegExp(`Resolved:\\s*#${primary}\\b`, 'i').test(detail.description)) {
    checks.push({
      tone: 'warning',
      text: RESOLVED_LINE.test(detail.description) ? `The Resolved line does not name #${primary}` : `No "Resolved: #${primary}" line in the description`,
      fix: { kind: 'description', description: withResolvedLine(detail.description, primary), reason: `Add "Resolved: #${primary}"` },
    })
  }
  const fixedPo = fixPoMentions(detail.description)
  if (fixedPo !== detail.description) {
    checks.push({
      tone: 'warning',
      text: 'Bare "PO" in the description: the first one is written "the PO @<id>"',
      fix: { kind: 'description', description: fixedPo, reason: 'Fix the PO mentions' },
    })
  }
  if (detail.description.length > DESCRIPTION_CAP) {
    checks.push({ tone: 'error', text: `Description is ${detail.description.length} characters, over the ${DESCRIPTION_CAP} cap` })
  }
  if (detail.isDraft && !detail.policies.some(one => one.buildId !== null)) {
    checks.push({ tone: 'warning', text: 'Draft without CI: a draft gets no build by itself' })
  }

  return checks
}

export type PaneAction = { key: string; label: string; prompt: string }

/**
 * The prompt buttons above the detail: the three this pane always had, then
 * the Antigravity browser's Triage threads, Polish PR and PR overview. Each
 * one only fills the prompt; nothing runs until Enter.
 */
export function actionsFor(detail: PrDetail, _branch: string | null): PaneAction[] {
  return [
    { key: 'review', label: 'Priis-review', prompt: `/priis-review !${detail.id}` },
    { key: 'fix-pipeline', label: 'Pr-fix-pipeline', prompt: `/pr-fix-pipeline ${detail.url}` },
    { key: 'retro', label: 'Agent-skill-retro', prompt: `/priis-agent-retro !${detail.id}` },
    { key: 'triage', label: 'Triage threads', prompt: `/pr-feedback-review !${detail.id}` },
    { key: 'polish', label: 'Polish PR', prompt: `/pr-polish ${detail.id}` },
    { key: 'overview', label: 'PR overview', prompt: `/pr-overview ${detail.id}` },
  ]
}

/** `7m`, `5h`, `3d`: how long ago an ISO time was. */
export function ageOf(iso: string, nowMs: number): string {
  const then = Date.parse(iso)
  if (Number.isNaN(then)) return ''
  const minutes = Math.max(0, Math.round((nowMs - then) / 60_000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)

  return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`
}

/** Text cut into lines of at most `width` columns, breaking at spaces where it can. */
export function wrapLines(text: string, width: number): string[] {
  const size = Math.max(8, width)
  const lines: string[] = []
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    let rest = raw.replace(/\t/g, '  ').trimEnd()
    if (rest === '') {
      if (lines.length > 0 && lines[lines.length - 1] !== '') lines.push('')
      continue
    }
    while (rest.length > size) {
      const space = rest.lastIndexOf(' ', size)
      const cut = space > size / 3 ? space : size
      lines.push(rest.slice(0, cut).trimEnd())
      rest = rest.slice(cut).trimStart()
    }
    lines.push(rest)
  }
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()

  return lines
}

export const TAB_LABELS: Record<BrowseTab, string> = {
  active: 'Active',
  mine: 'Mine',
  review: 'Review',
  completed: 'Completed',
  abandoned: 'Abandoned',
}
