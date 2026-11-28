import type { AdoRepo, BrowserState, MergeStrategy, PendingWrite, PrDetail } from '../types'
import { type Rest, type RestResult, urls, wiqlIdsOf, workItemHitsOf } from './ado'
import { withResolvedLine } from './priis'

/**
 * Every write the /prs pane can make, as the Antigravity PR browser makes it
 * (agy-pull-requests src/server/ado.ts updatePullRequest and friends). A
 * press only stores a PendingWrite; `describe` is the text on its Confirm
 * card, and `runWrite` sends it once Confirm is pressed.
 */

export const VOTES: { value: number; label: string }[] = [
  { value: 10, label: 'Approve' },
  { value: 5, label: 'Approve with suggestions' },
  { value: 0, label: 'No vote' },
  { value: -5, label: 'Wait for author' },
  { value: -10, label: 'Reject' },
]

export const THREAD_STATUSES: { value: string; label: string }[] = [
  { value: 'active', label: 'Active' },
  { value: 'pending', label: 'Pending' },
  { value: 'fixed', label: 'Resolved' },
  { value: 'wontFix', label: "Won't fix" },
  { value: 'byDesign', label: 'By design' },
  { value: 'closed', label: 'Closed' },
]

export const MERGE_STRATEGIES: { value: MergeStrategy; label: string }[] = [
  { value: 'squash', label: 'Squash commit (PRIIS default)' },
  { value: 'noFastForward', label: 'Merge (no fast-forward)' },
  { value: 'rebase', label: 'Rebase and fast-forward' },
  { value: 'rebaseMerge', label: 'Semi-linear merge' },
]

const NO_ONE = '00000000-0000-0000-0000-000000000000'

const labelOf = <T>(list: { value: T; label: string }[], value: T) => list.find(one => one.value === value)?.label ?? String(value)

const clip = (text: string, size = 70) => {
  const line = text.replace(/\s+/g, ' ').trim()

  return line.length > size ? `${line.slice(0, size - 1)}…` : line
}

/** The Confirm card's sentence: what will change, on which PR. */
export function describe(write: PendingWrite, state: Pick<BrowserState, 'completion'>): string {
  const pr = 'id' in write ? `!${write.id}` : ''
  switch (write.kind) {
    case 'vote':
      return `Vote "${labelOf(VOTES, write.vote)}" on ${pr}`
    case 'draft':
      return write.isDraft ? `Mark ${pr} as draft` : `Publish ${pr}, and move its Active work items to Pull Request`
    case 'label':
      return write.isAdd ? `Add the label "${write.label}" to ${pr}` : `Remove the label "${write.label}" from ${pr}`
    case 'labels':
      return `Add the labels ${write.labels.map(one => `"${one}"`).join(', ')} to ${pr}`
    case 'title':
      return `Rename ${pr} to "${clip(write.title)}"`
    case 'description':
      return `${write.reason} on ${pr} (${write.description.length} characters)`
    case 'autocomplete':
      return write.isSet
        ? `Set auto-complete on ${pr}: ${labelOf(MERGE_STRATEGIES, state.completion.mergeStrategy)}`
        : `Clear auto-complete on ${pr}`
    case 'complete':
      return `Complete ${pr}: ${labelOf(MERGE_STRATEGIES, state.completion.mergeStrategy)}${state.completion.deleteSourceBranch ? ', delete the source branch' : ''}${state.completion.transitionWorkItems ? ', complete its work items' : ''}`
    case 'abandon':
      return `Abandon ${pr}`
    case 'reactivate':
      return `Reactivate ${pr}`
    case 'reply':
      return `Reply on thread #${write.threadId} of ${pr}: "${clip(write.content, 50)}"`
    case 'thread':
      return `Post a ${write.path === '' ? 'general comment' : `comment on ${write.path}${write.line === null ? '' : `:${write.line}`}`} on ${pr}: "${clip(write.content, 40)}"`
    case 'thread-status':
      return `Set thread #${write.threadId} of ${pr} to ${labelOf(THREAD_STATUSES, write.status)}`
    case 'requeue':
      return `Re-queue "${write.name}" on ${pr}`
    case 'wi-link':
      return `Link work item #${write.workItemId} to ${pr}${write.appendResolved ? ' and add "Resolved: #' + write.workItemId + '"' : ''}`
    case 'wi-state':
      return `Set work item #${write.workItemId} to ${write.state}`
    case 'wi-create':
      return `Create a Task "${clip(write.title, 50)}"${write.parentId === null ? '' : ` under #${write.parentId}`}, assigned to you, and link it to ${pr}`
    case 'create-pr':
      return `Create ${write.isDraft ? 'a draft PR' : 'a PR'} ${write.source} → ${write.target}: "${clip(write.title, 50)}"${write.workItemId === null ? '' : `, linked to #${write.workItemId}`}`
    case 'push':
      return `Push ${write.branch} to origin (git push -u origin ${write.branch})`
  }
}

