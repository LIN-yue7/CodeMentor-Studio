import {useEffect, useMemo, useRef, useState} from 'react'
import {get, post} from './api'
import {Icon} from './icons'
import {R10FeedbackAI} from './R10FeedbackAI'
import {R10FeedbackRun} from './R10FeedbackRun'
import type {Patch} from './review-state'
import {LocationLink} from './R10FeedbackTrace'
import {draftFromSuggestion, restorePractice, type CaseSuggestion, type Files, type PracticeDraft, type RunResult, type SourceLocation} from './R10FeedbackState'
import {R10Practice} from './R10Practice'
import {R10Vision} from './R10Vision'
import {ProjectMap} from './R10ProjectMap'
import './R10Feedback.css'

export type R10FeedbackProps = {
  projectId: string | null
  workspaceKey: string
  revision: number
  files: Files
  activePath: string
  entry: string
  cursorLine: number
  selection: string
  runRequest: number
  onJump: (path: string, line: number) => void
  onEdit: (path: string, content: string) => void
  onApplyFiles?: (files: Files) => void
  onPreviewPatch?: (patch:Patch)=>void
  onDiagnostic?: (path: string, line: number | null, message?:string) => void
}
type Issue = {
  title: string; location: SourceLocation; source: 'parser' | 'static' | 'execution'; summary: string
  principle: string; hint: string; verification: string; alternatives?: string[]; example?: string
}
type Coach = {issues: Issue[]; snapshot_hash: string; observations: string[]; relevant_paths: string[]; syntax_status: string; summary?: string}
type History = {items: {id: string; path: string; line?: number; created_at: string; message: string}[];
  summary?: {status: string; recommendations: string[]}}
type Tab = 'local' | 'run' | 'ai'
const tabs: {key: Tab; label: string}[] = [{key: 'local', label: '指导'}, {key: 'run', label: '运行与测试'}, {key: 'ai', label: '项目 AI'}]
const sources: Record<Issue['source'], string> = {parser: '解析器证据', static: '静态推断', execution: '实际执行'}

function Finding({issue, files, onJump}: {issue: Issue; files: Files; onJump: R10FeedbackProps['onJump']}) {
  const line = files[issue.location.path]?.split('\n')[issue.location.line - 1]
  return <article className="r10f-finding">
    <div className="r10f-between"><span className={'r10f-status ' + (issue.source === 'static' ? 'r10f-inference' : 'r10f-danger')}>{sources[issue.source]}</span>
      <LocationLink location={issue.location} onJump={onJump}/></div>
    <h3>{issue.title}</h3>
    {issue.source === 'parser' ? <p>{issue.principle}</p> : <p>{issue.summary}</p>}
    {line !== undefined && <pre className="r10f-source"><code>{line}</code></pre>}
    <h4>下一步</h4><p>{issue.hint}</p>
    <details className="r10f-disclosure"><summary>原理、示例与验证</summary><div className="r10f-disclosure-body">
      <h4>{issue.source === 'parser' ? '解析器原文' : '相关原理'}</h4><p>{issue.source === 'parser' ? issue.summary : issue.principle}</p>
      {issue.example && <><h4>修改示例</h4><pre className="r10f-source"><code>{issue.example}</code></pre></>}
      {issue.alternatives?.map(text => <p key={text}>{text}</p>)}
      <h4>如何验证</h4><p>{issue.verification}</p>
    </div></details>
  </article>
}

