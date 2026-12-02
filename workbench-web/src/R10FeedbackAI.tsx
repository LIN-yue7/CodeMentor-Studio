import {useEffect, useMemo, useRef, useState} from 'react'
import {TeachingMarkdown} from './TeachingMarkdown'
import {ModelSettings,modelHeaders,type ModelChoice} from './StudioModelSettings'
import {get, post} from './api'
import {ToolCatalog} from './R10ProjectMap'
import {streamReview, type WorkflowEvent} from './review-stream'
import {applyReviewedPatches, requestFingerprint, undoReviewedPatch, type AppliedPatch} from './review-state'
import type {R10FeedbackProps} from './R10Feedback'
import type {CaseSuggestion, Files} from './R10FeedbackState'
import {mayApply, ReviewCard, toolNames, type ReviewResult} from './R10FeedbackReview'

type Props = R10FeedbackProps & {task: string; changeTask: (s: string) => void; runVersion: number; onSuggest: (item: CaseSuggestion) => void}
type Preview = {
  conversation?:Turn[]; buffer_hash: string; status?: string; reason?: string; request?: string
  snippets: {path: string; line: number; quote: string}[]
  focus?: {path: string; line: number; selection: string; entry: string}
  tool_scope?: {project_files: string[]}; knowledge?: {topic: string; note: string}[]
}
type Turn = {question:string;answer:string}
type Body = {files: Files; path: string; entry: string; revision: number; cursor_line: number; selection: string;
  coach_version: 'r10'; mode: 'collaborate'|'mentor'; conversation:Turn[]; request: string; use_tools: boolean}
type Prepared = {identity: string; body: Body; data: Preview}
type Result = {sourceKey: string; data: ReviewResult; focus: {path: string; line: number}}

function eventText({event, data}: WorkflowEvent) {
  const name = String(data.name || '')
  if (event === 'started') return '服务已接收项目快照'
  if (event === 'model-turn') return '模型请求 · 第 ' + data.turn + ' 轮'
  if (event === 'tool-start') return (toolNames[name] || name) + ' · 开始'
  if (event === 'tool-result') return (toolNames[name] || name) + ' · ' + (data.status === 'ok' ? '已返回' : String(data.status))
  if (event === 'cache-hit') return '已找到匹配本次请求的缓存'
  if (event === 'completed') return '服务已返回最终状态'
  return ''
}

function PreviewContents({data}: {data: Preview}) {
  return <details className="r10f-disclosure r10f-preview">
    <summary>审查发送内容 <span>{data.snippets.length} 行源码</span></summary>
    <div className="r10f-disclosure-body">
      {data.focus && <p>当前文件 <code>{data.focus.path} · L{data.focus.line}</code>，入口 <code>{data.focus.entry}</code></p>}
      {!!data.request && <><h4>任务与问题</h4><p className="r10f-prose">{data.request}</p></>}
      {!!data.focus?.selection && <><h4>编辑器选区</h4><pre className="r10f-source">{data.focus.selection}</pre></>}
      <h4>随请求发送的最近对话</h4>{data.conversation?.map((t,i)=><p key={i}>{t.question}<br/>{t.answer}</p>)}
      <h4>初始源码片段</h4><pre className="r10f-source r10f-preview-code">{data.snippets.map(s => s.path + ':' + s.line + '  ' + s.quote).join('\n')}</pre>
      {!!data.knowledge?.length && <><h4>随请求提供的本地知识</h4>{data.knowledge.map(v => <p key={v.topic}><b>{v.topic}</b>　{v.note}</p>)}</>}
      {!!data.tool_scope?.project_files.length && <><h4>工具可读取的项目文件</h4>
        <ul className="r10f-paths">{data.tool_scope.project_files.map(path => <li key={path}><code>{path}</code></li>)}</ul></>}
    </div>
  </details>
}

