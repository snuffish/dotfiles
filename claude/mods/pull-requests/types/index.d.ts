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
export type BrowseTab = 'active' | 'mine' | 'review' | 'completed' | 'abandoned'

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
export type PrPolicy = {
  name: string
  status: string
  isBlocking: boolean
  buildId: number | null
  isExpired: boolean
  /** The policy evaluation's id, for Re-queue; '' when az did not return it. */
  evaluationId: string
}

/** The PR open in the pane's detail view. */
export type PrDetail = PrRow & {
  description: string
  url: string
  policies: PrPolicy[]
  workItems: PrWorkItem[]
  openThreads: number
  resolvedThreads: number
  /** Who set auto-complete; '' when it is not set. */
  autoCompleteBy: string
  /** The first line of an az failure; the rest of the detail is then the list row's. */
  error: string | null
  fetchedAt: number
}

/** The detail's tabs, as in the Antigravity PR browser. */
export type DetailTab = 'overview' | 'threads' | 'files' | 'commits'

/** What the list read leaves out, read per active PR in the background (the Antigravity browser's enrichment). */
export type PrEnrichment = {
  ci: 'succeeded' | 'failed' | 'running' | 'queued' | 'none'
  openThreads: number
  workItemIds: number[]
  fetchedAt: number
}

/** system: votes and pushes; coverage: the test service; ai: an "AI review" comment; human: everything else. */
export type ThreadKind = 'system' | 'coverage' | 'ai' | 'human'

export type PrComment = { id: number; author: string; content: string; published: string }

export type PrThread = {
  id: number
  /** `active`, `pending`, `fixed`, `wontFix`, `byDesign`, `closed`, or '' for system threads. */
  status: string
  kind: ThreadKind
  /** Repo path with a leading `/`; '' for a general thread. */
  path: string
  line: number | null
  comments: PrComment[]
}

export type PrCommit = { id: string; subject: string; author: string; date: string }

/** One changed file between the PR merge ref's two parents. */
export type PrFile = { path: string; change: 'add' | 'edit' | 'delete' | 'rename' | 'other'; added: number; deleted: number }

/** One diff line: ` ` context, `+` added, `-` removed, `@` a hunk header; `right` is the line in the new file. */
export type DiffLine = { kind: ' ' | '+' | '-' | '@'; text: string; left: number | null; right: number | null }

/** The PR's threads, files and commits: read when their tab opens. */
export type PrExtra = {
  id: number
  threads: PrThread[] | null
  /** The merge ref the files and commits were read from (`refs/pull/<id>/merge`). */
  mergeSha: string
  files: PrFile[] | null
  commits: PrCommit[] | null
  error: string | null
}

export type BuildFailureStep = { name: string; result: string; issues: string[]; logTail: string[] }

export type BuildFailure = { buildId: number; steps: BuildFailureStep[]; error: string | null }

export type WorkItemHit = { id: number; type: string; state: string; title: string; iteration: string }

export type MergeStrategy = 'squash' | 'noFastForward' | 'rebase' | 'rebaseMerge'

/** Saved in the mod's store: the Antigravity browser's prefs that apply to a terminal pane. */
export type PanePrefs = {
  hideAiThreads: boolean
  hideSystemThreads: boolean
  hideCoverageBot: boolean
  mergeStrategy: MergeStrategy
  deleteSourceBranch: boolean
  transitionWorkItems: boolean
}

/**
 * A write waiting for Confirm. Every change to Azure DevOps or git goes
 * through one, so nothing is sent by a single press.
 */
export type PendingWrite =
  | { kind: 'vote'; id: number; vote: number }
  | { kind: 'draft'; id: number; isDraft: boolean }
  | { kind: 'label'; id: number; label: string; isAdd: boolean }
  | { kind: 'labels'; id: number; labels: string[] }
  | { kind: 'title'; id: number; title: string }
  | { kind: 'description'; id: number; description: string; reason: string }
  | { kind: 'autocomplete'; id: number; isSet: boolean }
  | { kind: 'complete'; id: number }
  | { kind: 'abandon'; id: number }
  | { kind: 'reactivate'; id: number }
  | { kind: 'reply'; id: number; threadId: number; content: string }
  | { kind: 'thread'; id: number; content: string; path: string; line: number | null }
  | { kind: 'thread-status'; id: number; threadId: number; status: string }
  | { kind: 'requeue'; id: number; evaluationId: string; name: string }
  | { kind: 'wi-link'; id: number; workItemId: number; appendResolved: boolean }
  | { kind: 'wi-state'; id: number; workItemId: number; state: string }
  | { kind: 'wi-create'; id: number; parentId: number | null; title: string; appendResolved: boolean }
  | { kind: 'create-pr'; source: string; target: string; title: string; description: string; isDraft: boolean; labels: string[]; workItemId: number | null }
  | { kind: 'push'; branch: string }

/** The form open over the detail or the list: what an Input in it edits. */
export type PaneForm =
  | { kind: 'title'; id: number; value: string }
  | { kind: 'description'; id: number; value: string }
  | { kind: 'labels'; id: number; custom: string }
  | { kind: 'reply'; id: number; threadId: number; value: string }
  | { kind: 'thread'; id: number; path: string; line: number | null; value: string }
  | { kind: 'work-item'; id: number; mode: 'create' | 'link'; parentId: string; title: string; query: string; hits: WorkItemHit[] | null; appendResolved: boolean }
  | { kind: 'new-pr'; source: string; target: string; title: string; description: string; workItemId: string; isDraft: boolean; labels: string[]; note: string }
  | { kind: 'settings' }

export type BrowserState = {
  tab: BrowseTab
  isDraftsHidden: boolean
  /** The search box: matched against `!id`, title, source branch and author. */
  query: string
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
  /** The signed-in user's identity id, for Mine and Review; null until read or when the read failed. */
  me: string | null
  active: PrListRead | null
  completed: PrListRead | null
  abandoned: PrListRead | null
  detail: PrDetail | null
  /** What is being read now, shown in the pane's header. */
  loading: string | null
  /** Per active PR id: CI, open human threads and linked work items. */
  enrichment: Record<string, PrEnrichment>
  detailTab: DetailTab
  extra: PrExtra | null
  /** Threads tab: which statuses show; `expanded` lists threads whose comments are shown. */
  threadStatus: 'all' | 'open' | 'resolved'
  expanded: number[]
  /** Files tab: the file whose diff is shown, and its lines. */
  file: string | null
  diff: { path: string; lines: DiffLine[] | null; error: string | null } | null
  /** Build failure logs by build id, read when a failed policy is expanded. */
  failures: Record<string, BuildFailure>
  prefs: PanePrefs
  /** Complete / auto-complete options while their confirm card is open. */
  completion: { mergeStrategy: MergeStrategy; deleteSourceBranch: boolean; transitionWorkItems: boolean; message: string }
  form: PaneForm | null
  pending: PendingWrite | null
  /** The last write's outcome, under the header until the next press. */
  notice: { text: string; tone: 'success' | 'error' } | null
}

declare module 'claude-code' {
  interface PluginState {
    'pull-requests': { report: PrReport | null; isExpanded: boolean; browser: BrowserState }
  }
}
