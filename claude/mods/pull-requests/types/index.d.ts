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

/** The /prs pane's list tabs. Active, Mine and Review filter one read of the active PRs. */
export type BrowseTab = 'active' | 'mine' | 'review' | 'completed'

/** A reviewer as the PR list and the PR detail read it; `id` is the Azure DevOps identity id. */
export type PrPerson = { id: string; name: string; vote: number; isRequired: boolean }

/** One PR in the pane's list. */
export type PrRow = {
  id: number
  title: string
  status: string
  isDraft: boolean
  author: string
  authorId: string
  /** ISO time the PR was created. */
  created: string
  /** Branch names without `refs/heads/`. */
  source: string
  target: string
  labels: string[]
  reviewers: PrPerson[]
  /** `succeeded`, `conflicts`, `queued`, … as `az repos pr list` reports it; '' when not read. */
  mergeStatus: string
}

/** One `az repos pr list` read: the active PRs (for three tabs) or the completed ones. */
export type PrListRead = { rows: PrRow[]; error: string | null; fetchedAt: number }

/** A branch policy on the PR: builds, reviewer count, comment resolution, work-item linking. */
export type PrPolicy = { name: string; status: string; isBlocking: boolean; buildId: number | null; isExpired: boolean }

/** The PR open in the pane's detail view. */
export type PrDetail = PrRow & {
  description: string
  url: string
  policies: PrPolicy[]
  workItems: PrWorkItem[]
  openThreads: number
  resolvedThreads: number
  /** The first line of an az failure; the rest of the detail is then the list row's. */
  error: string | null
  fetchedAt: number
}

export type BrowserState = {
  tab: BrowseTab
  isDraftsHidden: boolean
  /** The label chip that filters the list; null shows every label. */
  label: string | null
  /** Open reviewer threads per PR id, from each detail read so far: the list read has no thread counts. */
  openThreads: Record<string, number>
  /** When the auto-refresh last ticked, so "read 2m ago" redraws while nothing else changes. */
  clockAt: number
  /** The first list row shown: a pane cannot scroll, so Up and Down move this window. */
  top: number
  /** The PR whose detail is open; null shows the list. */
  selected: number | null
  /** The first description line shown in the detail. */
  descriptionTop: number
  /** The signed-in user's identity id, for Mine and Review; null until read or when the read failed. */
  me: string | null
  active: PrListRead | null
  completed: PrListRead | null
  detail: PrDetail | null
  /** What is being read now, shown in the pane's header. */
  loading: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'pull-requests': { report: PrReport | null; isExpanded: boolean; browser: BrowserState }
  }
}
