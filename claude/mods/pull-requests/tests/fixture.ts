import { az, git } from '../hooks/commands'

export const ROOT = '/work/GR.PRIIS'
export const REPO = { org: 'grutbildning', project: 'PRIIS', repository: 'GR.PRIIS' }
export const HEAD = 'd6a3f6fa50b5640a3f1a34319d31ec47c8df3ee8'
export const BRANCH = 'feature/31438_review'
export const PR_URL = 'https://dev.azure.com/grutbildning/PRIIS/_git/GR.PRIIS/pullrequest/19300'

type Run = { exitCode: number; stdout: string; stderr: string; isStdoutTruncated: boolean; isStderrTruncated: boolean }

const ok = (stdout: string): Run => ({ exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })
const fail = (stderr = '', exitCode = 1): Run => ({ exitCode, stdout: '', stderr, isStdoutTruncated: false, isStderrTruncated: false })

export const draftPr = {
  id: 19300,
  title: '#31438: Add the review page',
  status: 'active',
  isDraft: true,
  mergeStatus: 'succeeded',
  head: HEAD,
  target: 'refs/heads/main',
  reviewers: [{ name: 'Ada', vote: 0, isRequired: true }],
}

export const build = (display: string, status: string, buildId: number | null = 99_000) => ({
  name: 'Build',
  display,
  status,
  buildId,
  isExpired: false,
})

export type Scenario = {
  origin?: string
  branch?: string | null
  dirty?: string
  /** Null: no upstream. */
  ahead?: number | null
  commits?: number
  behind?: number
  /** A string is the stderr of a failed `az repos pr list`. */
  prs?: unknown[] | string
  policies?: unknown[]
  workItems?: unknown[]
  threads?: unknown[]
  hasHead?: boolean
}

/** The output of every command the mod runs, keyed by its argv joined with spaces. */
export function runsFor(s: Scenario): Record<string, Run> {
  const branch = s.branch === undefined ? BRANCH : s.branch
  const ahead = s.ahead === undefined ? 0 : s.ahead
  const runs: Record<string, Run> = {
    [git.top.join(' ')]: ok(`${ROOT}\n`),
    [git.origin.join(' ')]: ok(`${s.origin ?? 'grutbildning@vs-ssh.visualstudio.com:v3/grutbildning/PRIIS/GR.PRIIS'}\n`),
    [git.branch.join(' ')]: branch === null ? fail() : ok(`${branch}\n`),
    [git.head.join(' ')]: ok(`${HEAD}\n`),
    [git.status.join(' ')]: ok(s.dirty ?? ''),
    [git.upstream.join(' ')]: ahead === null ? fail('no upstream', 128) : ok(`origin/${branch}\n`),
    [git.ahead.join(' ')]: ahead === null ? fail('no upstream', 128) : ok(`${ahead}\n`),
    [git.commits.join(' ')]: ok(`${s.commits ?? 3}\n`),
    [git.behindMain.join(' ')]: ok(`${s.behind ?? 0}\n`),
    [git.hasCommit(HEAD).join(' ')]: s.hasHead === false ? fail('', 1) : ok(''),
  }
  if (branch !== null) {
    runs[az.prs(REPO, branch).join(' ')] = typeof s.prs === 'string' ? fail(s.prs) : ok(JSON.stringify(s.prs ?? [draftPr]))
  }
  runs[az.description(REPO, 19300).join(' ')] = ok(JSON.stringify({ description: 'Summary\n\nResolved: #31500' }))
  runs[az.policies(REPO, 19300).join(' ')] = ok(JSON.stringify(s.policies ?? []))
  runs[az.workItems(REPO, 19300).join(' ')] = ok(
    JSON.stringify(s.workItems ?? [{ id: 31500, type: 'Task', state: 'Active', title: 'Review page' }]),
  )
  runs[az.threads(REPO, 19300).join(' ')] = ok(JSON.stringify(s.threads ?? []))

  return runs
}
