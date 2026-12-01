export type Model = 'opus' | 'sonnet' | 'haiku' | 'fable'

/** What the command line holds once its options are taken off the front. */
export type Parsed = {
  model: Model | null
  isWorktree: boolean
  agentFile: string | null
  task: string
}

declare module 'claude-code' {
  interface PluginState {
    /** Ids of the agents this mod started and has not seen report. */
    subagent: { running: string[] }
  }
}
