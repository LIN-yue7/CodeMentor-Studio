import {useEffect, useMemo, useRef, useState} from 'react'
import {post} from './api'
import {Icon} from './icons'
import {buildRunRequest, runStatusText, type CaseResult, type DraftCase, type Files, type PracticeDraft, type RunResult} from './R10FeedbackState'
import {LocationLink, TraceViewer} from './R10FeedbackTrace'
import {R10PythonLab} from './R10PythonLab'

type Props = {
  projectId: string | null; files: Files; entry: string; draft: PracticeDraft; active: boolean; runRequest: number
  change: (next: Partial<PracticeDraft>) => void; onJump: (path: string, line: number) => void
  onComplete: (result: RunResult) => void
}

function ConsoleText({value}: {value: string}) {
  return value === '' ? <span className="r10f-no-output">（无输出）</span> : <pre className="r10f-stdout">{value}</pre>
}

function TestResult({item, onJump}: {item: CaseResult; onJump: Props['onJump']}) {
  return <div className="r10f-case-result">
    <p className="r10f-note">输入 <code>{JSON.stringify(item.stdin)}</code></p>
    <div className="r10f-compare">
      <div><h4>预期输出</h4><ConsoleText value={item.expected_stdout}/></div>
      <div><h4>实际输出</h4><ConsoleText value={item.actual_stdout}/></div>
    </div>
    {item.failure_reason && <p className="r10f-alert">{item.failure_reason}</p>}
    {item.location && <LocationLink location={item.location} onJump={onJump}/>}
    {item.assertion_status === 'failed' && <details className="r10f-disclosure">
      <summary>查看换行与空格</summary><div className="r10f-disclosure-body">
        <p>预期 <code>{JSON.stringify(item.expected_stdout)}</code></p>
        <p>实际 <code>{JSON.stringify(item.actual_stdout)}</code></p>
      </div>
    </details>}
  </div>
}

const statusLabel = {passed: '通过', failed: '失败', 'not-checked': '未检验'}

function RunOutput({result, files, active, onJump}: {result: RunResult; files: Files; active: boolean; onJump: Props['onJump']}) {
  const [selected, setSelected] = useState(result.selected_case ?? 0)
  const item = result.cases[selected]
  const totals = result.totals
  const runStatus = item?.run_status ?? result.run_status
  const syntax = item?.syntax_status ?? result.syntax_status
  const assertion = item?.assertion_status ?? result.assertion_status
  const failed = totals.failed > 0 || runStatus !== 'completed'
  return <div className="r10f-results" aria-label="实际运行结果">
    <div className="r10f-between"><h3>{totals.total ? '测试结果' : '运行结果'}</h3><span className="r10f-evidence">{result.execution_kind === 'browser-cpython' ? '浏览器 CPython 实跑' : '受限 Python 实跑'}</span></div>
    {totals.total ? <>
      <p className={'r10f-test-summary ' + (failed ? 'r10f-danger' : '')}>{totals.total} 个用例 · {totals.passed} 通过 · {totals.failed} 失败{totals.not_checked > 0 && ' · ' + totals.not_checked + ' 未检验'}</p>
      <div className="r10f-case-switch" aria-label="选择用例结果">{result.cases.map((c, i) =>
        <button type="button" key={i} aria-pressed={i === selected} onClick={() => setSelected(i)}>
          <span>{c.name}</span><small className={c.status === 'failed' ? 'r10f-danger' : ''}>{statusLabel[c.status]}</small>
        </button>)}</div>
    </> : <p className={'r10f-test-summary ' + (failed ? 'r10f-danger' : '')}>{runStatusText[runStatus]}</p>}
    <dl className="r10f-check-list">
      <div><dt>语法</dt><dd>{syntax === 'ok' ? '已解析' : syntax === 'error' ? '解析失败' : '未完成检查'}</dd></div>
      <div><dt>执行</dt><dd>{runStatusText[runStatus]}</dd></div>
      <div><dt>输出验证</dt><dd>{assertion === 'passed' ? '符合此用例预期' : assertion === 'failed' ? '与预期不符' : totals.total ? '未完成比对' : '未设预期，业务逻辑待验证'}</dd></div>
    </dl>
    {item ? <TestResult item={item} onJump={onJump}/> : <>
      <h4>标准输出</h4><div className="r10f-output"><ConsoleText value={result.stdout}/></div>
      {result.error && <div className="r10f-error-detail"><b>{result.error.type}</b><p>{result.error.message}</p>
        <LocationLink location={result.error} onJump={onJump}/></div>}
    </>}
    {(item?.stderr ?? result.stderr) && <><h4>标准错误</h4><ConsoleText value={item?.stderr ?? result.stderr ?? ''}/></>}
    <TraceViewer key={selected} frames={item?.trace ?? result.trace} truncated={item?.trace_truncated ?? result.trace_truncated}
      files={files} active={active} onJump={onJump}/>
    {result.evidence_saved === false && <p className="r10f-note">{result.evidence_error || '项目记录已变化。此结果仅用于本次草稿，重新运行可更新导师证据。'}</p>}
  </div>
}

