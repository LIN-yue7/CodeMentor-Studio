import {TeachingMarkdown} from './TeachingMarkdown'
import type {Patch} from './review-state'
import type {CaseSuggestion} from './R10FeedbackState'
import {LocationLink} from './R10FeedbackTrace'

type Citation = {path: string; line: number; quote: string}
type Teaching = {summary: string; root_cause: string; mechanism: string; example: string; alternatives: string[]; prevention: string; uncertainty: string}
type Observed = {entry: string; stdin: string[]; run_status: string; stdout: string; error?: {type?: string; message?: string} | null}
type Tool = {name: string; status: string; turn?: number; snippet_count?: number; observed?: Observed}
export type ReviewResult = {
  status: string; mode: string; model?: string; reason?: string; failure_kind?: string; buffer_hash?: string
  teaching_source?: string; workflow_mode?: string; tool_protocol?: string; cache_hit?: boolean; tool_trace?: Tool[]
  patch_check?: {status: string; reason: string; case_results?: {
    name: string; before: string; after: string; expected: string; actual: string
  }[]}
  review?: {teaching?: Teaching | null; explanation: string; hints: string[]; citations: Citation[]; patches?: Patch[];
    case_suggestions?: CaseSuggestion[]} | null
}
export const toolNames: Record<string, string> = {
  get_current_file: '读取源码', search_project: '检索项目', get_references: '查找引用',
  get_diagnostics: '读取本地诊断', get_learning_history: '读取项目学习记录',
  get_execution_result: '读取最近运行', try_input: '尝试一组输入',
  get_call_graph: '读取静态调用图', search_teaching_notes: '检索教学知识',
}
const failures: Record<string, string> = {
  disabled: '当前服务使用本地模式。启用模型后，可以为这个项目请求 AI 指导。',
  limited: '本次请求触达调用额度或并发限制。请稍后重试。',
  timeout: '模型在等待时间内没有完成本次分析。',
  failed: '这次模型回答未能完成或通过校验。',
  blocked: '检测到可能的敏感内容，发送已被阻止。',
  'tools-unsupported': '当前模型接口不支持工具调用。关闭“允许使用项目工具”后，可重新预览并请求单轮分析。',
  'invalid-citation': '模型引用的源码与本次快照不匹配，回答未被采纳。',
  'invalid-patch': '模型给出的原始行或修改位置与源码不符，修改建议未被采纳。',
  'provider-error': '模型服务未能返回可用响应。',
  truncated: '模型回答被截断，无法完成结构校验。',
}
const caseLabels: Record<string, string> = {passed:'通过', failed:'失败', 'not-checked':'未检验'}
const checks: Record<string, string> = {
  'confirmed-case-regression': '修改导致原先通过的用例未通过。',
  'confirmed-cases-incomplete': '部分已确认用例尚未通过。',
  'confirmed-cases-pass': '已确认的测试用例全部通过。',
  unsupported: '超出受限检查范围。', 'no-observed-output': '缺少可比较的运行输出。',
  'return-contract-unconfirmed': '新增返回值的业务约定有待确认。', 'missing-snapshot': '没有可核对的源码快照。',
  'preservation-unconfirmed': '未能确认候选修改保留已有行为。', 'accumulator-regression': '候选修改改变了已有累加结果。',
  'existing-branch-regression': '候选修改改变了已有分支的返回值。', 'reference-mismatch': '候选与已有调用表达的求和行为不符。',
  'new-runtime-error': '候选修改带来了新的运行错误。', 'candidate-syntax-error': '候选代码存在语法错误。',
  'editor-line-mismatch': '原始行与当前源码不匹配。', 'output-changed': '受限对照观察到输出变化，请核对任务预期。',
  'existing-runtime-error': '本次输入仍触发原有异常。', 'observed-error-removed': '原输入不再触发原异常，输出仍需与预期比对。',
  'same-observed-output': '本次输入产生相同输出。', 'sum-reference-samples': '受限求和样例的结果与参考行为一致。',
}

export function mayApply(result: ReviewResult) {
  return result.status === 'accepted' && !!result.review?.patches?.length
    && (result.patch_check?.status === 'sampled' || result.patch_check?.status === 'review-required')
}

