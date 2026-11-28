import type { AdoRepo, BrowserState, BrowseTab, PrDetail, PrPerson, PrPolicy, PrRow, PrWorkItem } from '../types'
import { prUrlOf } from './commands'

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

export const EMPTY_BROWSER: BrowserState = {
  tab: 'active',
  isDraftsHidden: false,
  top: 0,
  selected: null,
  descriptionTop: 0,
  me: null,
  active: null,
  completed: null,
  detail: null,
  loading: null,
}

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
 * Review show nothing until the user id is read.
 */
export function rowsFor(state: Pick<BrowserState, 'tab' | 'isDraftsHidden' | 'me' | 'active' | 'completed'>): PrRow[] {
  const { tab, me } = state
  const rows = (tab === 'completed' ? state.completed : state.active)?.rows ?? []
  const shown = rows.filter(row => {
    if (tab === 'mine') return me !== null && row.authorId === me
    if (tab === 'review') {
      if (me === null || row.authorId === me) return false
      const mine = row.reviewers.find(one => one.id === me)

      return mine === undefined || mine.vote === 0
    }

    return true
  })

  return state.isDraftsHidden ? shown.filter(row => !row.isDraft) : shown
}

/** Every policy on the PR (`az repos pr policy list`), builds named by their pipeline. */
export function policiesOf(json: string): PrPolicy[] {
  return asArray(parseJson(json)).map(row => ({
    name: row.name === 'Build' ? str(row.display).replace(/^GR\.PRIIS - /, '') || 'Build' : str(row.name),
    status: str(row.status),
    isBlocking: row.isBlocking === true,
    buildId: typeof row.buildId === 'number' ? row.buildId : null,
    isExpired: row.isExpired === true,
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
    mergeStatus: fields === null ? '' : str(fields.mergeStatus),
    description: fields === null ? '' : str(fields.description),
    url: prUrlOf(repo, row.id),
    policies: extra.policies,
    workItems: extra.workItems,
    openThreads: extra.threads.open,
    resolvedThreads: extra.threads.resolved,
    error: null,
    fetchedAt: Date.now(),
  }
}

/** The PR description's cap in Azure DevOps. */
export const DESCRIPTION_CAP = 4000

/** `Resolved: #40001` (or `Resolves #…`), as CLAUDE.local.md's work-item rule writes it. */
const RESOLVED_LINE = /\bResolved?s?:?\s*#\d+/i

export type Check = { tone: 'error' | 'warning'; text: string }

/** The GR.PRIIS house rules a PR can break, worst first; none for a completed or abandoned PR. */
export function checksOf(detail: PrDetail): Check[] {
  if (detail.status !== 'active' || detail.error !== null) return []
  const checks: Check[] = []
  if (detail.mergeStatus === 'conflicts') checks.push({ tone: 'error', text: `Merge conflicts with ${detail.target}` })
  const failed = detail.policies.filter(one => one.buildId !== null && one.status === 'rejected' && !one.isExpired)
  if (failed.length > 0) checks.push({ tone: 'error', text: `Failed build: ${failed.map(one => one.name).join(', ')}` })
  if (detail.workItems.length === 0) {
    checks.push({ tone: 'warning', text: 'No linked work item: every non-chore PR links a User Story, Task or Bug' })
  } else if (!RESOLVED_LINE.test(detail.description)) {
    checks.push({ tone: 'warning', text: 'No "Resolved: #<id>" line in the description' })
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
 * The buttons above the detail. Each one only fills the prompt; nothing runs
 * until Enter. Fix CI shows only when a build failed, and Describe only for this
 * checkout's own branch, since /pr-desc writes from the local diff.
 */
export function actionsFor(detail: PrDetail, branch: string | null): PaneAction[] {
  const id = `!${detail.id}`
  const actions: PaneAction[] = [
    { key: 'review', label: 'Review', prompt: `/priis-review ${id}` },
    { key: 'threads', label: 'Threads', prompt: `/pr-feedback-review ${id}` },
    { key: 'overview', label: 'Overview', prompt: `/pr-overview ${detail.id}` },
  ]
  if (detail.status !== 'active') return actions
  if (detail.policies.some(one => one.buildId !== null && one.status === 'rejected' && !one.isExpired)) {
    actions.push({ key: 'fix-ci', label: 'Fix CI', prompt: `/pr-fix-pipeline ${detail.url}` })
  }
  actions.push({ key: 'polish', label: 'Polish', prompt: `/pr-polish ${detail.id}` })
  if (branch !== null && branch === detail.source) actions.push({ key: 'describe', label: 'Describe', prompt: '/pr-desc' })

  return actions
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

export const TAB_LABELS: Record<BrowseTab, string> = { active: 'Active', mine: 'Mine', review: 'Review', completed: 'Completed' }
