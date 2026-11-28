import type {
  AdoRepo,
  BuildFailure,
  DiffLine,
  PrCommit,
  PrDetail,
  PrEnrichment,
  PrFile,
  PrThread,
  WorkItemHit,
} from '../types'
import { orgUrlOf } from './commands'
import { isOpenThread, threadKindOf } from './priis'

/**
 * The Azure DevOps REST side of the /prs pane, as the Antigravity PR browser
 * calls it (agy-pull-requests src/server/ado.ts): URLs, request bodies and
 * response parsers. The token comes from `az account get-access-token`, so the
 * mod uses the same sign-in as its az reads. No `$` here.
 */

/** Azure DevOps' application id, for the token. */
export const ADO_RESOURCE = '499b84ac-1321-427f-aa17-267ca6975798'

export const tokenArgv = [
  'az', 'account', 'get-access-token', '--resource', ADO_RESOURCE,
  '--query', '{token:accessToken,expires:expires_on}', '-o', 'json',
] as const

export type RestCall = {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  url: string
  body?: unknown
  /** `application/json` unless set; work-item writes use `application/json-patch+json`. */
  contentType?: string
  /** A text response (build logs) instead of JSON. */
  isText?: boolean
}

export type RestResult = { ok: boolean; status: number; json: unknown; text: string }

export type Rest = (call: RestCall) => Promise<RestResult>

const V = 'api-version=7.1'
const V_PREVIEW = 'api-version=7.1-preview.1'

const projectApi = (repo: AdoRepo) => `${orgUrlOf(repo)}/${encodeURIComponent(repo.project)}/_apis`
const repoApi = (repo: AdoRepo) => `${projectApi(repo)}/git/repositories/${encodeURIComponent(repo.repository)}`
const prApi = (repo: AdoRepo, id: number) => `${repoApi(repo)}/pullRequests/${id}`

export const urls = {
  repoMeta: (repo: AdoRepo) => `${repoApi(repo)}?${V}`,
  pr: (repo: AdoRepo, id: number) => `${prApi(repo, id)}?${V}`,
  threads: (repo: AdoRepo, id: number) => `${prApi(repo, id)}/threads?${V}`,
  thread: (repo: AdoRepo, id: number, threadId: number) => `${prApi(repo, id)}/threads/${threadId}?${V}`,
  comments: (repo: AdoRepo, id: number, threadId: number) => `${prApi(repo, id)}/threads/${threadId}/comments?${V}`,
  prWorkItems: (repo: AdoRepo, id: number) => `${prApi(repo, id)}/workitems?${V}`,
  reviewer: (repo: AdoRepo, id: number, me: string) => `${prApi(repo, id)}/reviewers/${encodeURIComponent(me)}?${V}`,
  labels: (repo: AdoRepo, id: number) => `${prApi(repo, id)}/labels?${V}`,
  label: (repo: AdoRepo, id: number, name: string) => `${prApi(repo, id)}/labels/${encodeURIComponent(name)}?${V}`,
  evaluations: (repo: AdoRepo, projectId: string, id: number) =>
    `${projectApi(repo)}/policy/evaluations?artifactId=${encodeURIComponent(`vstfs:///CodeReview/CodeReviewId/${projectId}/${id}`)}&${V_PREVIEW}`,
  evaluation: (repo: AdoRepo, evaluationId: string) => `${projectApi(repo)}/policy/evaluations/${encodeURIComponent(evaluationId)}?${V_PREVIEW}`,
  timeline: (repo: AdoRepo, buildId: number) => `${projectApi(repo)}/build/builds/${buildId}/timeline?${V}`,
  log: (repo: AdoRepo, buildId: number, logId: number) => `${projectApi(repo)}/build/builds/${buildId}/logs/${logId}?${V}`,
  wiql: (repo: AdoRepo) => `${projectApi(repo)}/wit/wiql?${V}`,
  workItems: (repo: AdoRepo, ids: number[]) => `${orgUrlOf(repo)}/_apis/wit/workitems?ids=${ids.join(',')}&${V}`,
  workItem: (repo: AdoRepo, id: number) => `${orgUrlOf(repo)}/_apis/wit/workitems/${id}?${V}`,
  newTask: (repo: AdoRepo) => `${projectApi(repo)}/wit/workitems/$Task?${V}`,
  createPr: (repo: AdoRepo) => `${repoApi(repo)}/pullrequests?${V}`,
}

// ---- parsing ----

const obj = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
const arr = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((one): one is Record<string, unknown> => typeof one === 'object' && one !== null) : []
const str = (value: unknown) => (typeof value === 'string' ? value : '')
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
const valueOf = (json: unknown) => arr(obj(json).value)

