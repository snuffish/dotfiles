export type TaskStatus = 'todo' | 'doing' | 'done' | 'dropped'

export type Task = { id: string; title: string; status: TaskStatus }

/** Which tool wrote the list: the Task tools, TodoWrite, the desktop app's update_plan, or claude-mem's work_state_write. */
export type PlanSource = 'tasks' | 'todos' | 'app' | 'work-state'

export type Plan = {
  source: PlanSource
  /** The work-state list name; '' for the other sources. */
  name: string
  tasks: Task[]
  /** A work-state list closed with `status: done`. */
  isClosed: boolean
  updatedAt: number
}

/** The six lines of the /state answer. */
export type Recap = {
  doing: string
  step: string
  done: string
  status: string
  eta: string
  next: string
  /** `state`: your own /state answer; `haiku`: the mod's recap call. */
  source: 'state' | 'haiku'
  at: number
  /** The plan's signature when the recap was written: a different one makes it due again. */
  planKey: string
}

export type ThreadView = {
  /** Plans by `<source>:<name>`; the newest open one is shown. */
  plans: Record<string, Plan>
  recap: Recap | null
  isRecapping: boolean
  /** The last recap call's failure, shown until the next one succeeds. */
  error: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'thread-state': { view: ThreadView; isExpanded: boolean }
  }
}
