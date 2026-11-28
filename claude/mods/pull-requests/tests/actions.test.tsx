import { expect, mock, test } from 'claude-code/testing'

import { gitPr, tokenArgv, urls } from '../hooks/ado'
import { az } from '../hooks/commands'
import { build, REPO, ROOT, runsFor } from './fixture'

/**
 * The features ported from the Antigravity PR browser: search, Abandoned,
 * list enrichment, every write behind Confirm, the Threads, Files and
 * Commits tabs, build logs, work items and New PR.
 */

type Body = Extract<Parameters<typeof test>[1], (...args: any[]) => unknown>
type Kit = Parameters<Body>[0]
type On = Parameters<Body>[1]
type Run = { exitCode: number; stdout: string; stderr: string; isStdoutTruncated: boolean; isStderrTruncated: boolean }
type Sent = { method: string; url: string; body: unknown }

const ME = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'
const SHA = 'feedface00000000000000000000000000000000'
const META = { id: 'repo-guid', project: { id: 'project-guid' } }

const ok = (stdout: string): Run => ({ exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })
const fail = (stderr: string): Run => ({ exitCode: 1, stdout: '', stderr, isStdoutTruncated: false, isStderrTruncated: false })

const person = (id: string, name: string, vote = 0) => ({ id, name, vote, isRequired: null })

const row = (id: number, title: string, extra: Record<string, unknown> = {}) => ({
  id,
  title,
  status: 'active',
  isDraft: false,
  author: 'Sam Berg',
  authorId: OTHER,
  created: '2026-11-28T22:14:56.722230+00:00',
  source: `refs/heads/feature/${id}_settings-page`,
  target: 'refs/heads/main',
  labels: ['Frontend'],
  reviewers: [person(ME, 'Kim Lind'), person(OTHER, 'Sam Berg')],
  ...extra,
})

const ACTIVE = [
  row(501, '#501: Add a settings page'),
  row(502, 'Show the area in the card', { isDraft: true, labels: ['Backend'], target: 'refs/heads/release/2.11' }),
]

const DIFF = [
  'diff --git a/frontend/src/a.ts b/frontend/src/a.ts',
  'index 1..2 100644',
  '--- a/frontend/src/a.ts',
  '+++ b/frontend/src/a.ts',
  '@@ -1,3 +1,3 @@',
  ' const a = 1',
  '-const b = 2',
  '+const b = 3',
  ' export { a, b }',
].join('\n')

