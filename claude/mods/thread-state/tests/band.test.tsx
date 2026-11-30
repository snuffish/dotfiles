import { expect, mock, test } from 'claude-code/testing'

type Body = Extract<Parameters<typeof test>[1], (...args: any[]) => unknown>
type Kit = Parameters<Body>[0]
type Stub = Parameters<Body>[1]

const HAIKU = 'Doing: Build the thread-state mod\nStep: 2 of 3, band → last: tests\nDone: ~33%\nStatus: on track\nETA: 2 steps left\nNext: write the band tests'
const MINE = 'Doing: Ship the mod\nStep: 3 of 3, tests → last: tests\nDone: ~67%\nStatus: waiting on you for a review\nETA: 1 step left\nNext: review the diff'

/** Stubs the engine; returns the prompts Haiku was sent. */
function arrange(on: Stub, answer = HAIKU) {
  const asked: { model: string; prompt: string }[] = []
  const clock = mock.clock(on)
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('ui.invalidate', () => ({ value: undefined }))
  // Both stubs give the shapes the hooks read ($.session.messages rows, the model's answer); the kit's declared
  // stub types are the raw API ones, hence the casts.
  on('session.messages', () => ({
    value: [
      { role: 'user', text: 'make the state an overlay', toolUses: [] },
      { role: 'assistant', text: 'Writing the band now.', toolUses: [{}, {}] },
    ] as never,
  }))
  on('model.complete', ($, e) => {
    asked.push({ model: String(e.model), prompt: String(e.prompt) })

    return { value: { isAnswered: true, text: answer } as never }
  })
  on('tool.call', () => ({ result: 'ok' }))
  on('session.start', () => ({ cwd: '/work' }))
  on('turn.complete', () => ({ text: '' }))

  return { asked, clock }
}

const band = ($: Kit, maxRows = 30) =>
  $.ui.mount({
    plugin: 'thread-state',
    surface: 'terminal',
    component: 'AbovePrompt',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows, bodyColumns: 160, scroll: { offset: 0, bodyRows: 30 }, view: {} },
    viewport: { columns: 160, rows: 40 },
  })

const textOf = async (drawn: Awaited<ReturnType<typeof band>>) => (await drawn.find({ key: 'thread-state' }))?.text ?? ''

type ToolInput = Parameters<Kit['tool']['call']>[0]
type TurnInput = Parameters<Kit['turn']['complete']>[0]

const plan = ($: Kit, input: Record<string, unknown>, agentId?: string) =>
  $.tool.call({ tool: 'mcp__ccd_turn__update_plan', tool_use_id: 't', ...input, ...(agentId ? { agentId } : {}) } as unknown as ToolInput)

const turn = ($: Kit, answer: string) =>
  $.turn.complete({ answer, durationMs: 1, isAborted: false, turnId: 'turn' } as unknown as TurnInput)

const STEPS = { items: [{ content: 'Read the code', status: 'completed' }, { content: 'Write the band', status: 'in_progress' }, { content: 'Write tests', status: 'pending' }] }

test('with no plan and no recap the row says so, and nothing calls Haiku', async ($, on) => {
  const { asked, clock } = arrange(on)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await turn($, 'Hello.')
  await clock.settle()
  const drawn = await band($)
  expect(await textOf(drawn)).toContain('no plan yet')
  expect(asked.length).toBe(0)
  await drawn.unmount()
})

test('a plan shows at once; Haiku recaps it after it settles, once per change', async ($, on) => {
  const { asked, clock } = arrange(on)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await plan($, STEPS)
  const drawn = await band($)
  const row = await textOf(drawn)
  expect(row).toContain('Step 2/3')
  expect(row).toContain('~33%')
  expect(row).toContain('Write the band')
  expect(row).toContain('→ Write tests')
  expect(asked.length).toBe(0)

  await clock.advance(20_000)
  await clock.settle()
  expect(asked.length).toBe(1)
  expect(asked[0]?.model).toBe('haiku')
  expect(asked[0]?.prompt).toContain('▸ Write the band (doing)')
  expect(asked[0]?.prompt).toContain('assistant: Writing the band now. [2 tool calls]')
  expect(await textOf(drawn)).toContain('on track')

  // The same list again is no change: no second call at the turn's end.
  await turn($, 'Done with the band.')
  await clock.settle()
  expect(asked.length).toBe(1)

  await drawn.press({ key: 'toggle' })
  const open = await textOf(drawn)
  expect(open).toContain('Build the thread-state mod')
  expect(open).toContain('2 of 3, Write the band → last: Write tests')
  expect(open).toContain('~33% (1/3)')
  expect(open).toContain('write the band tests')
  expect(open).toContain('✓ Read the code')
  expect(open).toContain('Haiku')
  await drawn.unmount()
})