/** The repository's id and its project's id, which the policy and work-item links name. */
export function repoMetaOf(json: unknown): { repoId: string; projectId: string } | null {
  const row = obj(json)
  const repoId = str(row.id)
  const projectId = str(obj(row.project).id)

  return repoId !== '' && projectId !== '' ? { repoId, projectId } : null
}

/** Every thread that is not deleted, with its live comments and its kind. */
export function threadsOfRest(json: unknown): PrThread[] {
  return valueOf(json)
    .filter(row => row.isDeleted !== true)
    .map(row => {
      const comments = arr(row.comments)
        .filter(one => one.isDeleted !== true)
        .map(one => ({
          id: num(one.id),
          author: str(obj(one.author).displayName),
          content: str(one.content),
          published: str(one.publishedDate),
          type: str(one.commentType),
        }))
      const context = obj(row.threadContext)
      const status = str(row.status)
      const line = num(obj(context.rightFileStart).line) || num(obj(context.leftFileStart).line)

      return {
        id: num(row.id),
        status,
        kind: threadKindOf(comments[0], status),
        path: str(context.filePath),
        line: line > 0 ? line : null,
        comments: comments.map(({ type: _type, ...rest }) => rest),
      }
    })
}

/** CI in one word from the policy evaluations: builds only when there are any; failed, running, queued, then succeeded. */
export function ciOfEvaluations(json: unknown): PrEnrichment['ci'] {
  const rows = valueOf(json).map(row => ({
    status: str(row.status),
    isBuild: typeof obj(row.context).buildId === 'number' || /build/i.test(str(obj(obj(row.configuration).type).displayName)),
  }))
  const builds = rows.filter(one => one.isBuild)
  const pool = (builds.length > 0 ? builds : rows).filter(one => one.status !== 'notApplicable')
  if (pool.length === 0) return 'none'
  if (pool.some(one => one.status === 'rejected' || one.status === 'broken')) return 'failed'
  if (pool.some(one => one.status === 'running')) return 'running'
  if (pool.some(one => one.status === 'queued')) return 'queued'

  return 'succeeded'
}

export function enrichmentOf(evaluations: unknown, threads: unknown, workItems: unknown, fetchedAt: number): PrEnrichment {
  return {
    ci: ciOfEvaluations(evaluations),
    openThreads: threadsOfRest(threads).filter(one => one.kind === 'human' && isOpenThread(one.status)).length,
    workItemIds: valueOf(workItems).map(row => Number(row.id)).filter(one => Number.isFinite(one) && one > 0),
    fetchedAt,
  }
}

/** The failed steps of a build's timeline that have a log or issues: tasks first, four at most. */
export function failedStepsOf(json: unknown): { name: string; result: string; logId: number | null; issues: string[] }[] {
  const steps = arr(obj(json).records)
    .filter(row => (row.result === 'failed' || row.result === 'canceled') && (row.type === 'Task' || row.type === 'Job'))
    .map(row => ({
      type: str(row.type),
      name: str(row.name),
      result: str(row.result),
      logId: typeof obj(row.log).id === 'number' ? (obj(row.log).id as number) : null,
      issues: arr(row.issues).map(one => str(one.message)).filter(one => one !== ''),
    }))
    .filter(one => one.logId !== null || one.issues.length > 0)
    .sort((a, b) => (a.type === b.type ? 0 : a.type === 'Task' ? -1 : 1))

  return steps.slice(0, 4).map(({ type: _type, ...rest }) => rest)
}

/** The last `count` lines of a build log, without ANSI colours or timestamps. */
export function logTailOf(text: string, count = 40): string[] {
  return text
    .replace(/\r/g, '')
    .split('\n')
    .map(line =>
      line
        // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes
        .replace(/\u001b\[[0-9;]*m/g, '')
        .replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s/, ''),
    )
    .filter(line => line.trim() !== '')
    .slice(-count)
}

export function workItemHitsOf(json: unknown): WorkItemHit[] {
  return valueOf(json).map(row => {
    const fields = obj(row.fields)

    return {
      id: num(row.id),
      type: str(fields['System.WorkItemType']),
      state: str(fields['System.State']),
      title: str(fields['System.Title']),
      iteration: str(fields['System.IterationPath']),
    }
  })
}

export const wiqlIdsOf = (json: unknown) =>
  arr(obj(json).workItems)
    .map(row => num(row.id))
    .filter(one => one > 0)

