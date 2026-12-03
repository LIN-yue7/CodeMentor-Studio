import {useEffect, useRef, useState} from 'react'
import {createRoot} from 'react-dom/client'
import type {LabResult,Stage} from './python-lab/run'
import {searchCards} from './reviewerKnowledge'
import './reviewer.css'

const repo='https://github.com/LIN-yue7/CodeMentor-Studio/tree/national-r11'
const source = {
  score: {label:'零分与缺失值', problem:'合法成绩为 0 时，应该保留 0。先运行示例，再修改判断并复查。', code:"score = int(input())\nprint(score or 8)\n", input:'0', expected:'0'},
  loop: {label:'循环与下标', problem:'程序应依次读出三次温度。检查异常发生时的下标和已有输出。', code:'values = [16, 18, 21]\nfor i in range(len(values) + 1):\n    print(values[i])\n', input:'', expected:'16\n18\n21'},
  json: {label:'标准库与字典', problem:'读取一条 JSON 记录，对其中的 value 加一。可以修改输入并预测结果。',code:"import json\nrecord = json.loads(input())\nprint(record['value'] + 1)\n",input:'{"value":4}',expected:'5'},
}
type ID = keyof typeof source
type Receipt = {review:{explanation:string}; batch:string; case:string; status:string}
type Vision = {batch:string;case:string;reading:{model:string;task:string;decisions?:{condition:string;when_true:string;when_false:string}[]}}
type Evidence = { review:Receipt[];vision:Vision[] }
const phaseLabels:Record<Stage,string>={loading:'加载 Python 运行资源…',starting:'启动隔离解释器…',running:'程序运行中…'}
function App(){
  const [id,setId]=useState<ID>('score')
  const [code,setCode]=useState(source.score.code),[input,setInput]=useState('0'),[expected,setExpected]=useState('0')
  const [phase,setPhase]=useState(''),[err,setErr]=useState(''),[result,setResult]=useState<LabResult|null>(null)
  const [evidence,setEvidence]=useState<Evidence|null>(null),[evidenceError,setEvidenceError]=useState('')
  const [question,setQuestion]=useState('')
  const [hits,setHits]=useState<ReturnType<typeof searchCards>|null>(null)
  const task=useRef<AbortController|null>(null)
  useEffect(()=>{const ctrl=new AbortController();fetch('./evidence/studio-r10/r11-acceptance.json',{signal:ctrl.signal})
    .then(r=>{if(!r.ok)throw Error();return r.json()}).then(setEvidence).catch(()=>{if(!ctrl.signal.aborted)setEvidenceError('无法载入模型回执。')})
    return ()=>{ctrl.abort();task.current?.abort()}},[])
  function reset(){setHits(null);task.current?.abort();setPhase('');setResult(null);setErr('')}
  function choose(next:ID){reset();setId(next);setCode(source[next].code);setInput(source[next].input);setExpected(source[next].expected)}
  async function run(){
    reset();const ctrl=new AbortController();task.current=ctrl;setPhase(phaseLabels.loading)
    try{const {runBrowserPython}=await import('./python-lab/run')
      const lines=input.replace(/\r\n?/g,'\n').split('\n');if(lines.at(-1)==='')lines.pop()
      const receipt=await runBrowserPython({files:{'main.py':code},entry:'main.py',stdin:lines},ctrl.signal,s=>setPhase(phaseLabels[s]))
      if(!ctrl.signal.aborted)setResult(receipt)
    }catch(e){if(!ctrl.signal.aborted)setErr(e instanceof Error?e.message:'本次运行失败。')}
    finally{if(!ctrl.signal.aborted)setPhase('')}
  }
  const equal=result && (result.stdout===expected || (expected!=='' && result.stdout===expected+'\n'))
  const advice=evidence?.review.find(row=>row.case==='last-cell' && row.batch==='candidate-recheck' && row.status==='accepted')
  const vision=evidence?.vision.find(row=>row.case==='branch-diagram'&&row.batch==='vision-recheck')?.reading
  return <><header><div className="bar"><strong>CodeMentor Studio</strong><a href={repo}>查看国赛源码 ↗</a></div></header><main>
    <h1>编程学习工作台</h1><p className="intro">在浏览器里运行 Python，用一个能复现的输入检查自己的判断。</p>
    <nav aria-label="选择示例">{(Object.keys(source) as ID[]).map(k=><button key={k} aria-pressed={id===k} onClick={()=>choose(k)}>{source[k].label}</button>)}</nav>
    <div className="workspace"><section className="editor"><div className="line"><h2>main.py</h2><span>Python</span></div><p>{source[id].problem}</p>
      <label className="sr" htmlFor="code">Python 源码</label><textarea id="code" spellCheck={false} value={code} onChange={e=>{reset();setCode(e.target.value)}}/>
      <div className="buttons"><button className="run" disabled={!!phase} onClick={()=>void run()}>运行并核对输出</button><button onClick={()=>choose(id)}>还原示例</button></div>
    </section><section className="test"><h2>输入与预期</h2><label>标准输入<textarea value={input} onChange={e=>{reset();setInput(e.target.value)}}/></label>
      <label>预期输出<textarea value={expected} onChange={e=>{reset();setExpected(e.target.value)}}/></label>
      <div aria-live="polite">{phase&&<p>{phase}</p>}{err&&<p className="bad">{err}</p>}{result&&<><h3 className={result.status==='completed'&&equal?'good':'bad'}>{result.status==='timeout'?'运行超时':result.status==='runtime-error'?'出现运行异常':equal?'用例通过':'输出与预期不同'}</h3><span>实际输出 · CPython {result.python}</span><pre>{result.stdout||'（无输出）'}</pre>{result.error&&<p>{result.error.type} · {result.error.path} 第 {result.error.line} 行</p>}</>}</div>
    </section></div><section className="records lookup"><h2>查一次当前代码的知识依据</h2><p>从 160 张 Python 误区卡中按 BM25 检索。当前源码、你的问题和本次运行的异常类型都会参与排序。</p>
      <form onSubmit={e=>{e.preventDefault();setHits(searchCards(code,question,result?.error?.type??''))}}><label htmlFor="ask">遇到了什么问题？</label><div className="lookuprow"><input id="ask" value={question} onChange={e=>{setQuestion(e.target.value);setHits(null)}} placeholder="例如：为什么最后一次取下标会越界？"/><button type="submit">检索教学卡</button></div></form>
      {hits && <div aria-live="polite">{hits.length===0?<p>未找到匹配卡片，可补充一个概念或异常名称。</p>:hits.map(card=><article key={card.id}><h3>{card.topic}</h3><p>{card.note}</p><code>{card.example}</code>　<a href={card.source}>Python 文档 ↗</a></article>)}</div>}</section><section className="records"><h2>AI 怎样解释运行证据</h2><p>以下为固定评测样例的真实模型回执。上方运行使用你刚编辑的代码。完整工作台支持对当前代码实时追问。</p>
      {evidenceError&&<p>{evidenceError}</p>}<div className="cards"><article><h3>DeepSeek · 下标反例</h3><p>{advice?.review.explanation}</p></article><article><h3>千问 · 识读流程图</h3><p>{vision?.task}</p>{vision?.decisions?.map((x,i)=><p key={i}><b>{x.condition}</b>　真分支 {x.when_true}　假分支 {x.when_false}</p>)}</article></div>
      <a href="./evidence/studio-r10/r11-acceptance.json">查看逐题评测记录 ↗</a></section><footer>商丘师范学院 TU0　·　第九届传智杯 AI WEB 网页开发挑战赛</footer>
    </main></>
}
createRoot(document.getElementById('root')!).render(<App/>)
