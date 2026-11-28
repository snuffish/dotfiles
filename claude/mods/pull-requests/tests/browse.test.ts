import { expect, test } from 'claude-code/testing'

import type { PrPolicy, PrRow } from '../types'
import { barOf, ciPillOf, initialsOf, pillOf, policyBarOf, readAgoOf, votesOf } from '../hooks/browse'

const ME = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'

const row = (extra: Partial<PrRow> = {}): PrRow => ({
  id: 501,
  title: 'Add a settings page',
  status: 'active',
  isDraft: false,
  author: 'Sam Berg',
  authorId: OTHER,
  created: '2026-11-28T10:00:00Z',
  source: 'feature/501',
  target: 'main',
  labels: [],
  reviewers: [{ id: ME, name: 'Kim Lind', vote: 10, isRequired: false }],
  mergeStatus: 'succeeded',
  ...extra,
})

const policy = (status: string, buildId: number | null = null, isExpired = false): PrPolicy => ({
  name: 'CI Backend',
  status,
  isBlocking: true,
  buildId,
  isExpired,
  evaluationId: '',
})

test('votes count by kind: 10 and 5 approve, -5 waits, -10 rejects, 0 has not voted', () => {
  const people = [10, 5, -5, -10, 0, 0].map((vote, at) => ({ id: String(at), name: 'X', vote, isRequired: false }))
  expect(votesOf(people)).toEqual({ approved: 2, waiting: 1, rejected: 1, none: 2 })
})

test('a card shows its most urgent pill', () => {
  expect(pillOf(row({ status: 'completed' }), ME, null)).toEqual({ text: 'MERGED', tone: 'success' })
  expect(pillOf(row({ mergeStatus: 'conflicts', source: 'feature/mine' }), ME, 'feature/mine')?.text).toBe('CONFLICT')
  expect(pillOf(row({ source: 'feature/mine', isDraft: true }), ME, 'feature/mine')?.text).toBe('● THIS BRANCH')
  expect(pillOf(row({ isDraft: true }), ME, null)?.text).toBe('DRAFT')
  expect(pillOf(row({ reviewers: [] }), ME, null)?.text).toBe('REVIEW')
  expect(pillOf(row(), ME, null)?.text).toBe('APPROVED')
  expect(pillOf(row({ reviewers: [{ id: ME, name: 'Kim Lind', vote: -5, isRequired: false }] }), ME, null)?.text).toBe('WAITING')
  expect(pillOf(row({ authorId: ME, reviewers: [{ id: OTHER, name: 'Sam Berg', vote: 0, isRequired: false }] }), ME, null)).toBeNull()
})

test('bars give each part its share, at least one cell, and leave the rest empty', () => {
  expect(barOf([{ count: 3, tone: 'success' }, { count: 1, tone: 'error' }], 5, 5)).toEqual([
    { cells: 3, tone: 'success' },
    { cells: 1, tone: 'error' },
    { cells: 1, tone: 'dim' },
  ])
  expect(barOf([{ count: 47, tone: 'success' }], 4000, 10)).toEqual([
    { cells: 1, tone: 'success' },
    { cells: 9, tone: 'dim' },
  ])
  expect(barOf([], 0, 4)).toEqual([{ cells: 4, tone: 'dim' }])
})

test('the policy bar leaves out policies that do not apply; CI is one pill from the current builds', () => {
  const policies = [policy('approved', 1), policy('rejected', 2), policy('running'), policy('notApplicable')]
  expect(policyBarOf(policies)).toMatchObject({ passed: 1, total: 3 })
  expect(ciPillOf(policies)).toEqual({ text: 'CI ✗', tone: 'error' })
  expect(ciPillOf([policy('approved', 1), policy('rejected', 2, true)])).toEqual({ text: 'CI ✓', tone: 'success' })
  expect(ciPillOf([policy('queued', 1)]).text).toBe('CI ⟳')
  expect(ciPillOf([policy('approved')]).text).toBe('NO CI')
})

test('read ages and reviewer initials', () => {
  expect(readAgoOf(0, 30_000)).toBe('just now')
  expect(readAgoOf(0, 125_000)).toBe('2m ago')
  expect(readAgoOf(0, 2 * 3_600_000)).toBe('2h ago')
  expect(initialsOf('Kim Lind')).toBe('KL')
  expect(initialsOf('Åsa van Berg')).toBe('ÅB')
  expect(initialsOf('')).toBe('?')
})
