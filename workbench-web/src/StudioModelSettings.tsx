export type ModelChoice={name:string; key:string}
export function modelHeaders(choice:ModelChoice):Record<string,string>{
  return choice.name ? {'X-Studio-Model':choice.name,'X-Studio-Key':choice.key} : {}
}
export function ModelSettings({choice,update,vision=false}:{choice:ModelChoice;update:(v:ModelChoice)=>void;vision?:boolean}){
  const names=vision?['qwen3-vl-plus','glm-4v-flash','qwen-vl-plus','gpt-4o-mini']:['deepseek-flash','qwen-plus','gpt-4o-mini']
  return <details className="r10f-disclosure"><summary>{vision?'视觉模型设置':'对话模型设置'}</summary>
    <label>服务模型 <select value={choice.name} onChange={e=>update({name:e.target.value,key:''})}>
      <option value="">使用服务端模型</option>{names.map(n=><option key={n}>{n}</option>)}</select></label>
    {choice.name && <label>API Key <input type="password" autoComplete="off" value={choice.key} onChange={e=>update({...choice,key:e.target.value})}/></label>}
    <p>密钥仅用于本次打开的面板。在线请求按所选服务商计费。</p>
  </details>
}