/** A title search in the project, newest change first (the browser's search). */
export function titleSearchWiql(project: string, query: string): string {
  const text = query.replace(/'/g, "''")

  return `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = '${project.replace(/'/g, "''")}' AND [System.Title] CONTAINS '${text}' ORDER BY [System.ChangedDate] DESC`
}

/** The sprint's skill-gaps User Story, as CLAUDE.local.md's work-item rule finds it. */
export const skillGapsWiql = (project: string) =>
  `SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'User Story' AND [System.Title] CONTAINS 'skill-gaps' AND [System.IterationPath] = @CurrentIteration('[${project}]\\${project} Team')`

// ---- git: files, commits and diffs from the PR's merge ref ----

/** Git commands for the Files and Commits tabs, run in the repository root. */
export const gitPr = {
  /** Azure Repos keeps the PR's merge commit at refs/pull/<id>/merge: parent 1 is the target, parent 2 the source. */
  fetch: (id: number) => ['git', 'fetch', '--no-tags', '--quiet', 'origin', `refs/pull/${id}/merge`],
  fetched: ['git', 'rev-parse', 'FETCH_HEAD'],
  nameStatus: (sha: string) => ['git', 'diff', '--name-status', '-M', `${sha}^1`, sha],
  numstat: (sha: string) => ['git', 'diff', '--numstat', '-M', `${sha}^1`, sha],
  commits: (sha: string) => ['git', 'log', '--format=%H%x09%an%x09%aI%x09%s', `${sha}^1..${sha}^2`],
  diff: (sha: string, path: string) => ['git', 'diff', '--no-color', '-M', `${sha}^1`, sha, '--', path.replace(/^\//, '')],
  /** What a new PR would change, for its labels. */
  changedSinceMain: ['git', 'diff', '--name-only', 'origin/main...HEAD'],
  template: ['git', 'show', 'HEAD:docs/pull_request_template.md'],
  push: (branch: string) => ['git', 'push', '-u', 'origin', branch],
} as const

const CHANGE: Record<string, PrFile['change']> = { A: 'add', M: 'edit', D: 'delete', R: 'rename' }

/** Changed files with their line counts; `--name-status` and `--numstat` list them in the same order. */
export function filesOf(nameStatus: string, numstat: string): PrFile[] {
  const counts = numstat.split('\n').filter(one => one.trim() !== '')

  return nameStatus
    .split('\n')
    .filter(one => one.trim() !== '')
    .map((line, at) => {
      const parts = line.split('\t')
      const code = (parts[0] ?? '').charAt(0)
      const [added = '0', deleted = '0'] = (counts[at] ?? '').split('\t')

      return {
        path: `/${parts[parts.length - 1] ?? ''}`,
        change: CHANGE[code] ?? 'other',
        added: Number(added) || 0,
        deleted: Number(deleted) || 0,
      }
    })
}

export function commitsOf(log: string): PrCommit[] {
  return log
    .split('\n')
    .filter(one => one.trim() !== '')
    .map(line => {
      const [id = '', author = '', date = '', ...subject] = line.split('\t')

      return { id, author, date, subject: subject.join('\t') }
    })
}

/** The most diff lines the pane draws for one file. */
export const DIFF_MAX_LINES = 1500

/** `git diff` output as lines with old and new line numbers; the file header is dropped. */
export function diffLinesOf(text: string): DiffLine[] {
  const lines: DiffLine[] = []
  let left = 0
  let right = 0
  let isInHunk = false
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw)
    if (hunk) {
      left = Number(hunk[1])
      right = Number(hunk[2])
      isInHunk = true
      lines.push({ kind: '@', text: raw, left: null, right: null })
      continue
    }
    if (!isInHunk || raw.startsWith('\\')) continue
    const mark = raw.charAt(0)
    if (mark === '+') lines.push({ kind: '+', text: raw.slice(1), left: null, right: right++ })
    else if (mark === '-') lines.push({ kind: '-', text: raw.slice(1), left: left++, right: null })
    else if (mark === ' ') lines.push({ kind: ' ', text: raw.slice(1), left: left++, right: right++ })
    else if (raw.startsWith('diff --git')) isInHunk = false
  }

  return lines
}

/** The text the Antigravity browser's "Attach Context" sends: the PR in a few lines, for the prompt. */
export function contextOf(detail: PrDetail, threads: PrThread[] | null): string {
  const failed = detail.policies.filter(one => one.status === 'rejected' || one.status === 'broken').map(one => one.name)
  const open = threads === null ? detail.openThreads : threads.filter(one => one.kind === 'human' && isOpenThread(one.status)).length

  return [
    `PR !${detail.id}: ${detail.title}`,
    `URL: ${detail.url}`,
    `Branch: ${detail.source} -> ${detail.target} (${detail.isDraft ? 'Draft' : detail.status})`,
    detail.workItems.length === 0
      ? 'Work items: none linked'
      : `Work items: ${detail.workItems.map(one => `#${one.id} (${one.type}: ${one.title})`).join(', ')}`,
    `Unresolved human threads: ${open}`,
    failed.length === 0 ? 'Policies: no failures' : `Failed policies: ${failed.join(', ')}`,
  ].join('\n')
}

export type { BuildFailure }