function LearningLog({id, version, onJump}: {id: string | null; version: string; onJump: R10FeedbackProps['onJump']}) {
  const [open, setOpen] = useState(false), [history, setHistory] = useState<History | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open || !id) return
    let live = true
    setError('')
    void get<History>('/projects/' + id + '/learning').then(data => {if (live) setHistory(data)})
      .catch((e: Error) => {if (live) {setHistory(null); setError(e.message)}})
    return () => {live = false}
  }, [id, open, version])
  return <details className="r10f-disclosure" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>项目学习记录</summary><div className="r10f-disclosure-body">
      {error && <p className="r10f-alert" role="alert">{error}</p>}
      {!error && !history && <p className="r10f-note">{id ? '正在读取本项目的记录…' : '等待本地项目服务连接。'}</p>}
      {history && !history.items.length && <p className="r10f-note">保存代码、完成运行或练习后，记录会出现在这里。</p>}
      {history?.summary?.status === 'observed-pattern' && history.summary.recommendations.map(item => <p key={item}>{item}</p>)}
      <ol className="r10f-history">{history?.items.slice(0, 10).map(item => <li key={item.id}>
        <div><time>{new Date(item.created_at).toLocaleString('zh-CN', {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'})}</time>
          {item.line ? <LocationLink location={{path: item.path, line: item.line}} onJump={onJump}/> : <code>{item.path}</code>}</div>
        <p>{item.message}</p></li>)}</ol>
    </div>
  </details>
}

function FeedbackWorkspace(props: R10FeedbackProps) {
  const {projectId, workspaceKey, revision, files, activePath, entry, cursorLine, selection, runRequest, onJump, onDiagnostic} = props
  const [tab, setTab] = useState<Tab>('local')
  const [draft, setDraft] = useState(() => restorePractice(workspaceKey))
  const [persistFailed, setPersistFailed] = useState(false)
  const [refresh, setRefresh] = useState(0), [runs, setRuns] = useState(0)
  const [report, setReport] = useState<{identity: string; data: Coach} | null>(null)
  const [error, setError] = useState<{identity: string; message: string} | null>(null)
  const [continuity, setContinuity] = useState('')
  const prior = useRef(new Map<string, {status: string; code: string; note: string}>())
  const tabRefs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({})
  const lastRunRequest = useRef(runRequest)
  const selected = selection.slice(0, 500)
  const identity = useMemo(() => JSON.stringify([projectId, files, activePath, entry, cursorLine, selected, draft.task, refresh, runs]),
    [projectId, files, activePath, entry, cursorLine, selected, draft.task, refresh, runs])
  const current = useRef(identity); current.current = identity
  const active = report?.identity === identity ? report.data : null
  const fault = error?.identity === identity ? error.message : ''
  const faultIssue = active?.issues.find(issue => issue.location.path === activePath && issue.source !== 'static')
  const marker = faultIssue?.location.line ?? null
  const [failedRun,setFailedRun]=useState<{source:string;result:RunResult}|null>(null)
  const mark = useRef(onDiagnostic); mark.current = onDiagnostic

  useEffect(() => {mark.current?.(activePath, marker, faultIssue?.summary)}, [activePath, marker,faultIssue?.summary])
  useEffect(() => {
    if (runRequest !== lastRunRequest.current) {lastRunRequest.current = runRequest; setTab('run')}
  }, [runRequest])
  useEffect(() => {
    try {localStorage.setItem('r10-practice:' + workspaceKey, JSON.stringify(draft)); setPersistFailed(false)}
    catch {setPersistFailed(true)}
  }, [workspaceKey, draft])
  useEffect(() => {
    if (!projectId || !Object.hasOwn(files, activePath)) return
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const data = await post<Coach>('/projects/' + projectId + '/coach/local',
          {files, path: activePath, entry, cursor_line: cursorLine, selection: selected, task: draft.task}, controller.signal)
        if (controller.signal.aborted || current.current !== identity) return
        const before = prior.current.get(activePath)
        const note = before?.code === files[activePath] ? before.note :
          before?.status === 'error' && data.syntax_status === 'ok'
            ? '上个版本的语法问题已通过复查，可以继续验证这次修改的运行结果。' : ''
        setContinuity(note)
        prior.current.set(activePath, {status: data.syntax_status, code: files[activePath], note})
        setReport({identity, data}); setError(null)
      } catch (e) {
        if (!controller.signal.aborted && current.current === identity) setError({identity, message: (e as Error).message})
      }
    }, 450)
    return () => {clearTimeout(timer); controller.abort()}
  }, [identity])
  function change(patch: Partial<PracticeDraft>) {setDraft(value => ({...value, ...patch}))}
  function addSuggested(item: CaseSuggestion) {
    if (draft.cases.length >= 12) throw Error('测试草稿已达到 12 个用例，请先移除一个用例。')
    change({mode: 'tests', cases: [...draft.cases, draftFromSuggestion(item)]}); setTab('run')
  }
  function completeRun(result: RunResult) {
    setRuns(n => n + 1)
    setFailedRun({source:JSON.stringify([files,entry]),result})
  }
  const empty = !files[activePath]?.trim()
  const primary = active?.issues[0]
  return <section className="r10f" aria-label="学习教练">
    <header className="r10f-header"><div className="r10f-heading"><span aria-hidden="true"><Icon name="book"/></span><h2>学习教练</h2></div>
      <span className="r10f-connection"><i className={projectId ? 'is-connected' : ''}/>{projectId ? '项目已连接' : '待连接'}</span></header>
    <nav className="r10f-tabs" role="tablist" aria-label="教练面板">
      {tabs.map(({key, label}, index) => <button type="button" key={key} ref={node => {tabRefs.current[key] = node}}
        role="tab" id={'r10f-tab-' + key} aria-controls={'r10f-panel-' + key} aria-selected={tab === key} tabIndex={tab === key ? 0 : -1}
        onClick={() => setTab(key)} onKeyDown={e => {
          let i = index
          if (e.key === 'ArrowRight') i = (i + 1) % tabs.length
          else if (e.key === 'ArrowLeft') i = (i + tabs.length - 1) % tabs.length
          else if (e.key === 'Home') i = 0
          else if (e.key === 'End') i = tabs.length - 1
          else return
          e.preventDefault(); setTab(tabs[i].key); tabRefs.current[tabs[i].key]?.focus()
        }}>{label}{key === 'local' && !!active?.issues.length && <small>{active.issues.length}</small>}</button>)}
    </nav>
    <div role="tabpanel" className="r10f-scroll" hidden={tab !== 'local'} id="r10f-panel-local" aria-labelledby="r10f-tab-local">
      <div className="r10f-pane">
        <div className="r10f-between r10f-file-row"><span>当前文件</span><code>{activePath} · L{cursorLine}</code></div>
        {fault ? <div className="r10f-alert" role="alert"><p>本地分析未完成。{fault}</p><button type="button" onClick={() => setRefresh(n => n + 1)}>重新检查</button></div>
          : !active ? <p role="status" className="r10f-note">{projectId ? '等待输入停顿后更新指导…' : '连接本地服务后，将自动检查当前草稿。'}</p>
          : primary ? <Finding issue={primary} files={files} onJump={onJump}/>
          : <div className="r10f-clear"><span className="r10f-status">{active.syntax_status === 'ok' ? '语法检查' : '文件检查'}</span>
            <h3>{empty ? '从第一行代码开始' : active.syntax_status === 'ok' ? '当前文件语法可解析' : '当前文件可继续编辑'}</h3>
            <p>{empty ? '直接在编辑器输入或粘贴代码，停顿片刻即可查看本地指导。'
              : active.syntax_status === 'ok' ? '可用一个具体输入运行程序，再用预期输出核对行为。' : active.summary || '当前文件没有可用的本地诊断。'}</p>
            {!empty && entry.endsWith('.py') && <button type="button" className="r10f-link" onClick={() => setTab('run')}>配置输入与测试 <span aria-hidden="true">↗</span></button>}
          </div>}
        {!empty && <ProjectMap {...props} run={failedRun?.source===JSON.stringify([files,entry])?failedRun.result:undefined}/>}
        {active && active.issues.length > 1 && <details className="r10f-disclosure"><summary>其他发现 <span>{active.issues.length - 1}</span></summary>
          {active.issues.slice(1).map((i, n) => <Finding key={n} issue={i} files={files} onJump={onJump}/>)}</details>}
        {active && (continuity || active.observations.length > 0) && <div className="r10f-observations"><h4>本次复查</h4>
          {continuity && <p>{continuity}</p>}{active.observations.map((s, i) => <p key={i}>{s}</p>)}</div>}
        {!!active?.relevant_paths.length && <details className="r10f-disclosure"><summary>关联源码 <span>{active.relevant_paths.length}</span></summary>
          <div className="r10f-disclosure-body">{active.relevant_paths.map(path => <LocationLink key={path} location={{path, line: 1}} onJump={onJump}/>)}</div></details>}
        <details className="r10f-disclosure"><summary>本次编程任务 <span>{draft.task ? '已填写' : '选填'}</span></summary>
          <div className="r10f-disclosure-body"><label className="r10f-field">期望程序做到什么？
            <textarea rows={3} maxLength={1000} value={draft.task} onChange={e => change({task: e.target.value})}
              placeholder="例如：0 是有效成绩，仅缺交时使用备用值。"/></label>
            <R10Vision {...props} onUse={task => change({task})} onCase={addSuggested}/></div></details>
        <R10Practice key={runs} entry={entry} projectId={projectId} files={files} path={activePath}/>
        <LearningLog id={projectId} version={revision + ':' + runs} onJump={onJump}/>
        {persistFailed && <p role="alert" className="r10f-alert">浏览器未能保存本地测试草稿和任务，请在离开前复制。</p>}
      </div>
    </div>
    <div role="tabpanel" className="r10f-scroll" hidden={tab !== 'run'} id="r10f-panel-run" aria-labelledby="r10f-tab-run">
      <R10FeedbackRun {...props} draft={draft} active={tab === 'run'} change={change} onComplete={completeRun}/>
    </div>
    <div role="tabpanel" className="r10f-scroll" hidden={tab !== 'ai'} id="r10f-panel-ai" aria-labelledby="r10f-tab-ai">
      <R10FeedbackAI key={projectId} {...props} task={draft.task} changeTask={task => change({task})}
        runVersion={runs} onSuggest={addSuggested}/>
    </div>
  </section>
}

export function R10Feedback(props: R10FeedbackProps) {
  return <FeedbackWorkspace key={props.workspaceKey} {...props}/>
}
