/** The Azure DevOps repository behind `origin`. */
export type AdoRepo = { org: string; project: string; repository: string }

/** The local checkout, from git alone. */
export type LocalState = {
  root: string
  /** Null on a detached HEAD. */
  branch: string | null
  head: string
  isDefaultBranch: boolean
  /** Lines of `git status --porcelain`: changed, staged and untracked files. */
  dirty: number
  /** Commits not on the upstream; null when the branch has no upstream. */
  ahead: number | null
  /** The upstream as git names it (`origin/feature/x`), or null. */
  upstream: string | null
  /** Commits on the branch since it left origin/main. */
  commits: number
  /** Commits on origin/main the branch lacks. */
  behindMain: number
}

export type PrReviewer = { name: string; vote: number; isRequired: boolean }

export type PrInfo = {
  id: number
  title: string
  /** `active`, `completed` or `abandoned`. */
  status: string
  isDraft: boolean
  /** `succeeded`, `conflicts`, `queued`, … as Azure DevOps reports it. */
  mergeStatus: string
  /** The PR's source head on the server. */
  head: string
  target: string
  descriptionLength: number
  hasResolvedLine: boolean
  reviewers: PrReviewer[]
  url: string
}

export type BuildState = 'passed' | 'failed' | 'running' | 'stale' | 'none'

export type PrBuild = { name: string; status: string; buildId: number | null; isExpired: boolean }

export type PrWorkItem = { id: number; type: string; state: string; title: string }

export type PrRemote = {
  pr: PrInfo | null
  builds: PrBuild[]
  ci: BuildState
  openThreads: number
  resolvedThreads: number
  workItems: PrWorkItem[]
  /** Whether the PR's server head is missing from this checkout's history. */
  isHeadMoved: boolean
  /** The first line of an az failure (not signed in, no network); the rest of the remote is then empty. */
  error: string | null
  fetchedAt: number
}

export type PrReport = {
  repo: AdoRepo
  local: LocalState
  /** Null until the first az read finishes. */
  remote: PrRemote | null
}

declare module 'claude-code' {
  interface PluginState {
    'pull-requests': { report: PrReport | null; isExpanded: boolean }
  }
}