export type WriteContext = {
  repo: AdoRepo
  rest: Rest
  /** The signed-in user's identity id; votes and auto-complete need it. */
  me: string | null
  detail: PrDetail | null
  completion: BrowserState['completion']
  /** The repository's and project's ids, read once. */
  meta: () => Promise<{ repoId: string; projectId: string }>
  /** Runs git in the repository root (push only). */
  git: (argv: readonly string[]) => Promise<{ exitCode: number; stdout: string; stderr?: string }>
}

/** The first useful line of a failed REST call. */
export function restErrorOf(result: RestResult): string {
  const message = typeof result.json === 'object' && result.json !== null ? (result.json as { message?: unknown }).message : null
  const text = typeof message === 'string' && message !== '' ? message : result.text.split('\n')[0] || `HTTP ${result.status}`
  if (result.status === 401 || result.status === 403) return 'Azure DevOps refused the call (az login, or no permission)'

  return text.slice(0, 160)
}

async function send(ctx: WriteContext, call: Parameters<Rest>[0]): Promise<RestResult> {
  const result = await ctx.rest(call)
  if (!result.ok) throw new Error(restErrorOf(result))

  return result
}

const patchPr = (ctx: WriteContext, id: number, body: unknown) => send(ctx, { method: 'PATCH', url: urls.pr(ctx.repo, id), body })

const setWorkItemState = (ctx: WriteContext, id: number, state: string) =>
  send(ctx, {
    method: 'PATCH',
    url: urls.workItem(ctx.repo, id),
    contentType: 'application/json-patch+json',
    body: [{ op: 'replace', path: '/fields/System.State', value: state }],
  })

const prLink = (meta: { repoId: string; projectId: string }, id: number) =>
  `vstfs:///Git/PullRequestId/${meta.projectId}%2F${meta.repoId}%2F${id}`

/** Appends `Resolved: #<id>` to the PR's description, read fresh so nothing typed meanwhile is lost. */
async function appendResolved(ctx: WriteContext, prId: number, workItemId: number) {
  const pr = await send(ctx, { method: 'GET', url: urls.pr(ctx.repo, prId) })
  const description = String((pr.json as { description?: unknown }).description ?? '')
  const next = withResolvedLine(description, workItemId)
  if (next !== description) await patchPr(ctx, prId, { description: next })
}

const completionOptions = (ctx: WriteContext) => ({
  mergeStrategy: ctx.completion.mergeStrategy,
  deleteSourceBranch: ctx.completion.deleteSourceBranch,
  transitionWorkItems: ctx.completion.transitionWorkItems,
  ...(ctx.completion.message.trim() === '' ? {} : { mergeCommitMessage: ctx.completion.message }),
})

