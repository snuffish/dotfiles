import { expect, mock, test } from 'claude-code/testing'

import { build, draftPr, PR_URL, ROOT, runsFor, type Scenario } from './fixture'

type Body = Extract<Parameters<typeof test>[1], (...args: any[]) => unknown>

/** Wires the engine's reads to a scenario and returns what the Next button filled into the prompt. */
function arrange(on: Parameters<Body>[1], scenario: Scenario) {
  const runs = runsFor(scenario)
  const filled: string[] = []
  mock.clock(on)
  on('session.cwd', () => ({ value: ROOT }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('process.run', ($, e) => ({
    value: runs[e.argv.join(' ')] ?? {
      exitCode: 1,
      stdout: '',
      stderr: `no fixture: ${e.argv.join(' ')}`,
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }))
  on('prompt.fill', ($, e) => {
    filled.push(e.text)

    return { isFilled: true }
  })

  return filled
}

type Kit = Parameters<Body>[0]

const band = ($: Kit, surface: 'terminal' | 'desktop' = 'desktop', bodyColumns = 160) =>
  $.ui.mount({
    plugin: 'pull-requests',
    surface,
    component: 'AbovePrompt',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 30, bodyColumns, scroll: { offset: 0, bodyRows: 30 }, view: {} },
    viewport: { columns: bodyColumns, rows: 40 },
  })

const textOf = async (drawn: Awaited<ReturnType<typeof band>>) => (await drawn.find({ key: 'pull-requests' }))?.text ?? ''

type RunInput = Parameters<Kit['command']['run']>[0]

/** `/pull-requests [args]`, typed in the prompt. */
const run = ($: Kit, args = 'refresh') => $.command.run({ command: 'pull-requests', args } as RunInput)

test('a draft PR without CI offers to queue it, and the details open above the row', async ($, on) => {
  const filled = arrange(on, { policies: [build('GR.PRIIS - CI Backend', 'queued', null)] })
  expect((await run($)).text).toBeUndefined()

  for (const surface of ['terminal', 'desktop'] as const) {
    const drawn = await band($, surface)
    const row = await textOf(drawn)
    expect(row).toContain('!19300')
    expect(row).toContain('draft')
    expect(row).toContain('no CI')
    expect(row).toContain('#40500')
    expect(row).toContain('a draft PR gets no CI by itself')
    expect(row).toContain('Next: queue CI')
    expect(row).not.toContain('state')

    await drawn.press({ key: 'next' })
    expect(filled.at(-1)).toBe('Queue the CI builds for draft !19300 on its current head')

    await drawn.press({ key: 'toggle' })
    const open = await textOf(drawn)
    expect(open).toContain('#40001: Add the review page → main')
    expect(open).toContain('description 25/4000')
    expect(open).toContain('CI Backend …')
    expect(open).toContain('Ada* (no vote)')
    expect(open).toContain('#40500 Task Active')
    expect(open).toContain('feature/40001_review · 3 commits · 0 uncommitted · 0 unpushed · 0 behind main')
    await drawn.press({ key: 'toggle' })
    await drawn.unmount()
  }
})

test('uncommitted and unpushed work comes first: Next is /commit', async ($, on) => {
  const filled = arrange(on, { dirty: ' M a.cs\n?? b.cs\n', ahead: 1, behind: 4 })
  await run($)
  const drawn = await band($)
  const row = await textOf(drawn)
  expect(row).toContain('✎2')
  expect(row).toContain('↑1')
  expect(row).toContain('↓4 main')
  expect(row).toContain('2 uncommitted files')
  await drawn.press({ key: 'next' })
  expect(filled.at(-1)).toBe('/commit')
})

test('a failed build points at /pr-fix-pipeline with the PR url', async ($, on) => {
  const filled = arrange(on, {
    prs: [{ ...draftPr, isDraft: false }],
    policies: [build('GR.PRIIS - CI Backend', 'approved'), build('GR.PRIIS - CI Frontend', 'rejected')],
  })
  await run($)
  const drawn = await band($)
  const row = await textOf(drawn)
  expect(row).toContain('CI ✗')
  expect(row).not.toContain('draft')
  await drawn.press({ key: 'next' })
  expect(filled.at(-1)).toBe(`/pr-fix-pipeline ${PR_URL}`)
})

test('open threads go to /pr-feedback-review', async ($, on) => {
  const filled = arrange(on, {
    policies: [build('GR.PRIIS - CI Backend', 'approved')],
    threads: [
      { status: 'active', type: 'text' },
      { status: 'fixed', type: 'text' },
      { status: null, type: 'system' },
    ],
  })
  await run($)
  const drawn = await band($)
  expect(await textOf(drawn)).toContain('1 open')
  await drawn.press({ key: 'next' })
  expect(filled.at(-1)).toBe('/pr-feedback-review !19300')
})

test('a merged PR warns against pushing and offers no command', async ($, on) => {
  arrange(on, { prs: [{ ...draftPr, status: 'completed', isDraft: false }] })
  await run($)
  const drawn = await band($)
  const row = await textOf(drawn)
  expect(row).toContain('!19300 merged')
  expect(row).toContain('do not push here')
  expect(row).not.toContain('Next:')
})

test('no PR yet: Next creates a draft PR', async ($, on) => {
  const filled = arrange(on, { prs: [] })
  await run($)
  const drawn = await band($)
  expect(await textOf(drawn)).toContain('no PR')
  await drawn.press({ key: 'next' })
  expect(filled.at(-1)).toBe('Create a draft PR for this branch, then /pr-desc')
})

test('an az sign-in failure is shown, not hidden', async ($, on) => {
  arrange(on, { prs: "ERROR: Please run 'az login' to setup account." })
  await run($)
  expect(await textOf(await band($))).toContain('az: not signed in (az login)')
})

test('another repository and the main branch get no band', async ($, on) => {
  arrange(on, { origin: 'git@github.com:someone/else.git' })
  expect((await run($, '')).text).toBe('pull-requests: not in a GR.PRIIS checkout.')
  expect(await textOf(await band($))).toBe('')
})

test('main gets no band', async ($, on) => {
  arrange(on, { branch: 'main' })
  await run($)
  expect(await textOf(await band($))).toBe('')
})
