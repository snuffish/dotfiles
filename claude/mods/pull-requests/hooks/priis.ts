import type { PrComment, ThreadKind } from '../types'

/**
 * GR.PRIIS house rules the Antigravity PR browser applies
 * (agy-pull-requests src/server/priis.ts): branch names, suggested titles,
 * area labels, the PO mention, the Resolved line and thread kinds. Pure.
 */

/** The PO, as the Antigravity browser defaults it (DEFAULT_PO_CONFIG). */
export const PO = { name: 'Johan Malm', adoId: '91CA9C56-D81F-468A-BEF1-2B9987176310' }

/** The labels the Labels menu offers (COMMON_PRIIS_LABELS). */
export const COMMON_LABELS = ['Backend', 'Frontend', 'Docs', 'Bugfix', 'Waiting for reviewer']

export const WAITING_LABEL = 'Waiting for reviewer'

const AI_MARKER = /^\W*AI review\b/i
const COVERAGE_BOT = 'Azure Pipelines Test Service'

export type BranchInfo = { prefix: 'feature' | 'bugfix' | 'hotfix' | 'chore' | 'other'; workItemId: number | null; slug: string }

/** `feature/31438_sensitive-comment-detector` → feature, 31438, `sensitive-comment-detector`. */
export function branchInfoOf(branch: string): BranchInfo {
  const clean = branch.replace(/^refs\/heads\//i, '').trim()
  const found = /^(feature|bugfix|hotfix|chore)\/(.+)$/i.exec(clean)
  if (found === null) return { prefix: 'other', workItemId: null, slug: clean }
  const prefix = (found[1] ?? '').toLowerCase() as BranchInfo['prefix']
  const rest = found[2] ?? ''
  const id = /^(\d+)[_-](.+)$/.exec(rest)

  return { prefix, workItemId: id ? Number(id[1]) : null, slug: id ? (id[2] ?? '') : rest }
}

const sentenceOf = (slug: string) => {
  const text = slug.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()

  return text === '' ? '' : text.charAt(0).toUpperCase() + text.slice(1)
}

/** `Chore: …`, `#<id>: …` or the plain sentence, from the branch name. */
export function suggestedTitleOf(branch: string): string {
  const info = branchInfoOf(branch)
  const text = sentenceOf(info.slug)
  if (info.prefix === 'chore') return `Chore: ${text}`
  if (info.workItemId !== null) return `#${info.workItemId}: ${text}`

  return text
}

export const isChoreOf = (branch: string, title: string) => branchInfoOf(branch).prefix === 'chore' || /^Chore:/i.test(title.trim())

/** One area label per changed top folder, plus Bugfix for a bug. */
export function areaLabelsOf(paths: string[], isBug: boolean): string[] {
  const labels = new Set<string>()
  for (const raw of paths) {
    const path = raw.replace(/^\/+/, '')
    if (path.startsWith('backend/')) labels.add('Backend')
    else if (path.startsWith('frontend/')) labels.add('Frontend')
    else if (path.startsWith('docs-app/')) labels.add('Docs')
  }
  if (isBug) labels.add('Bugfix')

  return [...labels]
}

/** The first bare "PO" becomes `the PO @<id>`, later ones `<name> (PO)`; code is left alone. */
export function fixPoMentions(description: string): string {
  let isFirstDone = description.includes(`@${PO.adoId}`)
  let isInFence = false

  return description
    .split('\n')
    .map(line => {
      if (/^\s*```/.test(line)) {
        isInFence = !isInFence

        return line
      }
      if (isInFence) return line

      return line
        .split(/(`[^`]*`)/g)
        .map((part, at) =>
          at % 2 === 1
            ? part
            : part.replace(/\b(?:the\s+)?PO\b(?!\s*@|\s*\))/g, () => {
                if (isFirstDone) return `${PO.name} (PO)`
                isFirstDone = true

                return `the PO @${PO.adoId}`
              }),
        )
        .join('')
    })
    .join('\n')
}

/** The description ending in `Resolved: #<id>`; unchanged when it already has it. */
export function withResolvedLine(description: string, id: number): string {
  const trimmed = description.trimEnd()
  if (new RegExp(`Resolved:\\s*#${id}\\b`, 'i').test(trimmed)) return description
  if (/Resolved:\s*#<work item id>/i.test(trimmed)) return `${trimmed.replace(/Resolved:\s*#<work item id>/i, `Resolved: #${id}`)}\n`

  return `${trimmed}\n\nResolved: #${id}\n`
}

/** A description from the repo's PR template: classification filled, Bug description dropped unless a bug, the Resolved line set. */
export function prefilledDescriptionOf(template: string, workItemId: number | null, isBug: boolean, labels: string[]): string {
  const areas = labels.filter(one => ['Backend', 'Frontend', 'Docs'].includes(one))
  const kind = `${isBug ? 'Bug fix' : 'New feature'}${areas.length > 0 ? `, ${areas.join(', ').toLowerCase()}` : ''}.`
  let body = template.trim() === '' ? '#### PR Classification\n\n#### PR Summary\n\nResolved: #<work item id>' : template.trim()
  // The template's own blank lines go too, so the next heading keeps one blank line before it.
  body = body.replace(/#### PR Classification\s*(?:<!--[\s\S]*?-->\s*)?/, `#### PR Classification\n\n${kind}\n\n`)
  if (!isBug) body = body.replace(/\n*#### Bug description[\s\S]*?(?=\n*Resolved:|$)/, '\n\n')
  if (workItemId !== null) return withResolvedLine(body, workItemId)

  return `${body.replace(/\n*Resolved:\s*#<work item id>\s*$/i, '').trim()}\n`
}

/** What a thread is, from its first comment and status (classifyThread). */
export function threadKindOf(first: (PrComment & { type: string }) | undefined, status: string): ThreadKind {
  if (first === undefined) return 'system'
  if (first.type === 'system' || (status === '' && first.type !== 'text')) return 'system'
  if (first.author === COVERAGE_BOT) return 'coverage'
  if (AI_MARKER.test(first.content.trim())) return 'ai'

  return 'human'
}

export const isOpenThread = (status: string) => status === 'active' || status === 'pending'