/** Sends the write; resolves to the notice shown after it, throws with the reason it failed. */
export async function runWrite(write: PendingWrite, ctx: WriteContext): Promise<string> {
  const { repo } = ctx
  switch (write.kind) {
    case 'vote': {
      if (ctx.me === null) throw new Error('Your Azure DevOps user could not be read, so the vote cannot be cast')
      await send(ctx, { method: 'PUT', url: urls.reviewer(repo, write.id, ctx.me), body: { id: ctx.me, vote: write.vote } })

      return `Voted "${labelOf(VOTES, write.vote)}" on !${write.id}`
    }
    case 'draft': {
      await patchPr(ctx, write.id, { isDraft: write.isDraft })
      if (write.isDraft) return `Moved !${write.id} to draft`
      const moved: number[] = []
      for (const one of ctx.detail?.id === write.id ? ctx.detail.workItems : []) {
        if (one.state !== 'Active') continue
        await setWorkItemState(ctx, one.id, 'Pull Request')
        moved.push(one.id)
      }

      return `Published !${write.id}${moved.length > 0 ? `; ${moved.map(one => `#${one}`).join(', ')} → Pull Request` : ''}`
    }
    case 'label':
      if (write.isAdd) await send(ctx, { method: 'POST', url: urls.labels(repo, write.id), body: { name: write.label } })
      else await send(ctx, { method: 'DELETE', url: urls.label(repo, write.id, write.label) })

      return write.isAdd ? `Added "${write.label}"` : `Removed "${write.label}"`
    case 'labels':
      for (const label of write.labels) await send(ctx, { method: 'POST', url: urls.labels(repo, write.id), body: { name: label } })

      return `Added ${write.labels.join(', ')}`
    case 'title':
      await patchPr(ctx, write.id, { title: write.title })

      return 'Title updated'
    case 'description':
      await patchPr(ctx, write.id, { description: write.description })

      return 'Description updated'
    case 'autocomplete':
      if (!write.isSet) {
        await patchPr(ctx, write.id, { autoCompleteSetBy: { id: NO_ONE } })

        return 'Auto-complete cleared'
      }
      if (ctx.me === null) throw new Error('Your Azure DevOps user could not be read, so auto-complete cannot be set')
      await patchPr(ctx, write.id, { autoCompleteSetBy: { id: ctx.me }, completionOptions: completionOptions(ctx) })

      return 'Auto-complete set'
    case 'complete': {
      // Completing names the source commit it merges, read now: a push meanwhile must not merge unseen.
      const pr = await send(ctx, { method: 'GET', url: urls.pr(repo, write.id) })
      const last = (pr.json as { lastMergeSourceCommit?: unknown }).lastMergeSourceCommit
      if (typeof last !== 'object' || last === null) throw new Error('The merge is still being evaluated; try again shortly')
      await patchPr(ctx, write.id, { status: 'completed', lastMergeSourceCommit: last, completionOptions: completionOptions(ctx) })

      return `Completed !${write.id}`
    }
    case 'abandon':
      await patchPr(ctx, write.id, { status: 'abandoned' })

      return `Abandoned !${write.id}`
    case 'reactivate':
      await patchPr(ctx, write.id, { status: 'active' })

      return `Reactivated !${write.id}`
    case 'reply':
      await send(ctx, {
        method: 'POST',
        url: urls.comments(repo, write.id, write.threadId),
        body: { content: write.content, parentCommentId: 1, commentType: 1 },
      })

      return `Replied on #${write.threadId}`
    case 'thread': {
      const anchor =
        write.path === ''
          ? {}
          : {
              threadContext: {
                filePath: write.path.startsWith('/') ? write.path : `/${write.path}`,
                ...(write.line === null
                  ? {}
                  : { rightFileStart: { line: write.line, offset: 1 }, rightFileEnd: { line: write.line, offset: 1 } }),
              },
            }
      await send(ctx, {
        method: 'POST',
        url: urls.threads(repo, write.id),
        body: { comments: [{ parentCommentId: 0, content: write.content, commentType: 1 }], status: 'active', ...anchor },
      })

      return 'Comment posted'
    }
    case 'thread-status':
      await send(ctx, { method: 'PATCH', url: urls.thread(repo, write.id, write.threadId), body: { status: write.status } })

      return `Thread #${write.threadId} → ${labelOf(THREAD_STATUSES, write.status)}`
    case 'requeue':
      await send(ctx, { method: 'PATCH', url: urls.evaluation(repo, write.evaluationId) })

      return `Re-queued ${write.name}`
    case 'wi-link': {
      const meta = await ctx.meta()
      await send(ctx, {
        method: 'PATCH',
        url: urls.workItem(repo, write.workItemId),
        contentType: 'application/json-patch+json',
        body: [{ op: 'add', path: '/relations/-', value: { rel: 'ArtifactLink', url: prLink(meta, write.id), attributes: { name: 'Pull Request' } } }],
      })
      // A draft's work item is Active; a published PR's is Pull Request (CLAUDE.local.md's work-item rule).
      await setWorkItemState(ctx, write.workItemId, ctx.detail?.id === write.id && ctx.detail.isDraft ? 'Active' : 'Pull Request')
      if (write.appendResolved) await appendResolved(ctx, write.id, write.workItemId)

      return `Linked #${write.workItemId}`
    }
    case 'wi-state':
      await setWorkItemState(ctx, write.workItemId, write.state)

      return `#${write.workItemId} → ${write.state}`
    case 'wi-create': {
      const meta = await ctx.meta()
      let area = repo.project
      let iteration = ''
      if (write.parentId !== null) {
        // The Task takes its parent's area and sprint.
        const parent = (await send(ctx, { method: 'GET', url: urls.workItem(repo, write.parentId) })).json as { fields?: Record<string, unknown> }
        area = String(parent.fields?.['System.AreaPath'] ?? area)
        iteration = String(parent.fields?.['System.IterationPath'] ?? '')
      }
      const isDraft = ctx.detail?.id === write.id ? ctx.detail.isDraft : true
      const ops: unknown[] = [
        { op: 'add', path: '/fields/System.Title', value: write.title },
        { op: 'add', path: '/fields/System.AreaPath', value: area },
        { op: 'add', path: '/fields/System.State', value: isDraft ? 'Active' : 'Pull Request' },
        { op: 'add', path: '/fields/System.Description', value: `Implements PR !${write.id}` },
        ...(iteration === '' ? [] : [{ op: 'add', path: '/fields/System.IterationPath', value: iteration }]),
        ...(ctx.me === null ? [] : [{ op: 'add', path: '/fields/System.AssignedTo', value: ctx.me }]),
        { op: 'add', path: '/relations/-', value: { rel: 'ArtifactLink', url: prLink(meta, write.id), attributes: { name: 'Pull Request' } } },
        ...(write.parentId === null
          ? []
          : [{ op: 'add', path: '/relations/-', value: { rel: 'System.LinkTypes.Hierarchy-Reverse', url: `${urls.workItem(repo, write.parentId).split('?')[0]}` } }]),
      ]
      const created = await send(ctx, { method: 'POST', url: urls.newTask(repo), contentType: 'application/json-patch+json', body: ops })
      const id = Number((created.json as { id?: unknown }).id)
      if (write.appendResolved && id > 0) await appendResolved(ctx, write.id, id)

      return `Created and linked Task #${id}`
    }
    case 'create-pr': {
      const created = await send(ctx, {
        method: 'POST',
        url: urls.createPr(repo),
        body: {
          sourceRefName: `refs/heads/${write.source.replace(/^refs\/heads\//, '')}`,
          targetRefName: `refs/heads/${write.target.replace(/^refs\/heads\//, '')}`,
          title: write.title,
          description: write.description,
          isDraft: write.isDraft,
          ...(write.workItemId === null ? {} : { workItemRefs: [{ id: String(write.workItemId) }] }),
        },
      })
      const id = Number((created.json as { pullRequestId?: unknown }).pullRequestId)
      // Labels and the work item's state are best effort, as in the browser: the PR exists either way.
      for (const label of write.labels) await ctx.rest({ method: 'POST', url: urls.labels(repo, id), body: { name: label } })
      if (write.workItemId !== null) {
        await ctx.rest({
          method: 'PATCH',
          url: urls.workItem(repo, write.workItemId),
          contentType: 'application/json-patch+json',
          body: [{ op: 'replace', path: '/fields/System.State', value: write.isDraft ? 'Active' : 'Pull Request' }],
        })
      }

      return `Created !${id}`
    }
    case 'push': {
      const run = await ctx.git(['git', 'push', '-u', 'origin', write.branch])
      if (run.exitCode !== 0) throw new Error((run.stderr ?? '').split('\n').find(one => one.trim() !== '') ?? 'git push failed')

      return `Pushed ${write.branch}`
    }
  }
}

/** Work items for the link form: an id (with or without `#`) is read directly, anything else searched in titles. */
export async function searchWorkItems(ctx: Pick<WriteContext, 'repo' | 'rest'>, query: string, wiql: (text: string) => string) {
  const text = query.trim().replace(/^#/, '')
  let ids: number[]
  if (/^\d+$/.test(text)) ids = [Number(text)]
  else {
    const found = await ctx.rest({ method: 'POST', url: urls.wiql(ctx.repo), body: { query: wiql(text) } })
    if (!found.ok) throw new Error(restErrorOf(found))
    ids = wiqlIdsOf(found.json).slice(0, 15)
  }
  if (ids.length === 0) return []
  const read = await ctx.rest({ method: 'GET', url: urls.workItems(ctx.repo, ids) })
  if (!read.ok) throw new Error(restErrorOf(read))

  return workItemHitsOf(read.json)
}
