export const HOME = '/home/test'
export const SESSION = '11111111-aaaa-4bbb-8ccc-222222222222'
export const BRIEF_PATH = `${HOME}/.claude/skills/subagent/brief.md`

/** The shape of the real brief: a header, a rule, the body, a rule and `Task:`. */
export const BRIEF = [
  '# Standing brief for `/subagent`',
  '',
  'Put this text in front of the task.',
  '',
  '---',
  '',
  'You are a sub-agent. Do the task below and report back.',
  '',
  '---',
  '',
  'Task:',
  '',
].join('\n')

export const skillText = (isUserOnly: boolean) => `---\nname: x\ndescription: "d"\n${isUserOnly ? 'disable-model-invocation: true\n' : ''}---\n\n# Skill\n`

export const agentFile = (name: string | null, model: string | null) =>
  ['---', ...(name === null ? [] : [`name: ${name}`]), ...(model === null ? [] : [`model: ${model}`]), 'description: d', '---', '', 'body'].join('\n')

type Run = { exitCode: number; stdout: string; stderr: string; isStdoutTruncated: boolean; isStderrTruncated: boolean }

export const ok = (stdout = ''): Run => ({ exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })
export const fail = (stderr: string, exitCode = 1): Run => ({ exitCode, stdout: '', stderr, isStdoutTruncated: false, isStderrTruncated: false })
