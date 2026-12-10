/** What the mod changed on the sidebar row, so it puts back only that. */
export type Held = {
  /** The mod pinned the row; a row you pinned yourself is never unpinned. */
  isPinnedByMe: boolean
  /** The last sidebar call's outcome, shown by `/needs-me`. */
  last: string
}

declare module 'claude-code' {
  interface PluginState {
    'needs-me': { held: Held }
  }
}