/** The pane's az and git reads, plus REST answers by `METHOD url`; every REST call is recorded. */
function arrange(on: On, answers: Record<string, unknown> = {}, extra: { detail?: Record<string, unknown>; workItems?: unknown[] } = {}) {
  const runs: Record<string, Run> = {
    ...runsFor({ branch: 'feature/501_settings-page', prs: [] }),
    [az.list(REPO, 'active').join(' ')]: ok(JSON.stringify(ACTIVE)),
    [az.list(REPO, 'completed').join(' ')]: ok('[]'),
    [az.list(REPO, 'abandoned').join(' ')]: ok(JSON.stringify([row(400, 'An abandoned idea', { status: 'abandoned' })])),
    [az.me(REPO).join(' ')]: ok(`${ME}\n`),
    [az.show(REPO, 501).join(' ')]: ok(
      JSON.stringify({ ...ACTIVE[0], labels: null, mergeStatus: 'succeeded', description: 'Adds a settings page for the PO.', ...extra.detail }),
    ),
    [az.policies(REPO, 501).join(' ')]: ok(
      JSON.stringify([{ ...build('GR.PRIIS - CI Frontend', 'rejected', 77), isBlocking: true, evaluationId: 'eval-1' }]),
    ),
    [az.workItems(REPO, 501).join(' ')]: ok(JSON.stringify(extra.workItems ?? [])),
    [az.threads(REPO, 501).join(' ')]: ok(JSON.stringify([{ status: 'active', type: 'text' }])),
    [tokenArgv.join(' ')]: ok(JSON.stringify({ token: 'tok', expires: 4_000_000_000 })),
    [gitPr.fetch(501).join(' ')]: ok(''),
    [gitPr.fetched.join(' ')]: ok(`${SHA}\n`),
    [gitPr.nameStatus(SHA).join(' ')]: ok('M\tfrontend/src/a.ts\nA\tbackend/B.cs\n'),
    [gitPr.numstat(SHA).join(' ')]: ok('1\t1\tfrontend/src/a.ts\n10\t0\tbackend/B.cs\n'),
    [gitPr.commits(SHA).join(' ')]: ok(`${'c'.repeat(40)}\tSam Berg\t2026-11-28T10:00:00+01:00\tAdd the page\n`),
    [gitPr.diff(SHA, '/frontend/src/a.ts').join(' ')]: ok(DIFF),
    [gitPr.changedSinceMain.join(' ')]: ok('frontend/src/a.ts\n'),
    [gitPr.template.join(' ')]: ok('#### PR Classification\n\n#### PR Summary\n\nResolved: #<work item id>\n'),
  }
  const threads = {
    value: [
      {
        id: 7,
        status: 'active',
        threadContext: { filePath: '/frontend/src/a.ts', rightFileStart: { line: 2, offset: 1 } },
        comments: [
          { id: 1, author: { displayName: 'Kim Lind' }, content: 'Why 3?', publishedDate: '2026-11-28T10:00:00Z', commentType: 'text' },
          { id: 2, author: { displayName: 'Sam Berg' }, content: 'The spec says so.', publishedDate: '2026-11-28T11:00:00Z', commentType: 'text' },
        ],
      },
      {
        id: 8,
        status: 'fixed',
        comments: [{ id: 1, author: { displayName: 'Bot' }, content: 'AI review: looks fine', publishedDate: '2026-11-28T10:00:00Z', commentType: 'text' }],
      },
      { id: 9, status: null, comments: [{ id: 1, author: { displayName: 'Sam Berg' }, content: 'voted', commentType: 'system' }] },
    ],
  }
  const rest: Record<string, unknown> = {
    [`GET ${urls.repoMeta(REPO)}`]: META,
    [`GET ${urls.threads(REPO, 501)}`]: threads,
    [`GET ${urls.threads(REPO, 502)}`]: { value: [] },
    [`GET ${urls.evaluations(REPO, 'project-guid', 501)}`]: { value: [{ status: 'rejected', context: { buildId: 77 } }] },
    [`GET ${urls.evaluations(REPO, 'project-guid', 502)}`]: { value: [] },
    [`GET ${urls.prWorkItems(REPO, 501)}`]: { value: [{ id: '40001' }] },
    [`GET ${urls.prWorkItems(REPO, 502)}`]: { value: [] },
    ...answers,
  }
  const sent: Sent[] = []
  const filled: string[] = []
  const copied: string[] = []
  const ran: string[] = []
  const clock = mock.clock(on)
  on('session.cwd', () => ({ value: ROOT }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('process.run', ($, e) => {
    ran.push(e.argv.join(' '))

    return { value: runs[e.argv.join(' ')] ?? fail(`no fixture: ${e.argv.join(' ')}`) }
  })
  on('http.fetch', ($, e) => {
    const method = e.init?.method ?? 'GET'
    const body = typeof e.init?.body === 'string' ? JSON.parse(e.init.body) : undefined
    sent.push({ method, url: e.url, body })
    const key = `${method} ${e.url}`
    const answer = key in rest ? rest[key] : method === 'GET' ? undefined : {}
    const text = answer === undefined ? 'not found' : typeof answer === 'string' ? answer : JSON.stringify(answer)

    return { value: { status: answer === undefined ? 404 : 200, ok: answer !== undefined, text, headers: {} } } as never
  })
  on('prompt.fill', ($, e) => {
    filled.push(e.text)

    return { isFilled: true }
  })
  on('ui.copy', ($, e) => {
    copied.push((e as { text: string }).text)

    return { value: undefined } as never
  })
  on('ui.open', async ($, e) => ({ value: { id: (e as { id: string }).id } }) as never)

  return { sent, filled, copied, ran, clock }
}

type RunInput = Parameters<Kit['command']['run']>[0]

async function openPane($: Kit, clock: ReturnType<typeof mock.clock>) {
  await $.command.run({ command: 'pull-requests', args: 'refresh' } as RunInput)
  await $.command.run({ command: 'prs', args: '' } as RunInput)
  await clock.settle()
  const drawn = await $.ui.mount({
    plugin: 'pull-requests',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'prs',
    props: { title: 'Pull requests', isFocused: true, bodyColumns: 90, placement: 'dock', scroll: { offset: 0, bodyRows: 60 } } as never,
    viewport: { columns: 90, rows: 60 },
  })

  return drawn
}

const textOf = async (drawn: Awaited<ReturnType<typeof openPane>>) => (await drawn.find({ key: 'prs' }))?.text ?? ''
const writes = (sent: Sent[]) => sent.filter(one => one.method !== 'GET')

test('the list filters by search, reads Abandoned, and shows CI, work items and threads from the enrichment', async ($, on) => {
  const { clock } = arrange(on)
  const drawn = await openPane($, clock)
  let text = await textOf(drawn)
  expect(text).toContain('● This branch: !501')
  expect(text).toContain('CI ✗ #40001 ◌2 1 open')
  expect(text).toContain('→ release/2.11')

  await drawn.input({ plugin: 'pull-requests', key: 'prs:search', text: 'area', kind: 'change' })
  text = await textOf(drawn)
  expect(text).toContain('!502')
  expect(text).not.toContain('Add a settings page')

  await drawn.input({ plugin: 'pull-requests', key: 'prs:search', text: '', kind: 'change' })
  await drawn.press({ key: 'prs:tab:abandoned' })
  await clock.settle()
  expect(await textOf(drawn)).toContain('!400')
})

test('a vote waits for Confirm, then PUTs the vote as the signed-in user', async ($, on) => {
  const { sent, clock } = arrange(on)
  const drawn = await openPane($, clock)
  await drawn.press({ key: 'prs:open:501' })
  await clock.settle()

  await drawn.select({ plugin: 'pull-requests', key: 'prs:vote', value: '10' })
  expect(await textOf(drawn)).toContain('Vote "Approve" on !501')
  expect(writes(sent)).toEqual([])

  await drawn.press({ key: 'prs:cancel' })
  expect(await textOf(drawn)).not.toContain('Vote "Approve"')

  await drawn.select({ plugin: 'pull-requests', key: 'prs:vote', value: '-5' })
  await drawn.press({ key: 'prs:confirm' })
  await clock.settle()
  expect(writes(sent)).toEqual([{ method: 'PUT', url: urls.reviewer(REPO, 501, ME), body: { id: ME, vote: -5 } }])
  expect(await textOf(drawn)).toContain('✓ Voted "Wait for author" on !501')
})

test('Complete reads the source commit and sends the chosen merge options', async ($, on) => {
  const { sent, clock } = arrange(on, { [`GET ${urls.pr(REPO, 501)}`]: { lastMergeSourceCommit: { commitId: 'abc' }, description: '' } })
  const drawn = await openPane($, clock)
  await drawn.press({ key: 'prs:open:501' })
  await clock.settle()
  await drawn.press({ key: 'prs:complete' })
  expect(await textOf(drawn)).toContain('Complete !501: Squash commit (PRIIS default), delete the source branch, complete its work items')

  await drawn.select({ plugin: 'pull-requests', key: 'prs:merge-strategy', value: 'rebaseMerge' })
  await drawn.press({ key: 'prs:completion:delete' })
  await drawn.press({ key: 'prs:confirm' })
  await clock.settle()
  expect(writes(sent)).toEqual([
    {
      method: 'PATCH',
      url: urls.pr(REPO, 501),
      body: {
        status: 'completed',
        lastMergeSourceCommit: { commitId: 'abc' },
        completionOptions: { mergeStrategy: 'rebaseMerge', deleteSourceBranch: false, transitionWorkItems: true, mergeCommitMessage: 'Merged PR 501: #501: Add a settings page' },
      },
    },
  ])
})

test('publishing a PR without a work item opens the work-item form first; a second Publish goes ahead', async ($, on) => {
  const { sent, clock } = arrange(on, {}, { detail: { isDraft: true } })
  const drawn = await openPane($, clock)
  await drawn.press({ key: 'prs:open:501' })
  await clock.settle()
  await drawn.press({ key: 'prs:draft' })
  let text = await textOf(drawn)
  expect(text).toContain('Every PR has a work item')
  expect(text).toContain('Create & link Task')

  await drawn.press({ key: 'prs:draft' })
  expect(await textOf(drawn)).toContain('Publish !501')
  await drawn.press({ key: 'prs:confirm' })
  await clock.settle()
  expect(writes(sent)).toEqual([{ method: 'PATCH', url: urls.pr(REPO, 501), body: { isDraft: false } }])
  text = await textOf(drawn)
  expect(text).toContain('✓ Published !501')
})

test('Threads lists human threads, hides AI on request, and a reply is posted after Confirm', async ($, on) => {
  const { sent, clock } = arrange(on)
  const drawn = await openPane($, clock)
  await drawn.press({ key: 'prs:open:501' })
  await clock.settle()
  await drawn.press({ key: 'prs:detail-tab:threads' })
  await clock.settle()
  let text = await textOf(drawn)
  expect(text).toContain('Threads (1 open)')
  expect(text).toContain('#7 · /frontend/src/a.ts:2')
  expect(text).toContain('Why 3?')
  expect(text).not.toContain('The spec says so.')
  expect(text).toContain('#8 AI review')
  expect(text).not.toContain('voted')

  await drawn.press({ key: 'prs:expand:7' })
  expect(await textOf(drawn)).toContain('The spec says so.')
  await drawn.press({ key: 'prs:pref:hideAiThreads' })
  expect(await textOf(drawn)).not.toContain('#8 AI review')

  await drawn.press({ key: 'prs:reply:7' })
  await drawn.input({ plugin: 'pull-requests', key: 'prs:form:value', text: 'Fixed in the next push.', kind: 'submit' })
  text = await textOf(drawn)
  expect(text).toContain('Reply on thread #7 of !501')
  await drawn.press({ key: 'prs:confirm' })
  await clock.settle()
  expect(writes(sent)).toContainEqual({
    method: 'POST',
    url: urls.comments(REPO, 501, 7),
    body: { content: 'Fixed in the next push.', parentCommentId: 1, commentType: 1 },
  })

  await drawn.select({ plugin: 'pull-requests', key: 'prs:thread-set:7', value: 'fixed' })
  await drawn.press({ key: 'prs:confirm' })
  await clock.settle()
  expect(writes(sent)).toContainEqual({ method: 'PATCH', url: urls.thread(REPO, 501, 7), body: { status: 'fixed' } })
})

test('Files lists the merge ref’s changes, shows a diff with its threads, and comments on a line', async ($, on) => {
  const { sent, clock, ran } = arrange(on)
  const drawn = await openPane($, clock)
  await drawn.press({ key: 'prs:open:501' })
  await clock.settle()
  expect(ran).toContain(gitPr.fetch(501).join(' '))
  await drawn.press({ key: 'prs:detail-tab:files' })
  let text = await textOf(drawn)
  expect(text).toContain('Changed files (2)')
  expect(text).toContain('M frontend/src/a.ts')
  expect(text).toContain('A backend/B.cs')

  await drawn.press({ key: 'prs:file:0' })
  await clock.settle()
  text = await textOf(drawn)
  expect(text).toContain('2 -const b = 2')
  expect(text).toContain('2 +const b = 3')
  expect(text).toContain('💬 #7 active · Kim Lind: Why 3?')

  await drawn.press({ key: 'prs:comment-file' })
  await drawn.input({ plugin: 'pull-requests', key: 'prs:form:line', text: '3', kind: 'change' })
  await drawn.input({ plugin: 'pull-requests', key: 'prs:form:value', text: 'Name this.', kind: 'submit' })
  await drawn.press({ key: 'prs:confirm' })
  await clock.settle()
  expect(writes(sent)).toContainEqual({
    method: 'POST',
    url: urls.threads(REPO, 501),
    body: {
      comments: [{ parentCommentId: 0, content: 'Name this.', commentType: 1 }],
      status: 'active',
      threadContext: { filePath: '/frontend/src/a.ts', rightFileStart: { line: 3, offset: 1 }, rightFileEnd: { line: 3, offset: 1 } },
    },
  })

  await drawn.press({ key: 'prs:detail-tab:commits' })
  expect(await textOf(drawn)).toContain('ccccccc')
})

test('PRIIS checks offer fixes: missing area labels and the Resolved line', async ($, on) => {
  const { sent, clock } = arrange(on, { [`GET ${urls.pr(REPO, 501)}`]: { description: 'Adds a settings page.' } })
  const drawn = await openPane($, clock)
  await drawn.press({ key: 'prs:open:501' })
  await clock.settle()
  const text = await textOf(drawn)
  expect(text).toContain('Missing label: Backend')
  expect(text).toContain('No "Resolved: #501" line')
  expect(text).toContain('Bare "PO" in the description')

  await drawn.press({ key: 'prs:fix:1' })
  expect(await textOf(drawn)).toContain('Add the labels "Backend" to !501')
  await drawn.press({ key: 'prs:confirm' })
  await clock.settle()
  expect(writes(sent)).toContainEqual({ method: 'POST', url: urls.labels(REPO, 501), body: { name: 'Backend' } })
})

test('a failed build shows its log tail, and Re-queue patches the policy evaluation', async ($, on) => {
  const { sent, clock } = arrange(on, {
    [`GET ${urls.timeline(REPO, 77)}`]: {
      records: [{ type: 'Task', name: 'npm run build', result: 'failed', log: { id: 5 }, issues: [{ message: 'TS2322 in a.ts' }] }],
    },
    [`GET ${urls.log(REPO, 77, 5)}`]: '2026-11-28T10:00:00.0000000Z line one\n2026-11-28T10:00:01.0000000Z error TS2322',
  })
  const drawn = await openPane($, clock)
  await drawn.press({ key: 'prs:open:501' })
  await clock.settle()
  await drawn.press({ key: 'prs:logs:0' })
  await clock.settle()
  const text = await textOf(drawn)
  expect(text).toContain('npm run build (failed)')
  expect(text).toContain('TS2322 in a.ts')
  expect(text).toContain('error TS2322')

  await drawn.press({ key: 'prs:requeue:0' })
  await drawn.press({ key: 'prs:confirm' })
  await clock.settle()
  expect(writes(sent)).toEqual([{ method: 'PATCH', url: urls.evaluation(REPO, 'eval-1'), body: undefined }])
})

test('a work item is found by id and linked: relation, state and the Resolved line', async ($, on) => {
  const { sent, clock } = arrange(on, {
    [`GET ${urls.workItems(REPO, [40002])}`]: { value: [{ id: 40002, fields: { 'System.WorkItemType': 'Task', 'System.State': 'New', 'System.Title': 'Page' } }] },
    [`GET ${urls.pr(REPO, 501)}`]: { description: 'Adds a page.' },
  })
  const drawn = await openPane($, clock)
  await drawn.press({ key: 'prs:open:501' })
  await clock.settle()
  await drawn.press({ key: 'prs:work-items' })
  await drawn.press({ key: 'prs:wi-mode:link' })
  await drawn.input({ plugin: 'pull-requests', key: 'prs:form:query', text: '#40002', kind: 'submit' })
  await clock.settle()
  expect(await textOf(drawn)).toContain('#40002 Task · New Page')

  await drawn.press({ key: 'prs:wi-link:40002' })
  await drawn.press({ key: 'prs:confirm' })
  await clock.settle()
  expect(writes(sent)).toEqual([
    {
      method: 'PATCH',
      url: urls.workItem(REPO, 40002),
      body: [
        {
          op: 'add',
          path: '/relations/-',
          value: { rel: 'ArtifactLink', url: 'vstfs:///Git/PullRequestId/project-guid%2Frepo-guid%2F501', attributes: { name: 'Pull Request' } },
        },
      ],
    },
    { method: 'PATCH', url: urls.workItem(REPO, 40002), body: [{ op: 'replace', path: '/fields/System.State', value: 'Pull Request' }] },
    { method: 'PATCH', url: urls.pr(REPO, 501), body: { description: 'Adds a page.\n\nResolved: #40002\n' } },
  ])
})

test('New PR is filled in from the branch, and created after Confirm', async ($, on) => {
  const { sent, clock } = arrange(on, { [`POST ${urls.createPr(REPO)}`]: { pullRequestId: 503 } })
  const drawn = await openPane($, clock)
  await drawn.press({ key: 'prs:new-pr' })
  await clock.settle()
  await drawn.press({ key: 'prs:new-pr-create' })
  expect(await textOf(drawn)).toContain('Create a draft PR feature/501_settings-page → main: "#501: Settings page", linked to #501')
  await drawn.press({ key: 'prs:confirm' })
  await clock.settle()
  const created = writes(sent).find(one => one.url === urls.createPr(REPO))
  expect(created?.body).toEqual({
    sourceRefName: 'refs/heads/feature/501_settings-page',
    targetRefName: 'refs/heads/main',
    title: '#501: Settings page',
    description: '#### PR Classification\n\nNew feature, frontend.\n\n#### PR Summary\n\nResolved: #501\n',
    isDraft: true,
    workItemRefs: [{ id: '501' }],
  })
  expect(writes(sent)).toContainEqual({ method: 'POST', url: urls.labels(REPO, 503), body: { name: 'Frontend' } })
})

test('Switch cmd and the prompt buttons fill or copy, and change nothing', async ($, on) => {
  const { sent, filled, copied, clock } = arrange(on)
  const drawn = await openPane($, clock)
  await drawn.press({ key: 'prs:open:502' })
  await clock.settle()
  await drawn.press({ key: 'prs:switch' })
  expect(copied).toEqual(['git fetch origin && git switch feature/502_settings-page'])
  await drawn.press({ key: 'prs:act:triage' })
  expect(filled.at(-1)).toBe('/pr-feedback-review !502')
  await drawn.press({ key: 'prs:act:polish' })
  expect(filled.at(-1)).toBe('/pr-polish 502')
  expect(writes(sent)).toEqual([])
})

