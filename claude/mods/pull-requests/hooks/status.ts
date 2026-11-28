import type { AdoRepo, BuildState, PrBuild, PrInfo, PrReport, PrWorkItem } from '../types'
import { prUrlOf } from './commands'

/**
 * Pure reading and deciding: az JSON in, the band's facts and the next step
 * out. No `$` here, so every rule is tested on plain fixtures.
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

/** `Resolved: #40001` (or `Resolves #…`) anywhere in the description, as CLAUDE.local.md's work-item rule writes it. */
const RESOLVED_LINE = /\bResolved?s?:?\s*#\d+/i

/**
 * The branch's PR from `az repos pr list --status all`: the active one when
 * there is one, else the newest (a completed PR means the branch is done).
 */
export function pickPr(json: string, repo: AdoRepo): PrInfo | null {
  const rows = asArray(parseJson(json))
  if (rows.length === 0) return null
  const active = rows.filter(row => row.status === 'active')
  const pool = active.length > 0 ? active : rows
  const row = pool.reduce((best, one) => (num(one.id) > num(best.id) ? one : best))
  const id = num(row.id)

  return {
    id,
    title: str(row.title),
    status: str(row.status),
    isDraft: row.isDraft === true,
    mergeStatus: str(row.mergeStatus),
    head: str(row.head),
    target: str(row.target).replace(/^refs\/heads\//, ''),
    descriptionLength: 0,
    hasResolvedLine: false,
    reviewers: asArray(row.reviewers).map(one => ({
      name: str(one.name),
      vote: num(one.vote),
      isRequired: one.isRequired === true,
    })),
    url: prUrlOf(repo, id),
  }
}

/** The PR with its full description's facts, from `az repos pr show` (`pr list` cuts the text at 400 characters). */
export function withDescription(pr: PrInfo, json: string): PrInfo {
  const shown = parseJson(json)
  const description = typeof shown === 'object' && shown !== null ? str((shown as { description?: unknown }).description) : ''

  return { ...pr, descriptionLength: description.length, hasResolvedLine: RESOLVED_LINE.test(description) }
}

/** The PR's build policies (`az repos pr policy list`), in the order Azure DevOps lists them. */
export function buildsOf(json: string): PrBuild[] {
  return asArray(parseJson(json))
    .filter(row => row.name === 'Build')
    .map(row => ({
      name: str(row.display).replace(/^GR\.PRIIS - /, '') || 'Build',
      status: str(row.status),
      buildId: typeof row.buildId === 'number' ? row.buildId : null,
      isExpired: row.isExpired === true,
    }))
}

/**
 * One word for all of the PR's builds. A queued policy with no build id
 * never started (a draft gets no CI on its own); an expired one built an
 * older head.
 */
export function ciOf(builds: PrBuild[]): BuildState {
  const counted = builds.filter(one => one.status !== 'notApplicable')
  if (counted.length === 0) return 'none'
  if (counted.some(one => one.status === 'rejected' && !one.isExpired)) return 'failed'
  if (counted.some(one => one.status === 'running' || (one.status === 'queued' && one.buildId !== null))) return 'running'
  if (counted.some(one => one.isExpired)) return 'stale'
  if (counted.every(one => one.status === 'approved')) return 'passed'

  return 'none'
}

/** Open and resolved reviewer threads; system threads (votes, pushes) are not counted. */
export function threadsOf(json: string): { open: number; resolved: number } {
  const text = asArray(parseJson(json)).filter(row => row.type === 'text')
  const open = text.filter(row => row.status === 'active' || row.status === 'pending').length

  return { open, resolved: text.filter(row => typeof row.status === 'string').length - open }
}

export function workItemsOf(json: string): PrWorkItem[] {
  return asArray(parseJson(json)).map(row => ({
    id: num(row.id),
    type: str(row.type),
    state: str(row.state),
    title: str(row.title),
  }))
}

/** The first meaningful line of an az failure, shortened for the band. */
export function azErrorOf(stderr: string): string {
  const line =
    stderr
      .split('\n')
      .map(one => one.trim())
      .find(one => one !== '' && !one.startsWith('WARNING')) ?? 'az failed'
  if (/az login|not logged in|credentials|AADSTS|\b40[13]\b|unauthori[sz]ed/i.test(line)) return 'az: not signed in (az login)'
  if (/command not found|No such file|ENOENT|not recognized/i.test(line)) return 'az: not installed'

  return line.replace(/^ERROR:\s*/, 'az: ').slice(0, 120)
}

export type Tone = 'error' | 'warning' | 'success' | 'info'

/** What to do next. `prompt` is what the Next button puts in the prompt; a step without one is a state to wait on. */
export type NextStep = { label: string; reason: string; tone: Tone; prompt?: string }

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

/**
 * The next step of the PR lifecycle as practised in GR.PRIIS:
 * commit and push with /commit, a draft PR, a linked work item, CI (which a
 * draft does not get by itself), review threads via /pr-feedback-review,
 * then /pr-desc and publish. Earlier steps win: a dirty tree is committed
 * before CI is looked at, since a push restarts CI anyway.
 */
export function nextStep(report: PrReport): NextStep | null {
  const { local, remote } = report
  if (local.branch === null || local.isDefaultBranch) return null
  const pr = remote?.pr ?? null

  if (pr && pr.status === 'completed') {
    return { label: `!${pr.id} merged`, reason: 'the PR is completed: do not push here; branch off main for more', tone: 'warning' }
  }
  if (pr && pr.status === 'abandoned') {
    return { label: `!${pr.id} abandoned`, reason: 'the PR is abandoned: a push here goes nowhere', tone: 'warning' }
  }
  if (pr && remote?.isHeadMoved) {
    return {
      label: 'PR head moved',
      reason: `the PR head ${pr.head.slice(0, 7)} is not in this checkout`,
      tone: 'warning',
      prompt: `The PR head of !${pr.id} moved to ${pr.head.slice(0, 9)}, which this checkout lacks. Fetch it and tell me what changed before anything is pushed.`,
    }
  }
  if (local.dirty > 0) {
    return { label: '/commit', reason: `${plural(local.dirty, 'uncommitted file')}`, tone: 'info', prompt: '/commit' }
  }
  if ((local.ahead ?? 0) > 0 || (local.ahead === null && local.commits > 0)) {
    const reason = local.ahead === null ? 'branch never pushed' : `${plural(local.ahead ?? 0, 'unpushed commit')}`

    return { label: '/commit', reason, tone: 'info', prompt: '/commit' }
  }
  if (remote === null) return null
  if (remote.error !== null) return { label: 'az', reason: remote.error, tone: 'error' }
  if (pr === null) {
    if (local.commits === 0) return null

    return {
      label: 'draft PR',
      reason: 'pushed, no PR yet',
      tone: 'info',
      prompt: 'Create a draft PR for this branch, then /pr-desc',
    }
  }
  if (pr.mergeStatus === 'conflicts') {
    return { label: 'conflicts', reason: `!${pr.id} conflicts with ${pr.target}`, tone: 'error', prompt: '/resolve-conflicts main' }
  }
  if (remote.ci === 'failed') {
    return { label: 'fix CI', reason: 'a build failed', tone: 'error', prompt: `/pr-fix-pipeline ${pr.url}` }
  }
  if (remote.workItems.length === 0) {
    return { label: 'work item', reason: 'no linked work item', tone: 'warning', prompt: `Link a work item to !${pr.id}` }
  }
  if (pr.isDraft && (remote.ci === 'none' || remote.ci === 'stale')) {
    return {
      label: 'queue CI',
      reason: remote.ci === 'stale' ? 'CI built an older head' : 'a draft PR gets no CI by itself',
      tone: 'warning',
      prompt: `Queue the CI builds for draft !${pr.id} on its current head`,
    }
  }
  if (remote.openThreads > 0) {
    return {
      label: 'threads',
      reason: `${plural(remote.openThreads, 'open thread')}`,
      tone: 'warning',
      prompt: `/pr-feedback-review !${pr.id}`,
    }
  }
  if (remote.ci === 'running') return { label: 'CI running', reason: 'wait for the builds', tone: 'info' }
  if (pr.isDraft) {
    return { label: 'publish', reason: 'CI green, no open threads', tone: 'success', prompt: `/pr-desc, then publish !${pr.id}` }
  }
  const approvals = pr.reviewers.filter(one => one.vote >= 5).length

  return {
    label: approvals > 0 ? 'approved' : 'in review',
    reason: approvals > 0 ? `${plural(approvals, 'approval')}` : 'waiting for reviewers',
    tone: 'success',
  }
}