function CaseEditor({cases, change}: {cases: DraftCase[]; change: (cases: DraftCase[]) => void}) {
  const [chosen, setChosen] = useState(cases.at(-1)?.id ?? '')
  const selected = cases.find(item => item.id === chosen) ?? cases.at(-1)
  function edit(patch: Partial<DraftCase>) {
    change(cases.map(item => item.id === selected?.id ? {...item, ...patch} : item))
  }
  function add() {
    const item = {id: crypto.randomUUID(), name: '用例 ' + (cases.length + 1), input: '', expected: null}
    change([...cases, item]); setChosen(item.id)
  }
  return <>
    <div className="r10f-between"><span className="r10f-note">{cases.length} / 12 个用例</span>
      <button type="button" className="r10f-link" disabled={cases.length >= 12} onClick={add}>＋ 添加用例</button></div>
    {selected && <div className="r10f-case-edit">
      <div className="r10f-between"><select aria-label="选择要编辑的用例" value={selected.id} onChange={e => setChosen(e.target.value)}>
        {cases.map((item, i) => <option value={item.id} key={item.id}>{i + 1}. {item.name}</option>)}</select>
        <button type="button" className="r10f-link" onClick={() => change(cases.filter(item => item.id !== selected.id))}>移除用例</button></div>
      <label className="r10f-field">用例名称<input maxLength={80} value={selected.name} onChange={e => edit({name: e.target.value})}/></label>
      <label className="r10f-field">用例输入<textarea rows={2} value={selected.input} spellCheck={false}
        onChange={e => edit({input: e.target.value})} placeholder="每行供一次 input() 读取"/></label>
      <label className="r10f-field">预期输出<textarea rows={2} value={selected.expected ?? ''} spellCheck={false}
        disabled={selected.expected === ''} onChange={e => edit({expected: e.target.value || null})} placeholder="填写题目约定的输出"/></label>
      <label className="r10f-check"><input type="checkbox" checked={selected.expected === ''} disabled={!!selected.expected}
        onChange={e => edit({expected: e.target.checked ? '' : null})}/>预期无输出</label>
    </div>}
    {!selected && <p className="r10f-note">添加一个输入及其预期输出，运行后可以逐项比对。</p>}
  </>
}

