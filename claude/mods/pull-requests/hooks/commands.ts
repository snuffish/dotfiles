import type { AdoRepo } from '../types'

/**
 * The reads the band and the /prs list run, by name: git plumbing on the
 * checkout and `az` reads of the pull requests. The /prs pane's writes, and
 * its reads of threads, logs and work items, are REST calls in ado.ts and
 * writes.ts, each sent only after its Confirm.
 */

/** The repositories the band shows for; any other repo gets no band. */
export const REPOSITORIES = new Set(['GR.PRIIS'])

export const DEFAULT_BRANCHES = new Set(['main', 'master'])

const decode = (part: string) => {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

const SHAPES = [
  // contoso@vs-ssh.visualstudio.com:v3/contoso/Shop/GR.PRIIS, git@ssh.dev.azure.com:v3/org/project/repo
  /:v3\/([^/]+)\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/,
  // https://org@dev.azure.com/org/project/_git/repo
  /dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/]+?)(?:\.git)?\/?$/,
  // https://org.visualstudio.com/[DefaultCollection/]project/_git/repo
  /\/\/(?:[^@/]+@)?([^./]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/]+?)(?:\.git)?\/?$/,
]

/** The Azure DevOps repository an `origin` URL points at, or null for any other host. */
export function adoRepoOf(remote: string): AdoRepo | null {
  const url = remote.trim()
  for (const shape of SHAPES) {
    const found = url.match(shape)
    if (found?.[1] && found[2] && found[3]) {
      return { org: decode(found[1]), project: decode(found[2]), repository: decode(found[3]) }
    }
  }

  return null
}

export const orgUrlOf = (repo: AdoRepo) => `https://dev.azure.com/${encodeURIComponent(repo.org)}`

export const prUrlOf = (repo: AdoRepo, id: number) =>
  `${orgUrlOf(repo)}/${encodeURIComponent(repo.project)}/_git/${encodeURIComponent(repo.repository)}/pullrequest/${id}`

/** Git reads, run in the repository root. */
export const git = {
  top: ['git', 'rev-parse', '--show-toplevel'],
  origin: ['git', 'remote', 'get-url', 'origin'],
  branch: ['git', 'symbolic-ref', '--quiet', '--short', 'HEAD'],
  head: ['git', 'rev-parse', 'HEAD'],
  status: ['git', 'status', '--porcelain'],
  upstream: ['git', 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'],
  ahead: ['git', 'rev-list', '--count', '@{upstream}..HEAD'],
  commits: ['git', 'rev-list', '--count', '--no-merges', 'origin/main..HEAD'],
  behindMain: ['git', 'rev-list', '--count', 'HEAD..origin/main'],
  /** Exit 0: the PR head is in this checkout's history; 1 or 128: it is not (moved, or never fetched). */
  hasCommit: (sha: string) => ['git', 'merge-base', '--is-ancestor', sha, 'HEAD'],
} as const

const PR_FIELDS =
  '[].{id:pullRequestId,title:title,status:status,isDraft:isDraft,mergeStatus:mergeStatus,' +
  'head:lastMergeSourceCommit.commitId,target:targetRefName,' +
  'reviewers:reviewers[].{name:displayName,vote:vote,isRequired:isRequired}}'

/** A PR as the /prs pane lists it; parsed in browse.ts. */
const ROW_FIELDS =
  '{id:pullRequestId,title:title,status:status,isDraft:isDraft,' +
  'author:createdBy.displayName,authorId:createdBy.id,created:creationDate,' +
  'source:sourceRefName,target:targetRefName,labels:labels[].name,mergeStatus:mergeStatus,' +
  'reviewers:reviewers[].{id:id,name:displayName,vote:vote,isRequired:isRequired}}'

/** Azure DevOps' application id, for `az rest --resource`. */
const ADO_RESOURCE = '499b84ac-1321-427f-aa17-267ca6975798'

/** `az` reads of the branch's pull request; `-o json` on each, parsed in status.ts. */
export const az = {
  prs: (repo: AdoRepo, branch: string) => [
    'az', 'repos', 'pr', 'list',
    '--org', orgUrlOf(repo), '--project', repo.project, '--repository', repo.repository,
    '--source-branch', branch, '--status', 'all', '--top', '10',
    '--query', PR_FIELDS, '-o', 'json',
  ],
  /** The full description: `pr list` cuts it at 400 characters. */
  description: (repo: AdoRepo, id: number) => [
    'az', 'repos', 'pr', 'show', '--id', String(id), '--org', orgUrlOf(repo),
    '--query', '{description:description}', '-o', 'json',
  ],
  policies: (repo: AdoRepo, id: number) => [
    'az', 'repos', 'pr', 'policy', 'list', '--id', String(id), '--org', orgUrlOf(repo),
    '--query',
    '[].{name:configuration.type.displayName,display:configuration.settings.displayName,' +
      'status:status,buildId:context.buildId,isExpired:context.isExpired,isBlocking:configuration.isBlocking,evaluationId:evaluationId}',
    '-o', 'json',
  ],
  workItems: (repo: AdoRepo, id: number) => [
    'az', 'repos', 'pr', 'work-item', 'list', '--id', String(id), '--org', orgUrlOf(repo),
    '--query',
    '[].{id:id,type:fields."System.WorkItemType",state:fields."System.State",title:fields."System.Title"}',
    '-o', 'json',
  ],
  threads: (repo: AdoRepo, id: number) => [
    'az', 'devops', 'invoke', '--org', orgUrlOf(repo),
    '--area', 'git', '--resource', 'pullRequestThreads',
    '--route-parameters', `project=${repo.project}`, `repositoryId=${repo.repository}`, `pullRequestId=${id}`,
    '--api-version', '7.1',
    '--query', 'value[?!isDeleted].{status:status,type:comments[0].commentType}',
    '-o', 'json',
  ],
  /** The /prs pane's list: every active PR (Active, Mine and Review filter it), or the latest completed ones. */
  list: (repo: AdoRepo, status: 'active' | 'completed' | 'abandoned') => [
    'az', 'repos', 'pr', 'list',
    '--org', orgUrlOf(repo), '--project', repo.project, '--repository', repo.repository,
    '--status', status, '--top', status === 'active' ? '100' : '30',
    '--query', `[].${ROW_FIELDS}`, '-o', 'json',
  ],
  /** One PR for the /prs pane's detail, with its full description. */
  show: (repo: AdoRepo, id: number) => [
    'az', 'repos', 'pr', 'show', '--id', String(id), '--org', orgUrlOf(repo),
    '--query', `${ROW_FIELDS.slice(0, -1)},description:description,autoComplete:autoCompleteSetBy.displayName}`, '-o', 'json',
  ],
  /** The signed-in user's Azure DevOps identity id (`az repos` has no "me"); the resource id is Azure DevOps'. */
  me: (repo: AdoRepo) => [
    'az', 'rest', '--method', 'get', '--resource', ADO_RESOURCE,
    '--url', `${orgUrlOf(repo)}/_apis/connectionData`,
    '--query', 'authenticatedUser.id', '-o', 'tsv',
  ],
} as const
