/** One copy of a mod's folder: `main` is ~/.terminal/claude/mods, `wt <name>` a ~/.terminal worktree. */
export type Source = { label: string; dir: string }

/** What ~/.claude/skills/<mod> is. Only `none` and `link` are ever changed by the pane. */
export type LinkState =
  | { kind: 'none' }
  | { kind: 'link'; target: string }
  /** A real folder or file sits there: the pane never touches it. */
  | { kind: 'blocked' }

export type ModRow = {
  /** The folder name, also the link's name in ~/.claude/skills. */
  name: string
  /** plugin.json `name`, which the session's commands carry as their plugin. */
  plugin: string
  version: string
  description: string
  sources: Source[]
  link: LinkState
  /** Commands this session has from the mod: it is loaded here. */
  commands: string[]
}

export type CheckKind = 'validate' | 'test'

export type Check = {
  kind: CheckKind
  mod: string
  source: string
  state: 'running' | 'pass' | 'fail'
  lines: string[]
}

/** A link change waiting for its Yes. `dir` is the source to link; null unlinks. */
export type Confirm = { mod: string; dir: string | null; label: string }

export type ModsView = {
  rows: ModRow[] | null
  /** The scan's failure, shown until the next scan succeeds. */
  error: string | null
  /** The mod open under its row, or null when every row is closed. */
  selected: string | null
  /** The source the open mod's buttons act on, by label. */
  source: string | null
  confirm: Confirm | null
  check: Check | null
  /** The check's full output shows under its one-line result. */
  isCheckOpen: boolean
  /** The last link change's outcome, shown once. */
  notice: { text: string; isError: boolean } | null
  readAt: number
  /** $HOME, to draw paths as `~/…`. */
  home: string
}

declare module 'claude-code' {
  interface PluginState {
    mods: { view: ModsView }
  }
}
