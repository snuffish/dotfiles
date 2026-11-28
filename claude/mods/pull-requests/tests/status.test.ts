import { expect, test } from 'claude-code/testing'

import type { PrReport } from '../types'
import { adoRepoOf } from '../hooks/commands'
import { azErrorOf, buildsOf, ciOf, nextStep, pickPr, threadsOf, withDescription } from '../hooks/status'
import { build, draftPr, REPO } from './fixture'

test('origin URLs of every Azure DevOps shape resolve; others do not', () => {
  const priis = { org: 'grutbildning', project: 'PRIIS', repository: 'GR.PRIIS' }
  expect(adoRepoOf('grutbildning@vs-ssh.visualstudio.com:v3/grutbildning/PRIIS/GR.PRIIS\n')).toEqual(priis)
  expect(adoRepoOf('git@ssh.dev.azure.com:v3/grutbildning/PRIIS/GR.PRIIS')).toEqual(priis)
  expect(adoRepoOf('https://grutbildning@dev.azure.com/grutbildning/PRIIS/_git/GR.PRIIS')).toEqual(priis)
  expect(adoRepoOf('https://grutbildning.visualstudio.com/PRIIS/_git/GR.PRIIS')).toEqual(priis)
  expect(adoRepoOf('https://grutbildning.visualstudio.com/DefaultCollection/PRIIS/_git/GR.PRIIS')).toEqual(priis)
  expect(adoRepoOf('https://dev.azure.com/org/My%20Project/_git/repo')).toEqual({ org: 'org', project: 'My Project', repository: 'repo' })
  expect(adoRepoOf('git@github.com:someone/else.git')).toBe(null)
})

test('the active PR wins over older completed ones; else the newest', () => {
  const rows = [
    { ...draftPr, id: 18000, status: 'completed' },
    { ...draftPr, id: 19300, status: 'active' },
    { ...draftPr, id: 19400, status: 'abandoned' },
  ]
  expect(pickPr(JSON.stringify(rows), REPO)?.id).toBe(19300)
  expect(pickPr(JSON.stringify([rows[0], rows[2]]), REPO)?.id).toBe(19400)
  expect(pickPr('[]', REPO)).toBe(null)
  expect(pickPr('not json', REPO)).toBe(null)
})

test('the description facts come from pr show, whose text is not cut', () => {
  const pr = pickPr(JSON.stringify([draftPr]), REPO)!
  const long = `${'x'.repeat(3500)}\n\nResolved: #31500`
  expect(withDescription(pr, JSON.stringify({ description: long }))).toMatchObject({ descriptionLength: 3518, hasResolvedLine: true })
  expect(withDescription(pr, JSON.stringify({ description: null }))).toMatchObject({ descriptionLength: 0, hasResolvedLine: false })
  expect(withDescription(pr, 'not json').hasResolvedLine).toBe(false)
})

test('CI is one word for all build policies', () => {
  const of = (...rows: ReturnType<typeof build>[]) => ciOf(buildsOf(JSON.stringify(rows)))
  expect(of()).toBe('none')
  expect(of(build('CI Backend', 'queued', null))).toBe('none')
  expect(of(build('CI Backend', 'approved'), build('CI Frontend', 'running'))).toBe('running')
  expect(of(build('CI Backend', 'approved'), build('CI Frontend', 'queued', 4))).toBe('running')
  expect(of(build('CI Backend', 'rejected'), build('CI Frontend', 'running'))).toBe('failed')
  expect(of({ ...build('CI Backend', 'rejected'), isExpired: true })).toBe('stale')
  expect(of(build('CI Backend', 'approved'), build('CI Skills', 'notApplicable'))).toBe('passed')
  expect(buildsOf(JSON.stringify([build('GR.PRIIS - CI Backend', 'approved'), { name: 'Status', status: 'queued' }]))).toEqual([
    { name: 'CI Backend', status: 'approved', buildId: 99_000, isExpired: false },
  ])
})

