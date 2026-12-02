import { useEffect, useRef, useState } from 'react'
import { post } from './api'

type Attempt = { choice: string; correct: boolean; correct_choice: string; reason: string }
type Question = { available: boolean; id?: string; label?: string; prompt?: string; code?: string; options?: {id:string;text:string}[]; first_attempt?: Attempt | null }
type Props = { projectId:string|null; files:Record<string,string>; path:string; entry:string }

export function R10Practice({projectId,files,path,entry}: Props) {
  const [open,setOpen] = useState(false)
  const [question,setQuestion] = useState<Question | null>(null)
  const [attempt,setAttempt] = useState<Attempt | null>(null)
  const [error,setError] = useState('')
  const [sending,setSending] = useState(false)
  const operation = useRef<AbortController | null>(null)
  const identity = JSON.stringify([projectId,path,files,entry])
  const current = useRef(identity)
  current.current = identity

  useEffect(() => {
    operation.current?.abort()
    setOpen(false); setQuestion(null); setAttempt(null); setError(''); setSending(false)
    return () => operation.current?.abort()
  },[identity])

  async function loadQuestion(variant = false) {
    if (open && !variant) { setOpen(false); return }
    if (!projectId) return
    setOpen(true)
    if (question && !variant) return
    const controller = new AbortController()
    operation.current?.abort(); operation.current = controller
    setError(''); setSending(true)
    try {
      const next = await post<Question>('/projects/'+projectId+(variant ? '/practice/variant' : '/practice'),{files,path,entry},controller.signal)
      if (!controller.signal.aborted && identity === current.current) {
        setQuestion(next); setAttempt(next.first_attempt ?? null)
      }
    } catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '暂时无法读取练习。') }
    finally { if (!controller.signal.aborted) setSending(false) }
  }

  async function submit(choice:string) {
    if (!question?.id || sending || attempt || !projectId) return
    const controller = new AbortController()
    operation.current?.abort(); operation.current = controller
    setError(''); setSending(true)
    try {
      const next = await post<Attempt>('/projects/'+projectId+'/practice/answer',
        {files,path,entry,question_id:question.id,choice},controller.signal)
      if (!controller.signal.aborted && identity === current.current) setAttempt(next)
    } catch { if (!controller.signal.aborted) setError('本次答案未确认，请重试。') }
    finally { if (!controller.signal.aborted) setSending(false) }
  }

  if (!projectId || !path.endsWith('.py') || !files[path]?.trim()) return null
  return <section className="r10-practice">
    <button type="button" onClick={() => void loadQuestion()} aria-expanded={open}>换一道题试试 <span aria-hidden="true">{open?'−':'+'}</span></button>
    {open && <div aria-live="polite">
      {question?.available && <><strong>{question.label}</strong><p>{question.prompt}</p>{question.code && <pre><code>{question.code}</code></pre>}
        <div role="group" aria-label="选择练习答案">{question.options?.map(option =>
          <button type="button" key={option.id} disabled={!!attempt || sending} onClick={()=>void submit(option.id)}>
            {option.text}{attempt?.choice===option.id?' · 你的答案':''}</button>)}</div>
        {!question.code && <button type="button" disabled={sending} onClick={()=>void loadQuestion(true)}>请 AI 针对这个误区出题</button>}{attempt && <p><strong>{attempt.correct?'本题答对。':'再看一下。'}</strong>{attempt.reason}</p>}</>}
      {question && !question.available && <p>当前文件还没有对应的变式题。</p>}
      {sending && <p>正在读取…</p>}{error && <p role="alert">{error}</p>}
    </div>}
  </section>
}

