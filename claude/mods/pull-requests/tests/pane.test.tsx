import { expect, mock, test } from 'claude-code/testing'

import { az } from '../hooks/commands'
import { BRANCH, build, REPO, ROOT, runsFor, type Scenario } from './fixture'

type Body = Extract<Parameters<typeof test>[1], (...args: any[]) => unknown>
type Kit = Parameters<Body>[0]
type On = Parameters<Body>[1]
type Run = { exitCode: number; stdout: string; stderr: string; isStdoutTruncated: boolean; isStderrTruncated: boolean }

const ME = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'
const URL_501 = 'https://dev.azure.com/contoso/Shop/_git/GR.PRIIS/pullrequest/501'

const ok = (stdout: string): Run => ({ exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })
const fail = (stderr: string): Run => ({ exitCode: 1, stdout: '', stderr, isStdoutTruncated: false, isStderrTruncated: false })

const person = (id: string, name: string, vote = 0) => ({ id, name, vote, isRequired: null })

const row = (id: number, title: string, author: [string, string], extra: Record<string, unknown> = {}) => ({
  id,
  title,
  status: 'active',
  isDraft: false,
  author: author[1],
  authorId: author[0],
  created: '2026-11-28T22:14:56.722230+00:00',
  source: `refs/heads/feature/${id}`,
  target: 'refs/heads/main',
  labels: ['Frontend'],
  reviewers: [person(ME, 'Kim Lind'), person(OTHER, 'Sam Berg')],
  ...extra,
})

/** Two PRs by Daniel (one I voted on), one draft of mine on this checkout's branch. */
const ACTIVE = [
  row(501, 'Add a settings page for notifications', [OTHER, 'Sam Berg']),
  row(502, '#40002: Show the area in the card', [OTHER, 'Sam Berg'], {
    reviewers: [person(ME, 'Kim Lind', 10)],
    labels: null,
  }),
  row(19300, '#40001: Add the review page', [ME, 'Kim Lind'], { isDraft: true, source: `refs/heads/${BRANCH}` }),
]

type Browse = { list?: unknown[] | string; completed?: unknown[]; me?: string | null }

