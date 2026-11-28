import type { RenderChildren } from 'claude-code'

import type { BrowserState, PaneForm } from '../types'
import { COMMON_LABELS } from './priis'
import { card, noop, type PaneUi, toggle } from './ui'
import { describe, MERGE_STRATEGIES } from './writes'

/**
 * The Confirm card and the forms of the /prs pane: what the Antigravity
 * browser does in modals, drawn as a card above the content. Inputs report
 * each change and submit by key (`prs:form:<field>`); register.ts keeps the
 * values in `state.form`.
 */

/** The Confirm card for the waiting write; the complete and auto-complete cards carry their merge options. */
function confirmCard(ui: PaneUi, state: BrowserState, width: number): RenderChildren {
  const { Box, Button, Input, Select, Text } = ui
  const write = state.pending
  if (write === null) return null
  const hasOptions = write.kind === 'complete' || (write.kind === 'autocomplete' && write.isSet)
  const isDanger = write.kind === 'abandon' || write.kind === 'complete'
  const lines: RenderChildren[] = [
    <Text key="what">{describe(write, state)}</Text>,
  ]
  if (hasOptions) {
    const { completion } = state
    lines.push(
      <Select
        key="prs:merge-strategy"
        label="Merge type"
        value={completion.mergeStrategy}
        options={MERGE_STRATEGIES.map(one => ({ label: one.label, value: one.value }))}
        onSelect={noop}
      />,
      <Box key="merge-toggles" flexDirection="row" flexWrap="wrap" columnGap={1}>
        {toggle(ui, 'prs:completion:delete', 'Delete source branch', completion.deleteSourceBranch)}
        {toggle(ui, 'prs:completion:transition', 'Complete work items', completion.transitionWorkItems)}
      </Box>,
      <Input key="prs:completion-message" label="Merge commit message" value={completion.message} onSubmit={noop} onInput={noop} />,
    )
  }
  lines.push(
    <Box key="buttons" flexDirection="row" columnGap={2} marginTop={1}>
      <Button key="prs:confirm" label="Confirm" onPress={noop} />
      <Button key="prs:cancel" plain label="Cancel" onPress={noop} />
    </Box>,
  )

  return card(ui, 'confirm', width, 'Confirm', <Text dimColor>nothing is sent until Confirm</Text>, lines, isDanger ? 'error' : 'warning')
}

const formTitle: Record<PaneForm['kind'], string> = {
  title: 'Edit title',
  description: 'Edit description',
  labels: 'Labels',
  reply: 'Reply',
  thread: 'New comment',
  'work-item': 'Work items',
  'new-pr': 'New pull request',
  settings: 'Settings',
}

/** The form for one PR (title, description, labels, reply, comment, work items), or the Confirm card. */
export function drawDetailForm(ui: PaneUi, state: BrowserState, width: number): RenderChildren {
  if (state.pending !== null) return confirmCard(ui, state, width)
  const form = state.form
  if (form === null || form.kind === 'new-pr' || form.kind === 'settings') return null

  return card(ui, 'form', width, formTitle[form.kind], closeButton(ui), formLines(ui, state, form), 'suggestion')
}

/** The forms the list opens (New PR, Settings), or the Confirm card of a write made there. */
export function drawListForm(ui: PaneUi, state: BrowserState, width: number): RenderChildren {
  if (state.pending !== null && (state.pending.kind === 'create-pr' || state.pending.kind === 'push')) return confirmCard(ui, state, width)
  const form = state.form
  if (form === null || (form.kind !== 'new-pr' && form.kind !== 'settings')) return null

  return card(ui, 'form', width, formTitle[form.kind], closeButton(ui), formLines(ui, state, form), 'suggestion')
}

const closeButton = (ui: PaneUi) => <ui.Button key="prs:form-close" plain dimColor label="✕" onPress={noop} />

