export type TaskKind = 'bash' | 'agent' | 'pc'

/** One row of `tail_task.py list --json` (shape documented in that script's docstring). */
export type TaskRow = {
  id: string
  kind: TaskKind
  /** `running`, `done exit N`, `done`, `killed`, `stale`, or a PC run's state. */
  state: string
  age_s: number
  project: string
  /** The full session id; '' for a PC run. */
  session: string
  label: string
}

/** The output of `tail_task.py show --json`. */
export type TaskShow = {
  id: string
  kind: TaskKind
  /** As in TaskRow, plus `gone` and `unknown`. */
  state: string
  session: string
  lines: string[]
}

export type Filter = 'running' | 'all'

export type TailView = {
  rows: TaskRow[] | null
  /** The list read's failure, shown until the next read succeeds. */
  error: string | null
  filter: Filter
  hasPc: boolean
  /** The open task, or null for the list. */
  selected: { id: string; session: string } | null
  detail: TaskShow | null
  detailError: string | null
  /** Epoch ms of the last list read and of the last detail read. */
  listAt: number
  detailAt: number
}

declare module 'claude-code' {
  interface PluginState {
    tail: { view: TailView }
  }
}
