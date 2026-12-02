import { useEffect, useRef, useState } from 'react'
import {ModelSettings, modelHeaders, type ModelChoice} from './StudioModelSettings'
import {ProjectMap, type MapProps} from './R10ProjectMap'
import type {CaseSuggestion} from './R10FeedbackState'

type Kind = 'task' | 'flowchart'
type Reading = {locations?:{path:string;line:number}[];task:string; uncertain:string; model:string; samples?:Omit<CaseSuggestion,'reason'>[];
  decisions?:{condition:string; when_true:string; when_false:string}[]}

async function prepare(file:File) {
  if (!['image/png','image/jpeg','image/webp'].includes(file.type)) throw Error('请选择 PNG、JPEG 或 WebP 图片。')
  if (file.size > 8*1024*1024) throw Error('图片超过 8 MB，请裁切到题目或报错区域。')
  const bitmap=await createImageBitmap(file)
  try {
    const canvas=document.createElement('canvas')
    const scale=Math.min(1,1600/Math.max(bitmap.width,bitmap.height))
    for (let ratio=scale;ratio>=scale*0.38;ratio*=0.82) {
      canvas.width=Math.max(1,Math.round(bitmap.width*ratio))
      canvas.height=Math.max(1,Math.round(bitmap.height*ratio))
      const ctx=canvas.getContext('2d')
      if (!ctx) throw Error('浏览器无法生成截图预览。')
      ctx.fillStyle='#fff'
      ctx.fillRect(0,0,canvas.width,canvas.height)
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height)
      const url=canvas.toDataURL('image/jpeg',0.85)
      if (url.length<2*1024*1024-512) return url
    }
    throw Error('压缩后仍超过本次截图上限，请裁切题目区域。')
  } finally { bitmap.close() }
}

export function R10Vision({onUse,onCase,...map}:MapProps & {onUse:(s:string)=>void;onCase:(s:CaseSuggestion)=>void}) {
  const {projectId}=map
  const [model,setModel]=useState<ModelChoice>({name:'',key:''})
  const [kind,setKind]=useState<Kind>('task')
  const [image,setImage]=useState(''),[reading,setReading]=useState<Reading|null>(null)
  const [error,setError]=useState(''),[busy,setBusy]=useState(false)
  const controller=useRef<AbortController|null>(null),generation=useRef(0)
  useEffect(()=>{
    generation.current++;controller.current?.abort()
    setImage('');setReading(null);setBusy(false);setError('')
    return ()=>{generation.current++;controller.current?.abort()}
  },[projectId])
  async function pick(file:File) {
    const id=++generation.current
    controller.current?.abort();setBusy(false);setError('');setImage('');setReading(null)
    try { const url=await prepare(file);if(id===generation.current)setImage(url) }
    catch(e){if(id===generation.current)setError(String(e instanceof Error?e.message:e))}
  }
  async function read() {
    const req=new AbortController();controller.current=req;setError('');setBusy(true)
    try {
      const response=await fetch('/api/v2/multimodal/analyze?id='+projectId,{method:'POST',headers:{'Content-Type':'application/json',...modelHeaders(model)},body:JSON.stringify({png:image.split(',')[1],consent:true,kind}),signal:req.signal})
      const r=await response.json()
      if(!response.ok) throw Error(typeof r.detail==='string'?r.detail:'截图识读请求失败')
      if(!req.signal.aborted)setReading(r)
    } catch(e){if(!req.signal.aborted)setError(String(e instanceof Error?e.message:e))}
    finally{if(!req.signal.aborted)setBusy(false)}
  }
  return <details className="r10-vision" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();const f=e.dataTransfer.files[0];if(f)void pick(f)}}
    onPaste={e=>{const f=Array.from(e.clipboardData.files)[0];if(f){e.preventDefault();void pick(f)}}}><summary>从题目、报错或流程图填写</summary>
    <ModelSettings choice={model} update={setModel} vision/>
    <p tabIndex={0}>可将截图拖入此处，或点击此处后按 Ctrl+V 粘贴。</p>
    <label>图片内容 <select value={kind} disabled={busy} onChange={e=>{setKind(e.target.value as Kind);setReading(null);setError('')}}>
      <option value="task">题目或报错截图</option><option value="flowchart">算法流程图</option></select></label>
    <label>选择截图 <input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>{const f=e.target.files?.[0];if(f)void pick(f)}}/></label>
    {image && <><img src={image} alt="待识读的截图" style={{maxWidth:'100%',maxHeight:150}}/>
      <button type="button" disabled={!projectId||busy} onClick={()=>void read()}>{busy?'正在识读截图…':'仅发送此图给模型识读'}</button></>}
    {reading && <><p>{reading.model}{reading.uncertain?' · 待核对：'+reading.uncertain:''}</p>
      <textarea aria-label="核对截图识读结果" value={reading.task} onChange={e=>setReading({...reading,task:e.target.value})}/>
      {reading.decisions?.map((d,i)=><div className="r10-map-branch" key={i}><b>{d.condition}</b>
        <div>是 → {d.when_true || '图中去向待核对'}</div><div>否 → {d.when_false || '图中去向待核对'}</div></div>)}
      {reading.locations?.map((loc,i)=>{
        const normalized=loc.path.replaceAll('\\','/')
        const paths=Object.keys(map.files).filter(path=>(path===normalized||normalized.endsWith('/'+path)) && loc.line<=map.files[path].split('\n').length)
        return paths.length===1 ? <button key={i} onClick={()=>map.onJump(paths[0],loc.line)}>{paths[0]} · L{loc.line}</button> : <p key={i}>{loc.path} · L{loc.line}（未能唯一定位）</p>
      })}
      {reading.decisions && <ProjectMap {...map} branchesOnly imageConditions={reading.decisions.map(d=>d.condition)}/>}
      {reading.samples?.map((s,i)=><div className="r10-map-branch" key={i}><b>{s.name}</b>
        <p>输入 <code>{JSON.stringify(s.stdin)}</code> · 预期 <code>{JSON.stringify(s.expected_stdout)}</code></p>
        <button type="button" onClick={()=>{try{onCase({...s,reason:'来自已核对的题目截图'})}catch(e){setError((e as Error).message)}}}>将此样例加入测试草稿</button></div>)}
      <button type="button" disabled={!reading.task.trim()||reading.task.length>1000} onClick={()=>onUse(reading.task)}>确认作为本次任务</button>
      {reading.task.length>1000&&<p>任务最多 1000 字，请保留关键条件。</p>}</>}
    {error&&<p role="alert">{error}</p>}</details>
}

