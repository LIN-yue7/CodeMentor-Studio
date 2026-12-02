export type Files = Record<string, string>
export type RunMode = 'single' | 'tests'
export type DraftCase = {id: string; name: string; input: string; expected: string | null}
export type CaseSuggestion = {name: string; stdin: string[]; expected_stdout: string; reason: string}
export type PracticeDraft = {task: string; mode: RunMode; input: string; cases: DraftCase[]}
export type SourceLocation = {path: string; line: number; column?: number}
export type ExecutionError = SourceLocation & {type: string; message: string}
export type TraceFrame = SourceLocation & {
  event: string
  step?: number
  operation?: string
  valid?: boolean
  locals_truncated?: boolean
  locals?: Record<string, unknown>
  value?: unknown
  values?: Record<string, unknown>
  variable?: string
  caller?:SourceLocation
  function?: string
  index?: unknown
  length?: number
  branch?: string | boolean
  message?: string
}
export type ExecutionStatus = 'completed' | 'syntax-error' | 'runtime-error' | 'unsupported' | 'timeout'
export type CaseResult = {
  name: string
  stdin: string[]
  expected_stdout: string
  stderr?: string
  actual_stdout: string
  status: 'passed' | 'failed' | 'not-checked'
  run_status: ExecutionStatus
  assertion_status: 'passed' | 'failed' | 'not-checked'
  syntax_status: 'ok' | 'error' | 'not-checked'
  failure_reason: string | null
  location: SourceLocation | null
  error: ExecutionError | null
  trace: TraceFrame[]
  trace_truncated: boolean
}
export type RunResult = {
  entry: string
  buffer_hash: string
  syntax_status: 'ok' | 'error' | 'not-checked'
  run_status: ExecutionStatus
  assertion_status: 'passed' | 'failed' | 'not-checked'
  totals: {total: number; passed: number; failed: number; not_checked: number}
  stdout: string
  error: ExecutionError | null
  trace: TraceFrame[]
  trace_truncated: boolean
  cases: CaseResult[]
  selected_case?: number
  evidence_saved?: boolean
  browser_run_id?: string
  evidence_error?: string
  stderr?: string
  execution_kind: string
}

function inputLines(raw: string): string[] {
  if (raw === '') return []
  const lines = raw.replace(/\r\n?/g, '\n').split('\n')
  if (lines.at(-1) === '') lines.pop()
  if (lines.length > 32 || lines.some(line => [...line].length > 512)) {
    throw Error('每次运行最多支持 32 行输入，每行最多 512 个字符。')
  }
  return lines
}

export function buildRunRequest(files: Files, entry: string, mode: RunMode, input: string, cases: DraftCase[]) {
  if (mode === 'single') return {files, entry, stdin: inputLines(input)}
  if (!cases.length || cases.length > 12) throw Error('请配置 1 到 12 个测试用例。')
  const tests = cases.map((item, index) => {
    const name = item.name.trim()
    if (!name || [...name].length > 80) throw Error('请给第 ' + (index + 1) + ' 个用例填写 1 到 80 个字符的名称。')
    if (item.expected === null) throw Error('请为“' + name + '”填写预期输出，或明确勾选“预期无输出”。')
    if ([...item.expected].length > 4000) throw Error('“' + name + '”的预期输出超过 4000 个字符。')
    return {name, stdin: inputLines(item.input), expected_stdout: item.expected}
  })
  return {files, entry, cases: tests}
}

export function draftFromSuggestion(suggestion: CaseSuggestion): DraftCase {
  const lines = suggestion.stdin
  const input = lines.join('\n') + (lines.at(-1) === '' ? '\n' : '')
  return {id: crypto.randomUUID(), name: suggestion.name, input, expected: suggestion.expected_stdout}
}

export function restorePractice(workspaceKey: string): PracticeDraft {
  const initial: PracticeDraft = {task: '', mode: 'single', input: '', cases: []}
  try {
    const value = JSON.parse(localStorage.getItem('r10-practice:' + workspaceKey) || 'null')
    if (!value || !Array.isArray(value.cases)) return initial
    const cases = value.cases.slice(0, 12).filter((c: Partial<DraftCase> | null) =>
      c && typeof c.id === 'string' && typeof c.name === 'string' && typeof c.input === 'string'
      && (typeof c.expected === 'string' || c.expected === null))
    return {
      task: typeof value.task === 'string' ? value.task.slice(0, 1000) : '',
      mode: value.mode === 'tests' ? 'tests' : 'single',
      input: typeof value.input === 'string' ? value.input : '',
      cases,
    }
  } catch { return initial }
}

export const runStatusText: Record<ExecutionStatus, string> = {
  completed: '程序正常结束', 'syntax-error': '语法错误', 'runtime-error': '执行中断', unsupported: '超出执行范围', timeout: '已到 3 秒执行时限',
}
