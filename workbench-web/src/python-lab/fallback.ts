import {post} from '../api'
import {type buildRunRequest, type CaseResult, type RunResult} from '../R10FeedbackState'
import {runBrowserPython, type LabResult} from './run'

function receipt(raw: LabResult, entry: string) {
  const syntaxError = ['SyntaxError', 'IndentationError', 'TabError'].includes(raw.error?.type ?? '')
  const error = raw.error ? {...raw.error, path: raw.error.path ?? entry, line: raw.error.line ?? 1} : null
  return {run_status: syntaxError ? 'syntax-error' as const : raw.status,
    syntax_status: syntaxError ? 'error' as const : raw.status === 'timeout' ? 'not-checked' as const : 'ok' as const,
    error, stdout: raw.stdout, stderr: raw.stderr, trace: raw.trace.filter(frame => frame.line > 0),
    trace_truncated: raw.trace_truncated}
}

function matches(actual: string, expected: string) {
  actual = actual.replaceAll('\r\n', '\n')
  expected = expected.replaceAll('\r\n', '\n')
  return actual === expected || (expected !== '' && !expected.endsWith('\n') && actual === expected + '\n')
}

export async function runFallback(projectId: string, body: ReturnType<typeof buildRunRequest>,
                                  primary: RunResult, signal: AbortSignal): Promise<RunResult> {
  const {files, entry} = body
  const execute = async (stdin: string[]) => {
    signal.throwIfAborted()
    return receipt(await runBrowserPython({files, entry, stdin}, signal, () => {}), entry)
  }
  const cases: CaseResult[] = []
  for (const test of body.cases ?? []) {
    const run = await execute(test.stdin)
    const assertion = run.run_status !== 'completed' ? 'not-checked' : matches(run.stdout, test.expected_stdout) ? 'passed' : 'failed'
    cases.push({...test, ...run, actual_stdout: run.stdout, assertion_status: assertion,
      status: run.run_status === 'runtime-error' ? 'failed' : assertion,
      failure_reason: run.error ? run.error.type + ' · ' + run.error.message : run.run_status === 'timeout'
        ? '程序达到 3 秒执行时限。' : assertion === 'failed' ? '实际输出与预期不同。' : null,
      location: run.error})
  }
  const totals = {total: cases.length, passed: 0, failed: 0, not_checked: 0}
  for (const test of cases) totals[test.status === 'not-checked' ? 'not_checked' : test.status]++
  const selected = cases.find(test => test.run_status !== 'completed') ?? cases.find(test => test.status !== 'passed') ?? cases[0]
  const run = selected ? {...selected, stdout: selected.actual_stdout} : await execute(body.stdin ?? [])
  const result: RunResult = {entry, buffer_hash: primary.buffer_hash, execution_kind: 'browser-cpython',
    syntax_status: run.syntax_status, run_status: run.run_status, stdout: run.stdout,
    stderr: run.stderr, error: run.error, trace: run.trace, trace_truncated: run.trace_truncated, cases, totals,
    selected_case: selected ? cases.indexOf(selected) : undefined, assertion_status: cases.some(c => c.assertion_status === 'failed')
      ? 'failed' : cases.length && totals.passed === cases.length ? 'passed' : 'not-checked', evidence_saved: false}
  if (primary.browser_run_id) {
    const head = (value: string, limit: number) => [...value].slice(0, limit).join('')
    try {
      const stored = await post<{evidence_saved: boolean}>('/projects/' + projectId + '/runs/browser', {
        run_id: primary.browser_run_id, entry, selected: result.selected_case ?? 0,
        trials: (cases.length ? cases : [result]).map(item => {
          const output = 'actual_stdout' in item ? item.actual_stdout : item.stdout
          return {status: item.run_status, syntax: item.syntax_status, assertion: item.assertion_status,
            stdout: head(output, 400), stdout_truncated: [...output].length > 400, error: item.error}
        }), trace: result.trace.slice(-12).map(({event, path, line}) => ({event, path, line})),
        trace_truncated: result.trace_truncated || result.trace.length > 12}, signal)
      result.evidence_saved = stored.evidence_saved
    } catch (cause) {
      signal.throwIfAborted()
      result.evidence_error = '导师证据未保存：' + (cause as Error).message
    }
  }
  return result
}