/** The band's scenario plus the pane's reads: the lists, the user id and 501's detail. */
function arrange(on: On, browse: Browse = {}, scenario: Scenario = {}) {
  const runs: Record<string, Run> = {
    ...runsFor(scenario),
    [az.list(REPO, 'active').join(' ')]: typeof browse.list === 'string' ? fail(browse.list) : ok(JSON.stringify(browse.list ?? ACTIVE)),
    [az.list(REPO, 'completed').join(' ')]: ok(
      JSON.stringify(browse.completed ?? [row(19200, 'An older one', [ME, 'Kim Lind'], { status: 'completed' })]),
    ),
    [az.me(REPO).join(' ')]: browse.me === null ? fail('ERROR: no') : ok(`${browse.me ?? ME}\n`),
    [az.show(REPO, 501).join(' ')]: ok(
      JSON.stringify({ ...ACTIVE[0], labels: null, mergeStatus: 'succeeded', description: 'Adds a settings page.\n\nEmail stays the default.' }),
    ),
    [az.policies(REPO, 501).join(' ')]: ok(
      JSON.stringify([
        { ...build('GR.PRIIS - CI Frontend', 'rejected'), isBlocking: true },
        { name: 'Comment requirements', display: null, status: 'approved', buildId: null, isExpired: null, isBlocking: true },
        { name: 'Work item linking', display: null, status: 'rejected', buildId: null, isExpired: null, isBlocking: false },
      ]),
    ),
    [az.workItems(REPO, 501).join(' ')]: ok('[]'),
    [az.threads(REPO, 501).join(' ')]: ok(JSON.stringify([{ status: 'active', type: 'text' }, { status: 'fixed', type: 'text' }])),
    [az.show(REPO, 19300).join(' ')]: ok(
      JSON.stringify({ ...ACTIVE[2], mergeStatus: 'succeeded', description: 'Summary\n\nResolved: #40500' }),
    ),
  }
  const filled: string[] = []
  const opened: string[] = []
  const ran: string[] = []
  const clock = mock.clock(on)
  on('session.cwd', () => ({ value: ROOT }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('process.run', ($, e) => {
    ran.push(e.argv.join(' '))

    return { value: runs[e.argv.join(' ')] ?? fail(`no fixture: ${e.argv.join(' ')}`) }
  })
  on('prompt.fill', ($, e) => {
    filled.push(e.text)

    return { isFilled: true }
  })
  on('ui.open', async ($, e) => {
    opened.push((e as { id: string }).id)

    return { value: { id: (e as { id: string }).id } } as never
  })

  return { filled, opened, clock, ran }
}

type RunInput = Parameters<Kit['command']['run']>[0]

/** `/prs`, then waits for the reads it starts in the background. */
async function openPane($: Kit, clock: ReturnType<typeof mock.clock>) {
  const result = await $.command.run({ command: 'prs', args: '' } as RunInput)
  await clock.settle()

  return result
}

const pane = ($: Kit, surface: 'terminal' | 'desktop' = 'desktop', bodyRows = 40) =>
  $.ui.mount({
    plugin: 'pull-requests',
    surface,
    component: 'Pane',
    requestId: 'prs',
    props: { title: 'Pull requests', isFocused: true, bodyColumns: 70, placement: 'dock', scroll: { offset: 0, bodyRows } } as never,
    viewport: { columns: 70, rows: bodyRows },
  })

const textOf = async (drawn: Awaited<ReturnType<typeof pane>>) => (await drawn.find({ key: 'prs' }))?.text ?? ''

for (const surface of ['terminal', 'desktop'] as const) {
  test(`the list shows the active PRs, and Mine, Review and Completed filter them (${surface})`, async ($, on) => {
    const { opened, clock } = arrange(on)
    expect((await openPane($, clock)).text).toBeUndefined()
    expect(opened).toEqual(['prs'])

    const drawn = await pane($, surface)
    let text = await textOf(drawn)
    expect(text).toContain('Active 3')
    expect(text).toContain('Mine 1')
    expect(text).toContain('Review 1')
    expect(text).toContain('!501')
    expect(text).toContain('Add a settings page')
    expect(text).toMatch(/Sam Berg · \d+[mhd] · Frontend/)
    expect(text).toContain('Hide drafts (1)')

    await drawn.press({ key: 'prs:tab:mine' })
    text = await textOf(drawn)
    expect(text).toContain('!19300')
    expect(text).not.toContain('!501')

    // Review: someone else's PR I have not voted on; 502 has my approval.
    await drawn.press({ key: 'prs:tab:review' })
    await clock.settle()
    text = await textOf(drawn)
    expect(text).toContain('!501')
    expect(text).not.toContain('!502')
    expect(text).not.toContain('!19300')

    await drawn.press({ key: 'prs:tab:completed' })
    await clock.settle()
    expect(await textOf(drawn)).toContain('!19200')

    await drawn.press({ key: 'prs:tab:active' })
    await drawn.press({ key: 'prs:drafts' })
    text = await textOf(drawn)
    expect(text).not.toContain('!19300')
    expect(text).toContain('Show drafts (1)')
  })
}

test('a PR opens on its Overview: checks, policies, reviewers, threads and description', async ($, on) => {
  const { filled, clock } = arrange(on)
  await openPane($, clock)
  const drawn = await pane($)
  await drawn.press({ key: 'prs:open:501' })
  await clock.settle()
  const text = await textOf(drawn)

  expect(text).toContain('feature/501 → main')
  expect(text).toContain(' ACTIVE ')
  expect(text).toContain(' CI ✗ ')
  expect(text).toMatch(/Sam Berg · \d+[mhd] · Frontend/)
  expect(text).toContain('2 to fix')
  expect(text).toContain('▰▰▰ 1/3')
  expect(text).toContain('◌ KL')
  expect(text).toContain('Threads 1')
  expect(text).toContain('Frontend')
  expect(text).toContain('✗ Failed build: CI Frontend')
  expect(text).toContain('No linked work item')
  expect(text).toContain('Policies & CI (3)')
  expect(text).toContain('✗ CI Frontend · required')
  expect(text).toContain('✓ Comment requirements · required')
  expect(text).toContain('Kim Lind: no vote')
  expect(text).toContain('Work items (0)')
  expect(text).toContain('1 open · 1 resolved')
  expect(text).toContain('Description▰▱▱▱▱▱▱▱▱▱ 47/4000')
  expect(text).toContain('Email stays the default.')
  expect(text).not.toContain('Describe')

  await drawn.press({ key: 'prs:act:review' })
  expect(filled.at(-1)).toBe('/priis-review !501')
  await drawn.press({ key: 'prs:act:threads' })
  expect(filled.at(-1)).toBe('/pr-feedback-review !501')
  await drawn.press({ key: 'prs:act:fix-ci' })
  expect(filled.at(-1)).toBe(`/pr-fix-pipeline ${URL_501}`)
  await drawn.press({ key: 'prs:act:polish' })
  expect(filled.at(-1)).toBe('/pr-polish 501')

  await drawn.press({ key: 'prs:back' })
  expect(await textOf(drawn)).toContain('Active 3')
})

test("this checkout's own PR gets a ● in the list and a Describe button; a draft without builds is flagged", async ($, on) => {
  const { filled, clock } = arrange(on)
  // The band's read fills in this checkout's branch.
  await $.command.run({ command: 'pull-requests', args: 'refresh' } as RunInput)
  await openPane($, clock)
  const drawn = await pane($)
  expect(await textOf(drawn)).toContain('!19300  #40001: Add the review page ● THIS BRANCH ')

  await drawn.press({ key: 'prs:open:19300' })
  await clock.settle()
  const text = await textOf(drawn)
  expect(text).toContain('⚠ Draft without CI')
  expect(text).not.toContain('No linked work item')
  expect(text).not.toContain('Fix CI')
  await drawn.press({ key: 'prs:act:describe' })
  expect(filled.at(-1)).toBe('/pr-desc')
})

test('a long list pages with Up and Down', async ($, on) => {
  const many = Array.from({ length: 12 }, (_, at) => row(19000 + at, `PR number ${at}`, [OTHER, 'Sam Berg']))
  const { clock } = arrange(on, { list: many })
  await openPane($, clock)
  // 32 rows: 8 for the header, tabs, chips, strip and nav, so 6 cards of four lines each.
  const drawn = await pane($, 'terminal', 32)
  let text = await textOf(drawn)
  expect(text).toContain('1–6 of 12')
  expect(text).toContain('!19011')
  expect(text).not.toContain('!19005')

  await drawn.press({ key: 'prs:down' })
  text = await textOf(drawn)
  expect(text).toContain('7–12 of 12')
  expect(text).toContain('!19005')
  expect(text).not.toContain('!19011')

  await drawn.press({ key: 'prs:up' })
  expect(await textOf(drawn)).toContain('1–6 of 12')
})

test('an az failure shows in the pane, and an unknown user leaves Mine empty with a reason', async ($, on) => {
  const { clock } = arrange(on, { list: "ERROR: Please run 'az login' to setup account.", me: null })
  await openPane($, clock)
  const drawn = await pane($)
  expect(await textOf(drawn)).toContain('az: not signed in (az login)')
})

test('Mine says why it is empty when the user id cannot be read', async ($, on) => {
  const { clock } = arrange(on, { me: null })
  await openPane($, clock)
  const drawn = await pane($)
  await drawn.press({ key: 'prs:tab:mine' })
  await clock.settle()
  expect(await textOf(drawn)).toContain('Your Azure DevOps user could not be read')
})

test('outside GR.PRIIS the pane does not open', async ($, on) => {
  const { opened, clock } = arrange(on, {}, { origin: 'git@github.com:someone/else.git' })
  expect((await openPane($, clock)).text).toBe('prs: not in a GR.PRIIS checkout.')
  expect(opened).toEqual([])
})

test('the attention strip counts what waits on you and opens Review; a label chip filters the list', async ($, on) => {
  const list = [
    ...ACTIVE,
    row(503, '#40003: Move the export job', [OTHER, 'Sam Berg'], {
      labels: ['Backend'],
      mergeStatus: 'conflicts',
      reviewers: [person(ME, 'Kim Lind', 10)],
    }),
  ]
  const { clock } = arrange(on, { list })
  await openPane($, clock)
  const drawn = await pane($)
  let text = await textOf(drawn)
  expect(text).toContain('◆ 1 to review')
  expect(text).toContain('✗ 1 conflict')
  expect(text).toContain('◌ 1 draft')
  expect(text).toContain('!503  #40003: Move the export job CONFLICT ')
  expect(text).toContain(' APPROVED ')

  await drawn.press({ key: 'prs:go-review' })
  await clock.settle()
  text = await textOf(drawn)
  expect(text).toContain(' Review 1 ')
  expect(text).toContain('!501')
  expect(text).not.toContain('!503')

  await drawn.press({ key: 'prs:tab:active' })
  await drawn.press({ key: 'prs:label:Backend' })
  text = await textOf(drawn)
  expect(text).toContain(' Backend ✕ ')
  expect(text).toContain('!503')
  expect(text).not.toContain('!501')
  expect(text).toContain(' Active 1 ')

  await drawn.press({ key: 'prs:label:Backend' })
  text = await textOf(drawn)
  expect(text).toContain('!501')
  expect(text).toContain(' Active 4 ')
})

test("‹ › step through the tab's PRs, and a read PR's open threads show on its card", async ($, on) => {
  const { clock } = arrange(on)
  await openPane($, clock)
  const drawn = await pane($)
  await drawn.press({ key: 'prs:open:501' })
  await clock.settle()
  expect(await textOf(drawn)).toContain('3 of 3')

  await drawn.press({ key: 'prs:prev' })
  await clock.settle()
  const text = await textOf(drawn)
  expect(text).toContain('!502')
  expect(text).toContain('2 of 3')

  await drawn.press({ key: 'prs:back' })
  // 501's detail counted one open thread; the list read has none.
  expect(await textOf(drawn)).toContain('◌2 1 open')
})

test('while the pane is shown it re-reads the list once it is two minutes old, and stops once the pane is gone', async ($, on) => {
  const { clock, ran } = arrange(on)
  let panes = [{ id: 'prs', title: 'Pull requests', isFocused: true, isShown: true, isPlaced: true }]
  on('ui.panes', () => ({ value: panes }) as never)
  const listReads = () => ran.filter(one => one === az.list(REPO, 'active').join(' ')).length
  await openPane($, clock)
  const drawn = await pane($)
  expect(await textOf(drawn)).toContain('read just now')
  expect(listReads()).toBe(1)

  await clock.advance(60_000)
  await clock.settle()
  expect(listReads()).toBe(1)
  expect(await textOf(drawn)).toContain('read 1m ago')

  await clock.advance(60_000)
  await clock.settle()
  expect(listReads()).toBe(2)

  panes = []
  await clock.advance(5 * 60_000)
  await clock.settle()
  expect(listReads()).toBe(2)
})
