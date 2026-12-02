import {useEffect, useRef, useState} from 'react'
import type {LabResult, Stage} from './python-lab/run'

type Props = {files: Record<string, string>; entry: string; active?: boolean;
  onLocate?: (path: string, line: number) => void}
const stages: Record<Stage, string> = {loading: '正在读取本机 Python 资源…',
  starting: '正在启动隔离解释器…', running: 'CPython 正在执行…'}
const events: Record<string, string> = {line: '即将执行', call: '进入函数', return: '返回', exception: '异常'}

export function R10PythonLab({files, entry, onLocate}: Props) {
  const [input, setInput] = useState('')
  const [phase, setPhase] = useState<Stage | null>(null)
  const [result, setResult] = useState<LabResult | null>(null)
  const [error, setError] = useState('')
  const [cursor, setCursor] = useState(0)
  const action = useRef<AbortController | null>(null)
  const identity = JSON.stringify([files, entry, input])
  const current = useRef(identity)
  current.current = identity
  useEffect(() => {
    action.current?.abort(); action.current = null
    setResult(null); setError(''); setPhase(null); setCursor(0)
    return () => {action.current?.abort()}
  }, [identity])
  async function run() {
    action.current?.abort()
    const controller = new AbortController()
    action.current = controller
    setResult(null); setError(''); setCursor(0); setPhase('loading')
    const lines = input ? input.replace(/\r\n?/g, '\n').split('\n') : []
    if (lines.at(-1) === '') lines.pop()
    try {
      const {runBrowserPython} = await import('./python-lab/run')
      const receipt = await runBrowserPython({files, entry, stdin: lines}, controller.signal, setPhase)
      if (!controller.signal.aborted && current.current === identity) {
        setResult(receipt)
        const exception = receipt.trace.findIndex(step => step.event === 'exception')
        setCursor(receipt.status === 'runtime-error' && exception >= 0 ? exception : 0)
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError((cause as Error).message)
    } finally {
      if (action.current === controller) setPhase(null)
    }
  }
  const step = result?.trace[cursor]
  return <details className="r10f-disclosure" data-testid="python-lab">
    <summary>浏览器 Python 实验室</summary>
    <div className="r10f-disclosure-body">
      <p className="r10f-note">用本机浏览器的 CPython 运行当前入口及项目文件。首次载入约 12 MB，程序最多执行 3 秒。</p>
      <label>实验室标准输入<textarea aria-label="实验室标准输入" rows={2} value={input}
        spellCheck={false} onChange={event => setInput(event.target.value)}/></label>
      <button type="button" className="r10f-primary" disabled={!!phase || !entry.endsWith('.py')}
        onClick={() => void run()}>用浏览器 Python 运行</button>
      {phase && <p role="status">{stages[phase]}</p>}
      {error && <p role="alert" className="r10f-alert">{error}</p>}
      {result && <div data-testid="python-lab-result" aria-live="polite">
        <h4>CPython {result.python} · {result.status === 'timeout' ? '已到 3 秒时限' :
          result.status === 'completed' ? '程序已结束' : '执行时出现异常'}</h4>
        {result.status === 'timeout' ? <p>工作线程已终止，本次未取得完整输出和轨迹。</p> : <>
          <p className="r10f-note">单次执行，未设置输出断言。</p>
          <h4>标准输出</h4><pre className="r10f-stdout">{result.stdout || '（无输出）'}</pre>
          {result.stderr && <><h4>标准错误</h4><pre className="r10f-stdout">{result.stderr}</pre></>}
          {result.error && <p className="r10f-alert">{result.error.type} · {result.error.message}
            {result.error.path && result.error.line && <button type="button" className="r10f-text"
              onClick={() => onLocate?.(result.error!.path!, result.error!.line!)}>
              {result.error.path}:{result.error.line}</button>}</p>}
          {step && <section aria-label="CPython 行级轨迹">
            <h4>真实执行轨迹</h4>
            <label>第 {cursor + 1} / {result.trace.length} 步 <input type="range" min={0}
              max={result.trace.length - 1} value={cursor} aria-label="CPython 执行步"
              onChange={event => setCursor(Number(event.target.value))}/></label>
            <div><button type="button" className="r10f-text" onClick={() => onLocate?.(step.path, step.line)}>
              {step.path}:{step.line}</button> · {events[step.event] ?? step.event} · {step.function}</div>
            <pre className="r10f-stdout">{JSON.stringify(step.locals, null, 2)}</pre>
            {result.trace_truncated && <p className="r10f-note">共记录到 {result.events} 个项目事件，显示开头和末尾的 96 步。</p>}
          </section>}
        </>}
      </div>}
    </div>
  </details>
}
export default R10PythonLab