export function R10FeedbackRun({projectId, files, entry, draft, active, runRequest, change, onJump, onComplete}: Props) {
  const [result, setResult] = useState<{identity: string; serial: number; data: RunResult} | null>(null)
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [configOpen, setConfigOpen] = useState(true)
  const request = useRef<AbortController | null>(null)
  const serial = useRef(0)
  const identity = useMemo(() => JSON.stringify([projectId, entry, files, draft.mode,
    draft.mode === 'single' ? draft.input : draft.cases]), [projectId, entry, files, draft.mode, draft.input, draft.cases])
  const latest = useRef(identity); latest.current = identity
  const current = result?.identity === identity ? result : null
  const runSeen = useRef(runRequest)
  useEffect(() => {
    request.current?.abort(); setBusy(false); setError('')
    return () => {request.current?.abort()}
  }, [identity])
  useEffect(() => {setConfigOpen(true)}, [draft.mode, draft.cases.length])

  async function run() {
    if (!projectId) {setError('本地项目服务尚未连接，连接后可运行当前草稿。'); return}
    let body
    try { body = buildRunRequest(files, entry, draft.mode, draft.input, draft.cases) }
    catch (e) { setError((e as Error).message); setConfigOpen(true); return }
    request.current?.abort()
    const controller = new AbortController(); request.current = controller
    const sequence = ++serial.current
    setBusy(true); setError(''); setResult(null)
    try {
      let data = await post<RunResult>('/projects/' + projectId + '/runs', body, controller.signal)
      if (controller.signal.aborted || latest.current !== identity) return
      if (entry.endsWith('.py') && (data.run_status === 'unsupported' || data.cases.some(item => item.run_status === 'unsupported'))) {
        const {runFallback} = await import('./python-lab/fallback')
        data = await runFallback(projectId, body, data, controller.signal)
        if (controller.signal.aborted || latest.current !== identity) return
      }
      setResult({identity, serial: sequence, data}); setConfigOpen(false); onComplete(data)
    } catch (e) {
      if (!controller.signal.aborted && latest.current === identity) setError((e as Error).message)
    } finally {
      if (!controller.signal.aborted && latest.current === identity) setBusy(false)
    }
  }
  const runAction = useRef(run); runAction.current = run
  useEffect(() => {
    if (runRequest !== runSeen.current) {runSeen.current = runRequest; void runAction.current()}
  }, [runRequest])
  return <div className="r10f-pane r10f-run">
    <div className="r10f-between r10f-file-row"><span>运行入口</span><code>{entry}</code></div>
    <div className="r10f-run-actions">
      <div className="r10f-segment" aria-label="运行方式">
        <button type="button" aria-pressed={draft.mode === 'single'} onClick={() => change({mode: 'single'})}>单次运行</button>
        <button type="button" aria-pressed={draft.mode === 'tests'} onClick={() => change({mode: 'tests'})}>测试用例</button>
      </div>
      <button type="button" className="r10f-primary" onClick={() => void run()} disabled={busy || !projectId}>
        <Icon name="play"/>{busy ? '执行中' : draft.mode === 'single' ? '运行' : '运行测试'}</button>
    </div>
    {busy && <p role="status" className="r10f-note">正在执行当前项目快照…</p>}
    {error && <p className="r10f-alert" role="alert">{error}</p>}
    {!projectId && <p className="r10f-note">本地项目服务连接后即可运行。</p>}
    {result && !current && <p role="status" className="r10f-note">代码、入口或运行设置已变化，请重新运行以查看当前结果。</p>}
    {current && <RunOutput key={current.serial} result={current.data} files={files} active={active} onJump={onJump}/>}
    <div className="r10f-config">
      <button type="button" className="r10f-subhead" aria-expanded={configOpen} onClick={() => setConfigOpen(!configOpen)}>
        {draft.mode === 'single' ? '标准输入' : '编辑测试用例'}<span aria-hidden="true">{configOpen ? '−' : '＋'}</span>
      </button>
      {configOpen && (draft.mode === 'single' ? <>
        <textarea aria-label="标准输入" spellCheck={false} rows={3} value={draft.input} onChange={e => change({input: e.target.value})}
          placeholder="每行供一次 input() 读取"/>
        <p className="r10f-note">留空表示没有输入。单独输入一个换行可传入一行空文本。</p>
      </> : <CaseEditor cases={draft.cases} change={cases => change({cases})}/>)}
    </div>
    <details className="r10f-disclosure"><summary>执行与比较规则</summary><div className="r10f-disclosure-body">
      <p>先用受限解释器执行。遇到不支持的 Python 功能时，浏览器自动用隔离的 CPython 重跑同一入口、输入和全部用例。每个用例独立运行，最多执行 3 秒。</p>
      <p>预期与实际输出按字符比较。CRLF 会转为 LF，非空预期末行可省略 print 产生的一个换行。其余空白也参与比较。</p>
    </div></details>
    <R10PythonLab files={files} entry={entry} active={active} onLocate={onJump}/>
  </div>
}