test('a change at the end of a turn recaps at once; ↻ recaps even with no change', async ($, on) => {
  const { asked, clock } = arrange(on)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await plan($, STEPS)
  await plan($, { advance: true })
  await turn($, 'Moved on.')
  await clock.settle()
  expect(asked.length).toBe(1)

  const drawn = await band($)
  expect(await textOf(drawn)).toContain('Step 3/3')
  await drawn.press({ key: 'refresh' })
  await clock.settle()
  expect(asked.length).toBe(2)
  await drawn.unmount()
})

test('your /state answer replaces the recap without a Haiku call', async ($, on) => {
  const { asked, clock } = arrange(on)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await plan($, STEPS)
  await turn($, `\`\`\`\n${MINE}\n\`\`\``)
  await clock.advance(30_000)
  await clock.settle()
  expect(asked.length).toBe(0)

  const drawn = await band($)
  expect(await textOf(drawn)).toContain('waiting on you for a review')
  await drawn.press({ key: 'toggle' })
  const open = await textOf(drawn)
  expect(open).toContain('review the diff')
  expect(open).toContain('your /state')
  await drawn.unmount()
})

test('↻ with no task list keeps the Step and Done of your /state answer, and sends it to Haiku', async ($, on) => {
  const lost = 'Doing: Ship the mod\nStep: no plan\nDone: no plan\nStatus: on track\nETA: unknown\nNext: queue the build'
  const { asked, clock } = arrange(on, lost)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await turn($, MINE)
  const drawn = await band($)
  await drawn.press({ key: 'refresh' })
  await clock.settle()
  expect(asked.length).toBe(1)
  expect(asked[0]!.prompt).toContain("Last recap (the agent's own /state answer):")
  expect(asked[0]!.prompt).toContain('Step: 3 of 3, tests → last: tests')

  await drawn.press({ key: 'toggle' })
  const open = await textOf(drawn)
  expect(open).toContain('3 of 3, tests')
  expect(open).toContain('~67%')
  expect(open).toContain('queue the build')
  await drawn.unmount()
})

test("a subagent's plan is not the thread's", async ($, on) => {
  const { asked, clock } = arrange(on)
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await plan($, STEPS, 'sub-1')
  await clock.advance(30_000)
  await clock.settle()
  const drawn = await band($)
  expect(await textOf(drawn)).toContain('no plan yet')
  expect(asked.length).toBe(0)
  await drawn.unmount()
})

test('a work-state list from earlier sessions is read once, so Step counts its earlier items', async ($, on) => {
  const { clock } = arrange(on)
  const reads: unknown[] = []
  on('mcp.call', ($, e) => {
    reads.push(e)

    return {
      value: {
        content: [
          {
            type: 'text',
            text: [
              '- carried',
              '  - [done] One (note=x), updated 3 days ago',
              '  - [done] Two, updated 3 days ago',
              '  - [doing] Three, updated today',
              '  - [todo] Four, updated today',
            ].join('\n'),
          },
        ],
      } as never,
    }
  })
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  const write = (task: string, status: string) =>
    $.tool.call({
      tool: 'mcp__plugin_claude-mem_mcp-search__work_state_write',
      tool_use_id: 'w',
      list: 'carried',
      fields: { task, status },
    } as unknown as ToolInput)
  await write('Three', 'doing')
  await clock.settle()
  const drawn = await band($)
  expect(await textOf(drawn)).toContain('Step 3/4')
  expect(await textOf(drawn)).toContain('~50%')
  expect(reads.length).toBe(1)
  expect(reads[0]).toMatchObject({ server: 'plugin_claude-mem_mcp-search', tool: 'work_state_read' })

  // Read once per list: a second write uses what the row already holds.
  await write('Three', 'done')
  await clock.settle()
  expect(reads.length).toBe(1)
  expect(await textOf(drawn)).toContain('Step 4/4')
  expect(await textOf(drawn)).toContain('~75%')
  await drawn.unmount()
})

test('an answer in another shape shows as a failed recap, not as text', async ($, on) => {
  const { clock } = arrange(on, 'I cannot tell.')
  await $.session.start({ source: 'startup', cwd: '/work' } as never)
  await plan($, STEPS)
  await turn($, 'Moved on.')
  await clock.settle()
  const drawn = await band($)
  expect(await textOf(drawn)).toContain('recap failed')
  await drawn.press({ key: 'toggle' })
  expect(await textOf(drawn)).toContain('Haiku answered in another shape')
  await drawn.unmount()
})
