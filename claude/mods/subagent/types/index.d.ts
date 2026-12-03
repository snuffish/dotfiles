export type Model = 'opus' | 'sonnet' | 'haiku' | 'fable'

/** What the command line holds once its options are taken off the front. */
export type Parsed = {
  model: Model | null
  isWorktree: boolean
  /** `--edits`: the agent may change files; without it the mod denies its file-changing tool calls. */
  mayEdit: boolean
  agentFile: string | null
  task: string
}

declare module 'claude-code' {
  interface PluginState {
    /** Ids of the agents this mod started and has not seen report; `readOnly` holds those started without `--edits`. */
    subagent: { running: string[]; readOnly: string[] }
  }
}
