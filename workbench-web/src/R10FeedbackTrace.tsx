import {useEffect, useState} from 'react'
import type {Files, SourceLocation, TraceFrame} from './R10FeedbackState'

export function LocationLink({location, onJump}: {
  location: SourceLocation; onJump: (path: string, line: number) => void
}) {
  return <button type="button" className="r10f-location" onClick={() => onJump(location.path, location.line)}
    title={'定位 ' + location.path + ' 第 ' + location.line + ' 行'}>
    <span>{location.path}</span><b>L{location.line}</b><span aria-hidden="true">↗</span>
  </button>
}

function shown(value: unknown): string { return JSON.stringify(value) ?? '—' }

function frameText(frame: TraceFrame) {
  switch (frame.event) {
    case 'assign': return (frame.variable || (frame.operation === 'append' ? '追加后' : '赋值')) + ' = ' + shown(frame.value)
    case 'loop': return (frame.variable || '循环变量') + ' = ' + shown(frame.value)
    case 'condition': return '条件为 ' + (frame.branch === 'true' || frame.branch === true ? 'True' : 'False')
    case 'subscript': return '下标 ' + shown(frame.index) + ' / 长度 ' + frame.length
      + (frame.valid === false ? ' · 下标无效' : ' → ' + shown(frame.value))
    case 'call-parameters': return (frame.function || '函数') + ' 接收参数 ' + shown(frame.values)
    case 'return-value': return (frame.function ? frame.function + ' ' : '') + '返回 ' + shown(frame.value)
    case 'input': return '读入 ' + shown(frame.value)
    case 'output': return '写出 ' + shown(frame.value)
    case 'error': return frame.message || '执行中断'
    default: return frame.event
  }
}

const eventLabels: Record<string, string> = {
  assign: '赋值', loop: '循环', condition: '分支判断', subscript: '索引访问',
  'call-parameters': '函数调用', 'return-value': '函数返回', input: '读取输入', output: '输出', error: '异常',
}

export function TraceViewer({frames, truncated, files, active, onJump}: {
  frames: TraceFrame[]; truncated: boolean; files: Files; active: boolean; onJump: (path: string, line: number) => void
}) {
  const [index, setIndex] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [follow, setFollow] = useState(false)
  const last = frames.length - 1
  const frame = frames[index]
  function show(next: number) {
    const i = Math.min(last, Math.max(0, next))
    setIndex(i)
    if (follow && frames[i]) onJump(frames[i].path, frames[i].line)
  }
  useEffect(() => {
    if (!active || !expanded || index >= last) { setPlaying(false); return }
    if (!playing) return
    const timer = window.setTimeout(() => show(index + 1), 850)
    return () => clearTimeout(timer)
  }, [index, last, active, expanded, playing, follow, onJump])
  if (!frame) return <p className="r10f-note">这次执行没有产生可显示的变量、分支或输入输出事件。</p>
  const source = files[frame.path]?.split('\n')[frame.line - 1]
  const previousStep = index > 0 ? frames[index - 1].step : undefined
  const skipped = frame.step && previousStep ? frame.step - previousStep - 1 : 0
  return <details className="r10f-disclosure r10f-trace" onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary>执行轨迹 <span>{frames.length} 帧</span></summary>
    <div className="r10f-disclosure-body">
      {truncated && <p className="r10f-note">记录达到上限，以下是保留的头尾事件。</p>}
      <div className="r10f-trace-tools">
        <button type="button" aria-label="上一帧" disabled={index === 0} onClick={() => {setPlaying(false); show(index - 1)}}>‹</button>
        <button type="button" disabled={last === 0} onClick={() => {
          if (!playing && index === last) show(0)
          setPlaying(!playing)
        }}>{playing ? '暂停' : '播放'}</button>
        <button type="button" aria-label="下一帧" disabled={index === last} onClick={() => {setPlaying(false); show(index + 1)}}>›</button>
        <output>{index + 1} / {frames.length}</output>
      </div>
      <input className="r10f-range" type="range" min={0} max={last} value={index} aria-label="选择执行帧"
        onChange={e => {setPlaying(false); show(Number(e.target.value))}}/>
      {skipped > 0 && <p className="r10f-note">与上一帧之间有 {skipped} 个未保留的事件。</p>}
      <div className="r10f-between"><span className={'r10f-status ' + (frame.event === 'error' ? 'r10f-danger' : '')}>
        {eventLabels[frame.event] || frame.event}</span><LocationLink location={frame} onJump={onJump}/></div>
      {source !== undefined && <pre className="r10f-source"><code>{source}</code></pre>}
      <p className="r10f-frame-value">{frameText(frame)}</p>
      {frame.locals && Object.keys(frame.locals).length > 0 && <dl className="r10f-vars">
        {Object.entries(frame.locals).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{shown(value)}</dd></div>)}
      </dl>}
      {frame.locals_truncated && <p className="r10f-note">该帧的局部变量超过记录上限。</p>}
      <label className="r10f-check"><input type="checkbox" checked={follow} onChange={e => setFollow(e.target.checked)}/>切换帧时定位代码行</label>
    </div>
  </details>
}