export function ReviewCard({result, task, focus, onJump, onApply, onSuggest, onPreviewPatch}: {
  onPreviewPatch?: (patch:Patch)=>void
  result: ReviewResult; task: string; focus: {path: string; line: number}
  onJump: (path: string, line: number) => void; onApply: () => void; onSuggest: (item: CaseSuggestion) => void
}) {
  const review = result.review, teaching = review?.teaching
  const check = result.patch_check
  const source = result.mode === 'live' ? '在线模型' : result.mode === 'simulated' ? '模拟模型' : '本地模式'
  const modelText = result.model ? source + ' · ' + result.model : source
  const summary = teaching?.summary || review?.explanation
  return <article className="r10f-review" aria-label="项目分析结果">
    <div className="r10f-between"><span className="r10f-evidence">{modelText}{result.cache_hit && ' · 缓存'}</span>
      <LocationLink location={focus} onJump={onJump}/></div>
    {!review ? <><h3>本次分析状态</h3><p>{result.reason || failures[result.failure_kind ?? ''] || failures[result.status] || failures.failed}</p>
      {result.failure_kind && <p className="r10f-note">服务状态 <code>{result.failure_kind}</code></p>}</> : <>
      <h3>{result.teaching_source === 'local-static-rule' ? '本地规则讲解' : '模型建议'}</h3>
      <TeachingMarkdown text={summary || ''}/>
      {review.hints?.[0] && <><h4>可以先试这一步</h4><TeachingMarkdown text={review.hints[0]}/></>}
      <details className="r10f-disclosure"><summary>展开原理和其他建议</summary><div className="r10f-disclosure-body">
        {review.explanation !== summary && <TeachingMarkdown text={review.explanation}/>}
        {teaching && [['原因', teaching.root_cause], ['语言机制', teaching.mechanism], ['示例', teaching.example],
          ['怎样验证', teaching.prevention], ['待核实', teaching.uncertainty]].map(([label, text]) => text &&
          <div key={label}><h4>{label}</h4><TeachingMarkdown text={text}/></div>)}
        {teaching?.alternatives?.map((text, i) => <TeachingMarkdown key={i} text={text}/>)}
        {review.hints?.slice(1).map((text, i) => <TeachingMarkdown key={i} text={text}/>)}
      </div></details>
      {!!review.citations?.length && <details className="r10f-disclosure"><summary>逐行源码引用 <span>{review.citations.length}</span></summary>
        <div className="r10f-disclosure-body">{review.citations.map((cite, i) => <div className="r10f-citation" key={i}>
          <LocationLink location={cite} onJump={onJump}/><pre className="r10f-source"><code>{cite.quote}</code></pre></div>)}</div></details>}
       {check && <section aria-label="候选修改检查">
        <h4>候选修改检查</h4>
        <b className={check.reason === 'confirmed-cases-pass' ? 'r10f-pass-badge' : ''}>{checks[check.reason] || '请复核运行结果。'}</b>
        {Boolean(check.case_results?.length) && <table className="r10f-case-comparison">
          <caption>同一组用例修改前后对照</caption>
          <thead><tr><th>用例</th><th>修改前</th><th>修改后</th><th>预期 / 实际输出</th></tr></thead>
          <tbody>{check.case_results?.map((row,i)=><tr key={i}><th scope="row">{row.name}</th>
            <td>{caseLabels[row.before] ?? '未检验'}</td><td>{caseLabels[row.after] ?? '未检验'}</td>
            <td><code>{JSON.stringify(row.expected)} / {JSON.stringify(row.actual)}</code></td></tr>)}</tbody>
        </table>}
      </section>}
      {!!review.patches?.length && <details className="r10f-disclosure" open><summary>审阅修改差异 <span>{review.patches.length} 处</span></summary>
        <div className="r10f-disclosure-body">{review.patches.map((patch, i) => <div className="r10f-patch" key={i}>
          <LocationLink location={patch} onJump={onJump}/><p>{patch.reason}</p>
          {onPreviewPatch && <button type="button" onClick={()=>onPreviewPatch(patch)}>在编辑器中对比</button>}
          <pre className="r10f-removed"><code>{'− ' + patch.before}</code></pre><pre className="r10f-added"><code>{'+ ' + patch.after}</code></pre>
        </div>)}{mayApply(result) && <button type="button" className="r10f-primary" onClick={onApply}>批准并应用到草稿</button>}</div></details>}
      {!!task.trim() && !!review.case_suggestions?.length && <details className="r10f-disclosure" open><summary>建议的测试用例</summary>
        <div className="r10f-disclosure-body">{review.case_suggestions.map((item, i) => <div className="r10f-candidate" key={i}>
          <h4>{item.name}</h4><p>{item.reason}</p><code>输入 {JSON.stringify(item.stdin)}{' · '}预期 {JSON.stringify(item.expected_stdout)}</code>
          <button type="button" onClick={() => onSuggest(item)}>加入测试草稿</button></div>)}</div></details>}
    </>}
    {!!result.tool_trace?.length && <details className="r10f-disclosure"><summary>实际工具调用 <span>{result.tool_protocol === 'MCP' ? 'MCP · ' : ''}{result.tool_trace.length} 次</span></summary>
      <ol className="r10f-event-log">{result.tool_trace.map((tool, i) => <li key={i}>
        <b>{toolNames[tool.name] || tool.name}</b><small>{tool.status}</small>
        {tool.observed && <div><p>入口 <code>{tool.observed.entry}</code> · 输入 <code>{JSON.stringify(tool.observed.stdin)}</code></p>
          <p>实测输出 <code>{JSON.stringify(tool.observed.stdout)}</code></p>
          {tool.observed.error && <p>{tool.observed.error.type} · {tool.observed.error.message}</p>}
          <p className="r10f-note">工具试跑未设置预期输出。</p></div>}</li>)}</ol></details>}
  </article>
}
