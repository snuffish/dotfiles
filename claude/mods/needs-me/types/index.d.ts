/** 🔴 waits for you, 🟡 is working, 🟢 finished a turn that asks nothing of you. */
export type Status = 'waiting' | 'working' | 'done'

/** What the mod changed on the sidebar row, so it puts back only that. */
export type Held = {
  /** The mod pinned the row; a row you pinned yourself is never unpinned. */
  isPinnedByMe: boolean
  /** 🔴 came from a permission prompt, so the next finished tool call turns the row 🟡 again. */
  isAskingPermission?: boolean
  /** The last sidebar call's outcome, shown by `/needs-me`. */
  last: string
}

declare module 'claude-code' {
  interface PluginState {
    'needs-me': { held: Held }
  }
}