function formLines(ui: PaneUi, state: BrowserState, form: PaneForm): RenderChildren[] {
  const { Box, Button, Input, Select, Text } = ui
  switch (form.kind) {
    case 'title':
      return [<Input key="prs:form:value" label="Title" value={form.value} submitLabel="Save" autoFocus onSubmit={noop} onInput={noop} />]
    case 'description':
      return [
        <Input key="prs:form:value" label="Description (Markdown)" value={form.value} rows={12} submitLabel="Save" autoFocus onSubmit={noop} onInput={noop} />,
        <Box key="helpers" flexDirection="row" columnGap={1}>
          <Button key="prs:form:po" plain dimColor label="Insert PO mention" onPress={noop} />
        </Box>,
      ]
    case 'labels': {
      const labels = state.detail?.id === form.id ? state.detail.labels : []
      const names = [...new Set([...COMMON_LABELS, ...labels])]

      return [
        <Box key="chips" flexDirection="row" flexWrap="wrap" columnGap={1}>
          {names.map(name => toggle(ui, `prs:label-toggle:${name}`, labels.includes(name) ? `✓ ${name}` : name, labels.includes(name)))}
        </Box>,
        <Input key="prs:form:custom" label="Custom label" value={form.custom} submitLabel="Add" onSubmit={noop} onInput={noop} />,
      ]
    }
    case 'reply':
      return [<Input key="prs:form:value" label={`Reply to #${form.threadId}`} value={form.value} rows={4} submitLabel="Reply" autoFocus onSubmit={noop} onInput={noop} />]
    case 'thread':
      return [
        <Text key="where" dimColor>
          {form.path === '' ? 'A general comment on the PR' : `On ${form.path}${form.line === null ? '' : ` line ${form.line}`}`}
        </Text>,
        form.path === '' ? null : (
          <Input key="prs:form:line" label="Line (blank for the whole file)" value={form.line === null ? '' : String(form.line)} onSubmit={noop} onInput={noop} />
        ),
        <Input key="prs:form:value" label="Comment" value={form.value} rows={4} submitLabel="Post" autoFocus onSubmit={noop} onInput={noop} />,
      ]
    case 'work-item': {
      const lines: RenderChildren[] = [
        <Box key="modes" flexDirection="row" columnGap={1}>
          {toggle(ui, 'prs:wi-mode:create', 'Create & link Task', form.mode === 'create')}
          {toggle(ui, 'prs:wi-mode:link', 'Link existing', form.mode === 'link')}
          {toggle(ui, 'prs:wi-resolved', 'Append "Resolved: #<id>"', form.appendResolved)}
        </Box>,
      ]
      if (form.mode === 'create') {
        lines.push(
          <Box key="parent" flexDirection="row" columnGap={1}>
            <Input key="prs:form:parent" label="Parent Story / Bug id (optional)" placeholder="e.g. 31551" value={form.parentId} onSubmit={noop} onInput={noop} />
            <Button key="prs:wi-skill-gaps" plain dimColor label="Skill-gaps story" onPress={noop} />
          </Box>,
          <Input key="prs:form:title" label="Task title (English)" value={form.title} submitLabel="Create & link" onSubmit={noop} onInput={noop} />,
        )
      } else {
        lines.push(<Input key="prs:form:query" label="Search by id or title" value={form.query} submitLabel="Search" autoFocus onSubmit={noop} onInput={noop} />)
        if (form.hits !== null && form.hits.length === 0) lines.push(<Text key="none" dimColor>No work items found.</Text>)
        for (const hit of form.hits ?? []) {
          lines.push(
            <Box key={`hit:${hit.id}`} flexDirection="row" justifyContent="space-between">
              <Box flexShrink={1} minWidth={0}>
                <Text wrap="truncate-end">
                  <Text bold color="suggestion">{`#${hit.id}`}</Text> <Text dimColor>{`${hit.type} · ${hit.state}`}</Text> {hit.title}
                </Text>
              </Box>
              <Button key={`prs:wi-link:${hit.id}`} plain label="Link" onPress={noop} />
            </Box>,
          )
        }
      }

      return lines
    }
    case 'new-pr':
      return [
        form.note === '' ? null : <Text key="note" color="warning">{form.note}</Text>,
        <Input key="prs:form:source" label="Source branch" value={form.source} onSubmit={noop} onInput={noop} />,
        <Input key="prs:form:target" label="Target branch" value={form.target} onSubmit={noop} onInput={noop} />,
        <Input key="prs:form:title" label="Title" value={form.title} onSubmit={noop} onInput={noop} />,
        <Input key="prs:form:workItemId" label="Work item id (blank for a chore)" placeholder="e.g. 31438" value={form.workItemId} onSubmit={noop} onInput={noop} />,
        <Box key="toggles" flexDirection="row" flexWrap="wrap" columnGap={1}>
          {toggle(ui, 'prs:new-pr-draft', 'Create as draft', form.isDraft)}
          {['Backend', 'Frontend', 'Docs', 'Bugfix'].map(name => toggle(ui, `prs:new-pr-label:${name}`, name, form.labels.includes(name)))}
        </Box>,
        <Input key="prs:form:description" label="Description" value={form.description} rows={10} onSubmit={noop} onInput={noop} />,
        <Box key="buttons" flexDirection="row" columnGap={2}>
          <Button key="prs:new-pr-create" label={form.isDraft ? 'Create draft PR' : 'Create PR'} onPress={noop} />
          <Button key="prs:new-pr-push" plain dimColor label="Push branch" onPress={noop} />
        </Box>,
      ]
    case 'settings': {
      const { prefs } = state

      return [
        <Select
          key="prs:settings-merge"
          label="Default merge type"
          value={prefs.mergeStrategy}
          options={MERGE_STRATEGIES.map(one => ({ label: one.label, value: one.value }))}
          onSelect={noop}
        />,
        <Box key="completion" flexDirection="row" flexWrap="wrap" columnGap={1}>
          {toggle(ui, 'prs:pref:deleteSourceBranch', 'Delete source branch on completion', prefs.deleteSourceBranch)}
          {toggle(ui, 'prs:pref:transitionWorkItems', 'Complete work items on completion', prefs.transitionWorkItems)}
        </Box>,
        <Box key="threads" flexDirection="row" flexWrap="wrap" columnGap={1}>
          {toggle(ui, 'prs:pref:hideAiThreads', 'Hide AI threads', prefs.hideAiThreads)}
          {toggle(ui, 'prs:pref:hideSystemThreads', 'Hide system threads', prefs.hideSystemThreads)}
          {toggle(ui, 'prs:pref:hideCoverageBot', 'Hide coverage bot', prefs.hideCoverageBot)}
        </Box>,
        <Text key="repo" dimColor>The repository is the checkout's origin; settings are saved for this mod.</Text>,
      ]
    }
  }
}
