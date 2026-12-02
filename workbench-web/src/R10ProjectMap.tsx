import {useEffect, useId, useState} from 'react'
import {get, post} from './api'
import type {Files, SourceLocation, RunResult, TraceFrame} from './R10FeedbackState'
import {LocationLink} from './R10FeedbackTrace'

type Edge = {name:string; source:SourceLocation & {symbol:string}; target:SourceLocation & {symbol:string}}
type Branch = SourceLocation & {kind:string; condition:string; body_line:number; else_line:number|null; following_line:number|null}
type Structure = {calls:Edge[]; branches:Branch[]; parse_errors:(SourceLocation & {message:string})[]; truncated:boolean}
export type MapProps = {projectId:string|null; files:Files; activePath:string; onJump:(path:string,line:number)=>void}

function NodeLink({at,label,x,y,onJump,hot}:{at:SourceLocation;label:string;x:number;y:number;onJump:MapProps['onJump'];hot?:boolean}) {
  return <g role="button" tabIndex={0} aria-label={label+' '+at.path+' 第 '+at.line+' 行'} className={'r11-graph-node'+(hot?' observed':'')}
    onClick={()=>onJump(at.path,at.line)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();onJump(at.path,at.line)}}}>
    <title>{label} · {at.path}:{at.line}</title>
    <rect x={x} y={y-13} width={156} height={26} rx={5}/>
    <text x={x+6} y={y+4}>{label.length>19?label.slice(0,18)+'…':label}</text></g>
}
function CallGraph({calls,trace,onJump}:{calls:Edge[];trace:TraceFrame[];onJump:MapProps['onJump']}) {
  const id=useId().replace(/:/g,'')
  const key=(n:Edge['source'])=>JSON.stringify([n.path,n.symbol])
  const nodes=new Map<string,Edge['source']>()
  for(const e of calls) {if(!nodes.has(key(e.source)))nodes.set(key(e.source),e.source);nodes.set(key(e.target),e.target)}
  const ordered=[...nodes.values()].sort((a,b)=>a.path.localeCompare(b.path)||a.line-b.line)
  const ypos=new Map<string,number>(), groups:{path:string;y:number}[]=[]
  let y=4,last=''
  for(const n of ordered){if(n.path!==last){groups.push({path:n.path,y:y+16});y+=26;last=n.path}y+=20;ypos.set(key(n),y);y+=16}
  const width=240+Math.min(16,calls.length)*5
  return <svg aria-label="项目内显式调用" viewBox={`0 0 ${width} ${y+10}`} className="r11-graph">
    <defs><marker id={id} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0 L8 4 L0 8z" fill="context-stroke"/></marker></defs>
    {groups.map(g=><text className="r11-file-label" key={g.path} x="4" y={g.y}>{g.path}</text>)}
    {calls.map((e,i)=>{
      const from=ypos.get(key(e.source))!,to=ypos.get(key(e.target))!,bend=178+(i%16)*5
      const observed=trace.some(t=>t.caller?.path===e.source.path&&t.caller.line===e.source.line&&t.path===e.target.path&&t.line===e.target.line)
      return <path key={i} className={'r11-edge'+(observed?' observed':'')} markerEnd={'url(#'+id+')'}
        d={`M161 ${from-5} H${bend} V${to+5} H162`} onClick={()=>onJump(e.source.path,e.source.line)}>
        <title>{e.source.path+':'+e.source.line+' → '+e.target.symbol}</title></path>
    })}
    {ordered.map(n=><NodeLink key={key(n)} x={5} y={ypos.get(key(n))!} at={n} onJump={onJump}
      hot={trace.some(t=>t.path===n.path&&t.line===n.line || t.caller?.path===n.path&&t.caller.line===n.line)}
      label={(n.symbol==='<module>'?'模块入口':n.symbol)+' · L'+n.line}/>)}
  </svg>
}
function BranchGraph({branch:b,onJump,trace}:{branch:Branch;onJump:MapProps['onJump'];trace:TraceFrame[]}) {
  const seen=(value:string)=>trace.some(t=>t.path===b.path&&t.line===b.line&&String(t.branch)===value)
  const other=b.else_line??b.following_line
  return <svg className="r11-graph" viewBox="0 0 332 94" aria-label={b.kind+' '+b.condition}>
    <path className={'r11-edge'+(seen('true')?' observed':'')} d="M166 29V47H81V62"/>
    <path className={'r11-edge'+(seen('false')?' observed':'')} d="M166 29V47H249V62"/>
    <NodeLink x={88} y={18} at={b} label={b.kind+' '+b.condition} onJump={onJump} hot={seen('true')||seen('false')}/>
    <NodeLink x={3} y={75} at={{path:b.path,line:b.body_line}} label={'成立 → L'+b.body_line} onJump={onJump} hot={seen('true')}/>
    {other?<NodeLink x={171} y={75} at={{path:b.path,line:other}} label={'否则 → L'+other} onJump={onJump} hot={seen('false')}/>:<text x="188" y="78">否则 · 离开分支</text>}</svg>
}
export function ProjectMap({projectId, files, activePath, onJump, branchesOnly=false,run,imageConditions}:MapProps & {branchesOnly?:boolean;run?:RunResult;imageConditions?:string[]}) {
  const failed=run?.cases.find(c=>c.error || c.status==='failed') ?? (run?.error?run:undefined)
  const trace=failed?.trace || []
  const [open,setOpen] = useState(false)
  const [data,setData] = useState<Structure|null>(null)
  const [error,setError] = useState('')
  useEffect(()=>{
    setData(null); setError('')
    if(!open || !projectId) return
    const controller = new AbortController()
    const idle = setTimeout(()=>{
      void post<Structure>('/projects/'+projectId+'/structure',{files,path:activePath},controller.signal)
        .then(result=>{if(!controller.signal.aborted)setData(result)})
        .catch((e:Error)=>{if(!controller.signal.aborted)setError(e.message)})
    },180)
    return ()=>{clearTimeout(idle);controller.abort()}
  },[open,projectId,files,activePath])
  const branches = data?.branches.filter(b=>b.path===activePath) || []
  return <details className="r10f-disclosure" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>{branchesOnly?'对照当前文件的控制流':'项目调用与分支图'}</summary>
    {open && <div className="r10f-disclosure-body r10-map">
      {error && <p role="alert">{error}</p>}
      {!error && !data && <p role="status">{projectId?'正在读取当前草稿的代码结构…':'连接项目服务后可查看代码结构。'}</p>}
      {data && <>
        <p className="r10f-note">Python AST 静态分析。点击位置可查看对应源码。</p>
        {failed && <p className="r10f-note">橙色标记本次失败运行中记录到的位置和调用。{failed.error && <LocationLink location={failed.error} onJump={onJump}/>}</p>}
        {!branchesOnly && (data.calls.length?<CallGraph calls={data.calls} trace={trace} onJump={onJump}/>:<p>当前可解析源码中未找到可定位的项目内显式函数调用。</p>)}
        {branches.length>0 && <h4>{activePath} 的分支</h4>}
        {branches.map(b=><div key={b.line+':'+b.kind}>
          {imageConditions?.includes(b.condition) && <span>与图中条件文字相同</span>}
          <BranchGraph branch={b} onJump={onJump} trace={trace}/></div>)}
        {branchesOnly && !branches.length && !data.parse_errors.some(e=>e.path===activePath) && <p>当前文件未找到显式 if 或 while。</p>}
        {data.parse_errors.map(e=><p key={e.path}><LocationLink location={e} onJump={onJump}/> {e.message}</p>)}
        {data.truncated && <p>本次图显示前 80 条调用和前 80 个分支。</p>}
      </>}
    </div>}
  </details>
}

type Tool = {name:string; description:string; schema:Record<string,unknown>}
export function ToolCatalog({id}:{id:string|null}) {
  const [open,setOpen]=useState(false), [tools,setTools]=useState<Tool[]>([]), [error,setError]=useState('')
  useEffect(()=>{
    if(!id || !open)return
    let current=true
    setError('')
    void get<{tools:Tool[]}>('/projects/'+id+'/tools').then(r=>{if(current)setTools(r.tools)})
      .catch((e:Error)=>{if(current)setError(e.message)})
    return ()=>{current=false}
  },[id,open])
  return <details className="r10f-disclosure" onToggle={e=>setOpen(e.currentTarget.open)}><summary>MCP 工具目录</summary>
    {open && <div className="r10f-disclosure-body">{error && <p role="alert">{error}</p>}
      {tools.map(t=><details key={t.name}><summary><code>{t.name}</code></summary><p>{t.description}</p>
        <pre className="r10f-source">{JSON.stringify(t.schema,null,2)}</pre></details>)}
      {!tools.length && !error && <p>{id?'正在向本机 MCP 服务读取工具列表…':'请先连接项目服务。'}</p>}
    </div>}</details>
}