export function R10FeedbackAI({projectId, files, activePath, entry, revision, cursorLine, selection, task, changeTask,
  runVersion, onJump, onApplyFiles, onEdit, onSuggest, onPreviewPatch}: Props) {
  const [model,setModel] = useState<ModelChoice>({name:'',key:''})
  const [mode,setMode] = useState<Body['mode']>('collaborate')
  const [conversation,setConversation] = useState<Turn[]>([])
  const [question, setQuestion] = useState(''), [useTools, setUseTools] = useState(true)
  const [allowed, setAllowed] = useState(false), [privacy, setPrivacy] = useState<'loading' | 'ready' | 'error'>('loading')
  const [pendingConsent, setPendingConsent] = useState<boolean | null>(null)
  const [permissionError, setPermissionError] = useState(''), [readVersion, setReadVersion] = useState(0)
  const [automatic, setAutomatic] = useState(false), [queued, setQueued] = useState(false)
  const [busy, setBusy] = useState(false), [events, setEvents] = useState<string[]>([]), [error, setError] = useState('')
  const [streamText, setStreamText] = useState('')
  const [preview, setPreview] = useState<Prepared | null>(null), [result, setResult] = useState<Result | null>(null)
  const [applied, setApplied] = useState<AppliedPatch | null>(null)
  const paneRef = useRef<HTMLDivElement>(null)
  const controller = useRef<AbortController | null>(null), lastSent = useRef(0), attempted = useRef(new Set<string>())
  const selected = selection.slice(0, 500)
  const request = task.trim() && question.trim() ? '编程任务：' + task.trim() + '\n本次问题：' + question.trim() : (task.trim() || question.trim())
  const sourceKey = useMemo(() => requestFingerprint({projectId, files, entry, request, useTools, runVersion, mode, model:model.name}), [projectId, files, entry, request, useTools, runVersion, mode,model.name])
  const autoKey = JSON.stringify([sourceKey, activePath, selected])
  // Bind the stream to its source snapshot. Cursor navigation does not alter the request.
  const identity = sourceKey
  const current = useRef(identity); current.current = identity
  const latestAllowed = useRef(allowed); latestAllowed.current = allowed
  const prepared = preview?.identity === identity ? preview : null
  const accepted = result?.sourceKey === sourceKey ? result : null
  const oversize = [...request].length > 1000
  const mounted = useRef(true)
  useEffect(() => {
    if (result) paneRef.current?.closest('[role="tabpanel"]')?.scrollTo({top: 0})
  }, [result])
  useEffect(() => {mounted.current = true; return () => {mounted.current = false; controller.current?.abort()}}, [])
  useEffect(() => {
    if (!projectId) return
    let live = true
    setPrivacy('loading'); setPermissionError('')
    void get<{allow_external: boolean}>('/projects/' + projectId + '/privacy').then(r => {
      if (live) {setAllowed(r.allow_external); setPrivacy('ready')}
    }).catch((e: Error) => {if (live) {setPermissionError(e.message); setPrivacy('error')}})
    return () => {live = false}
  }, [projectId, readVersion])
  useEffect(() => {
    controller.current?.abort(); setBusy(false); setPreview(null); setEvents([]); setStreamText(''); setError('')
    return () => {controller.current?.abort()}
  }, [identity])

  function stop() {
    controller.current?.abort(); setBusy(false); setQueued(false); setAutomatic(false); setStreamText('')
  }
  async function consent(value: boolean) {
    if (!projectId || privacy !== 'ready') return
    stop(); setPrivacy('loading'); setPendingConsent(value); setPermissionError('')
    try {
      const data = await post<{allow_external: boolean}>('/projects/' + projectId + '/privacy', {allow_external: value})
      if (mounted.current) {latestAllowed.current = data.allow_external; setAllowed(data.allow_external); setPrivacy('ready')}
    } catch (e) {
      if (mounted.current) {setPermissionError((e as Error).message); setPrivacy('error')}
    } finally {if (mounted.current) setPendingConsent(null)}
  }

  async function perform(action: 'preview' | 'send' | 'auto' | 'direct', preset?:string) {
    if (!projectId || oversize || (action !== 'preview' && (!latestAllowed.current || privacy !== 'ready'))) return
    if (action === 'send' && !prepared) return
    const body: Body = action === 'send' && prepared ? prepared.body :
      {files, path: activePath, entry, revision, cursor_line: cursorLine, selection: selected, coach_version: 'r10', mode, conversation,
        request: preset ? [task.trim(),preset].filter(Boolean).join('\n') : request, use_tools: useTools}
    if ([...body.request].length>1000) {setError('问题与任务合计超过 1000 字。');return}
    controller.current?.abort()
    const operation = new AbortController(); controller.current = operation
    const valid = () => !operation.signal.aborted && mounted.current && current.current === identity
    const timer = window.setTimeout(() => {
      if (valid()) {operation.abort(); setBusy(false); setAutomatic(false); setError('本次请求等待超时，请检查本地服务或重新预览。')}
    }, action === 'preview' ? 18000 : 95000)
    setQueued(false); setBusy(true); setError(''); setEvents([]); setStreamText('')
    try {
      let info = prepared?.data
      if (action !== 'send') {
        info = await post<Preview>('/projects/' + projectId + '/review-preview', body, operation.signal)
        if (!valid()) return
        setPreview({identity, data: info, body})
      }
      if (action === 'preview') return
      if (!info || info.status === 'blocked' || !info.snippets.some(s => s.quote.trim())) {
        setAutomatic(false); return
      }
      if (!latestAllowed.current || !valid()) return
      lastSent.current = Date.now()
      attempted.current.add(autoKey)
      if (attempted.current.size > 40) attempted.current.delete(attempted.current.values().next().value!)
      const data = await streamReview<ReviewResult>(projectId, body, operation.signal, event => {
        if (!valid()) return
        if (event.event === 'teaching-preview' && typeof event.data.text === 'string') {
          setStreamText(event.data.text.slice(0, 1600)); return
        }
        const row = eventText(event)
        if (row) setEvents(v => [...v.slice(-19), row])
      }, modelHeaders(model))
      if (!valid()) return
      if (data.buffer_hash && data.buffer_hash !== info.buffer_hash) throw Error('模型结果与预览的代码版本不一致，请重新预览。')
      if(data.review && data.status==='accepted'){
        const answer=(data.review.explanation+'\n'+(data.review.hints?.[0] || '')).slice(0,1200)
        setConversation(previous=>[...previous.slice(-5),{question:body.request || '检查当前代码',answer}])
      }
      setResult({data, sourceKey, focus: {path: body.path, line: body.cursor_line}})
      if (data.status !== 'accepted') setAutomatic(false)
    } catch (e) {
      if (valid()) {setError((e as Error).message); setAutomatic(false)}
    } finally {clearTimeout(timer); if (valid()) {setBusy(false); setStreamText('')}}
  }
  const performRef = useRef(perform); performRef.current = perform
  useEffect(() => {
    if (!automatic || !allowed || privacy !== 'ready' || oversize || !files[activePath]?.trim() || attempted.current.has(autoKey)) {
      setQueued(false); return
    }
    setQueued(true)
    const wait = Math.max(2200, 30000 - (Date.now() - lastSent.current))
    const timer = window.setTimeout(() => {if (!attempted.current.has(autoKey)) void performRef.current('auto')}, wait)
    return () => {clearTimeout(timer)}
  }, [identity, automatic, allowed, privacy, oversize])

  function write(next: Files) {
    if (onApplyFiles) {onApplyFiles(next); return}
    const changed = Object.keys(next).filter(path => next[path] !== files[path])
    if (changed.length > 1) throw Error('当前编辑器无法一次应用多个文件的修改。')
    if (changed.length) onEdit(changed[0], next[changed[0]])
  }
  function apply() {
    if (!accepted || !mayApply(accepted.data) || !accepted.data.review?.patches) return
    try {
      const after = applyReviewedPatches(files, accepted.data.review.patches)
      write(after); setApplied({before: {...files}, after}); setResult(null); setError('')
    } catch (e) {setError((e as Error).message)}
  }
  function undo() {
    if (!applied) return
    try {write(undoReviewedPatch(files, applied)); setApplied(null); setError('')}
    catch (e) {setError((e as Error).message)}
  }
  const sendable = prepared && prepared.data.status !== 'blocked' && prepared.data.snippets.some(s => s.quote.trim())
  return <div className="r10f-pane r10f-ai" ref={paneRef}>
    <div className="r10f-between r10f-file-row"><span>项目上下文</span><code>{activePath} · L{cursorLine}</code></div>
    {(queued || busy) && <div className="r10f-between r10f-progress" role="status"><span>{queued ? '等待输入停顿或调用冷却' : events.at(-1) || '正在等待服务响应…'}</span>
      <button type="button" className="r10f-link" onClick={stop}>取消</button></div>}
    {busy && !!streamText && <div className="r10f-stream"><h4>讲解生成中</h4><TeachingMarkdown text={streamText}/>
      <span className="r10f-note">模型正在生成，引用和修改建议将在完成后核验。</span></div>}
    {error && <p className="r10f-alert" role="alert">{error}</p>}
    {applied && <div role="status" className="r10f-patch-notice"><p>修改已应用到编辑器草稿，运行测试可核对新行为。</p><button type="button" onClick={undo}>撤回上次 AI 修改</button></div>}
    {accepted && !busy && <ReviewCard result={accepted.data} task={request} focus={accepted.focus} onJump={onJump} onApply={apply} onPreviewPatch={onPreviewPatch}
      onSuggest={item => {try {onSuggest(item)} catch (e) {setError((e as Error).message)}}}/>}
    {events.length > 0 && <details className="r10f-disclosure"><summary>请求事件 <span>{events.length}</span></summary>
      <ol className="r10f-event-log">{events.map((text, i) => <li key={i}>{text}</li>)}</ol></details>}
    {conversation.length>0 && <details className="r10f-disclosure"><summary>最近对话（{conversation.length} 轮）</summary>
      {conversation.map((turn,i)=><section key={i}><h4>{turn.question}</h4><TeachingMarkdown text={turn.answer}/></section>)}</details>}
    <div>
    <h3>请 AI 一起检查</h3>
    <label className="r10f-field">本次问题<textarea rows={2} maxLength={900} value={question} onChange={e => setQuestion(e.target.value)}
      placeholder="例如：空列表会经由哪条调用路径触发异常？"/></label>
    <label>教学方式 <select value={mode} disabled={busy} onChange={e=>setMode(e.target.value as Body['mode'])}><option value="mentor">引导模式 · 先预测</option><option value="collaborate">协作模式 · 一起修改</option></select></label>
    <ModelSettings choice={model} update={v=>{stop();setModel(v)}}/>
    <div className="r10f-actions">
      <button type="button" className="r10f-primary" disabled={!allowed || busy || oversize || privacy!=='ready'} onClick={()=>void perform('direct')}>{conversation.length?'发送追问':'发送给 AI'}</button>
      {['解释报错','一步提示我','检查边界'].map(prompt=><button type="button" key={prompt} disabled={!allowed || busy || privacy!=='ready'} onClick={()=>void perform('direct',prompt)}>{prompt}</button>)}
    </div>
    <details className="r10f-disclosure"><summary>任务与模型工具 <span>{useTools ? '工具已开启' : '仅初始片段'}</span></summary><div className="r10f-disclosure-body">
      <label className="r10f-field">编程任务<textarea rows={2} maxLength={1000} value={task} onChange={e => changeTask(e.target.value)} placeholder="填写输入、输出及边界约定"/></label>
      <label className="r10f-check"><input type="checkbox" checked={useTools} onChange={e => {stop(); setUseTools(e.target.checked)}}/>允许使用项目工具</label>
      <ToolCatalog id={projectId}/>
      <p className="r10f-note">工具可补读项目源码、学习记录和匹配当前版本的运行结果，包括输入与输出，也可在受限解释器中尝试输入。每次最多 3 轮、6 次工具调用。</p>
    </div></details>
    {oversize && <p role="alert" className="r10f-alert">本次问题和任务合计超过 1000 个字符，请缩短后预览。</p>}
    <div className="r10f-permission">
      <label className="r10f-check"><input type="checkbox" checked={pendingConsent ?? allowed} disabled={!projectId || privacy !== 'ready'} onChange={e => void consent(e.target.checked)}/>
        允许向已配置的模型发送本项目上下文</label>
      {pendingConsent !== null && <p className="r10f-note" role="status">正在保存本项目权限…</p>}
      <p className="r10f-note">{useTools ? '发送范围包括初始片段、选区和问题。模型工具还可读取本项目的其他文件、学习记录及输入输出。' : '本次只发送预览中的源码、选区、问题与本地分析信息。'}在线调用可能产生费用。</p>
      {permissionError && <p className="r10f-alert" role="alert">{permissionError} <button type="button" onClick={() => setReadVersion(v => v + 1)}>重读权限</button></p>}
    </div>
    <button type="button" className={prepared ? 'r10f-link' : 'r10f-secondary'} disabled={!projectId || busy || oversize}
      onClick={() => void perform('preview')}>{prepared ? '重新预览' : '预览发送内容'}</button>
    {prepared && (prepared.data.status === 'blocked' ? <p role="alert" className="r10f-alert">{prepared.data.reason}</p> : <>
      {!sendable && <p className="r10f-note">当前片段为空，输入代码后可请求分析。</p>}
      <button type="button" className="r10f-primary" disabled={!sendable || !allowed || privacy !== 'ready' || busy} onClick={() => void perform('send')}>确认发送并请求 AI 指导</button>
      <PreviewContents data={prepared.data}/>
    </>)}
    {(prepared || automatic) && <details className="r10f-disclosure"><summary>连续 AI 指导 <span>{automatic ? '已开启' : '手动'}</span></summary>
      <div className="r10f-disclosure-body"><label className="r10f-check"><input type="checkbox" checked={automatic}
        disabled={!allowed || (!automatic && !sendable)} onChange={e => {if (e.target.checked) setAutomatic(true); else stop()}}/>
        本次打开期间，代码稳定后按上述范围自动发送</label><p className="r10f-note">每个新版本先在本地生成预览，再按已授权范围请求模型。两次请求至少间隔 30 秒。关闭或取消无法撤回已发送的数据。</p></div>
    </details>}
    </div>
  </div>
}