test('threads count only reviewer text threads', () => {
  const rows = [
    { status: 'active', type: 'text' },
    { status: 'pending', type: 'text' },
    { status: 'closed', type: 'text' },
    { status: 'fixed', type: 'text' },
    { status: null, type: 'system' },
    { status: 'active', type: 'system' },
  ]
  expect(threadsOf(JSON.stringify(rows))).toEqual({ open: 2, resolved: 2 })
})

test('az failures read as one short line', () => {
  expect(azErrorOf("WARNING: x\nERROR: Please run 'az login' to setup account.")).toBe('az: not signed in (az login)')
  expect(azErrorOf('ERROR: TF401019: The Git repository does not exist.')).toBe('az: TF401019: The Git repository does not exist.')
  expect(azErrorOf('')).toBe('az failed')
})

const report = (over: { local?: Partial<PrReport['local']>; remote?: Partial<NonNullable<PrReport['remote']>> | null }): PrReport => ({
  repo: REPO,
  local: {
    root: '/r',
    branch: 'feature/x',
    head: draftPr.head,
    isDefaultBranch: false,
    dirty: 0,
    ahead: 0,
    upstream: 'origin/feature/x',
    commits: 2,
    behindMain: 0,
    ...over.local,
  },
  remote:
    over.remote === null
      ? null
      : {
          pr: pickPr(JSON.stringify([draftPr]), REPO),
          builds: [],
          ci: 'passed',
          openThreads: 0,
          resolvedThreads: 0,
          workItems: [{ id: 1, type: 'Task', state: 'Active', title: 't' }],
          isHeadMoved: false,
          error: null,
          fetchedAt: 0,
          ...over.remote,
        },
})

test('the next step follows the lifecycle, earliest unmet step first', () => {
  const step = (over: Parameters<typeof report>[0]) => nextStep(report(over))
  const pr = pickPr(JSON.stringify([draftPr]), REPO)!

  expect(step({ local: { branch: 'main', isDefaultBranch: true } })).toBe(null)
  expect(step({ local: { branch: null } })).toBe(null)
  expect(step({ remote: { pr: { ...pr, status: 'completed' } }, local: { dirty: 3 } })?.label).toBe('!19300 merged')
  expect(step({ remote: { isHeadMoved: true }, local: { dirty: 3 } })?.label).toBe('PR head moved')
  expect(step({ local: { dirty: 3 }, remote: { ci: 'failed' } })?.prompt).toBe('/commit')
  expect(step({ local: { ahead: 2 } })?.reason).toBe('2 unpushed commits')
  expect(step({ local: { ahead: null, upstream: null } })?.reason).toBe('branch never pushed')
  expect(step({ remote: null })).toBe(null)
  expect(step({ remote: { pr: null, error: 'az: not signed in (az login)' } })?.tone).toBe('error')
  expect(step({ remote: { pr: null } })?.label).toBe('draft PR')
  expect(step({ remote: { pr: null }, local: { commits: 0 } })).toBe(null)
  expect(step({ remote: { pr: { ...pr, mergeStatus: 'conflicts' }, ci: 'failed' } })?.prompt).toBe('/resolve-conflicts main')
  expect(step({ remote: { ci: 'failed', workItems: [] } })?.label).toBe('fix CI')
  expect(step({ remote: { workItems: [], ci: 'none' } })?.prompt).toBe('Link a work item to !19300')
  expect(step({ remote: { ci: 'stale' } })?.reason).toBe('CI built an older head')
  expect(step({ remote: { ci: 'none', pr: { ...pr, isDraft: false } } })?.label).toBe('in review')
  expect(step({ remote: { openThreads: 2, ci: 'running' } })?.prompt).toBe('/pr-feedback-review !19300')
  expect(step({ remote: { ci: 'running' } })).toEqual({ label: 'CI running', reason: 'wait for the builds', tone: 'info' })
  expect(step({})?.prompt).toBe('/pr-desc, then publish !19300')
  expect(step({ remote: { pr: { ...pr, isDraft: false, reviewers: [{ name: 'A', vote: 10, isRequired: true }] } } })?.reason).toBe(
    '1 approval',
  )
})
