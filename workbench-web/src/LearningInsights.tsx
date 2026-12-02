import {useEffect, useRef, useState} from 'react'
import {get} from './api'

type Axis = {label:string; positive:number; total:number}
type Report = {project:string; created:string; events:number; axes:Axis[]; errors:{label:string;count:number}[]}
function point(i:number,r:number) {
  const angle = i*Math.PI/3-Math.PI/2
  return [175+r*Math.cos(angle),120+r*Math.sin(angle)]
}
function Radar({axes}:{axes:Axis[]}) {
  return <svg viewBox="0 0 350 240" width="100%" role="img" aria-label="六维学习记录，各轴百分比见下表">
    {[.25,.5,.75,1].map(r=><polygon key={r} points={axes.map((_,i)=>point(i,r*83).join(',')).join(' ')} fill="none" stroke="currentColor" opacity=".22"/>)}
    {axes.map((a,i)=>{
      const [x,y]=point(i,83),[tx,ty]=point(i,108),[cx,cy]=point(i,83*a.positive/(a.total || 1))
      return <g key={a.label}><line x1="175" y1="120" x2={x} y2={y} stroke="currentColor" opacity=".25"/>
        <text x={tx} y={ty+4} textAnchor="middle" fontSize="12" fill="currentColor">{a.label}</text>
        {a.total>0 && <circle cx={cx} cy={cy} r="4" fill="#288965"/>}</g>
    })}
    {axes.map((a,i)=>{
      const next=(i+1)%axes.length,b=axes[next]
      if(!a.total||!b.total)return null
      const [x1,y1]=point(i,83*a.positive/a.total),[x2,y2]=point(next,83*b.positive/b.total)
      return <line key={i} {...{x1,y1,x2,y2}} stroke="#288965" strokeWidth="2"/>
    })}
  </svg>
}
export function LearningInsights({id}:{id:string|null}) {
  const [data,setData]=useState<Report|null>(null),[error,setError]=useState('')
  const ref=useRef<HTMLElement>(null)
  useEffect(()=>{
    let live=true
    setData(null);setError('')
    if(id)void get<Report>('/projects/'+id+'/insights').then(r=>{if(live)setData(r)}).catch(()=>{if(live)setError('读取学习记录失败。')})
    return ()=>{live=false}
  },[id])
  if(!id||!data)return <p role="status">{error||(!id?'连接当前项目后可查看学习记录。':'正在整理当前项目的学习记录…')}</p>
  function exportHtml(){
    if(!ref.current)return
    const blob=new Blob(['<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>学习诊断报告</title><style>body{max-width:680px;margin:2em auto;font:16px/1.6 sans-serif}td,th{padding:.4em}svg{max-width:420px}</style><body>',ref.current.outerHTML,'</body></html>'],{type:'text/html;charset=utf-8'})
    const url=URL.createObjectURL(blob),a=document.createElement('a')
    a.href=url;a.download='CodeMentor-学习报告.html';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000)
  }
  return <><article ref={ref}><h3>{data.project}</h3><p>最近 {data.events} 条项目记录 · {new Date(data.created).toLocaleDateString()}</p>
    <Radar axes={data.axes}/>
    <table><caption>学习表现与证据数</caption><tbody>{data.axes.map(a=><tr key={a.label}><th>{a.label}</th>
    <td>{a.total?Math.round(a.positive/a.total*100)+'%':'尚无记录'}</td><td>{a.positive} / {a.total}</td></tr>)}</tbody></table>
    <p>语法轴统计修复复查在语法事件中的占比。其余各轴分别统计已完成运行、通过用例和变式题首次答对的比例。空轴表示尚无观察。</p>
    <h4>易错概念</h4>{data.errors.length?<ul>{data.errors.map(e=><li key={e.label}>{e.label} · {e.count} 次</li>)}</ul>:<p>尚无已记录的误区。</p>}</article>
    <div className="r10-dialog-buttons"><button onClick={exportHtml}>导出 HTML</button><a href={'/api/projects/'+id+'/insights?word=true'} download>下载 Word 报告</a></div></>
}
