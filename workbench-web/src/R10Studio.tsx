import {LearningInsights} from './LearningInsights'
import {useEffect, useLayoutEffect, useRef, useState} from 'react'
import type {FormEvent, ReactNode} from 'react'
import type {Patch} from './review-state'
import Editor from './Editor'
import {R10Feedback} from './R10Feedback'
import {R10Explorer} from './R10Explorer'
import {FileGlyph, Glyph} from './R10Glyph'
import {addDraft, basename, closeFile, createPath, exportProject, importProject, importSources, needsSync, newDraft, removePath, renamePath, selectEntry, selectFile, supported, writeFile} from './r10-workspace'
import type {Draft, Files, ItemKind} from './r10-workspace'
import {loopback, readPreference, useR10Workspace, writePreference} from './useR10Workspace'
import './R10Studio.css'

type DialogName = 'insights'|'projects'|'createProject'|'renameProject'|'create'|'move'|'remove'|'import'|'export'|'example'|'keys'|'connect'
type Dialog = {name:DialogName; kind?:ItemKind; path?:string}
type Pane = 'files'|'code'|'feedback'
function DialogFrame({title, children, onClose}:{title:string;children:ReactNode;onClose:()=>void}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{
    const node = dialog.current
    if (node && !node.open) node.showModal()
    const field = node?.querySelector<HTMLInputElement>('input[type="text"]')
    if (field) {field.focus();field.select()}
    return ()=>node?.close()
  },[])
  return <dialog ref={dialog} className="r10-dialog" aria-labelledby="r10-dialog-title" onCancel={e=>{e.preventDefault();onClose()}}
    onClick={e=>{if(e.target===dialog.current){const r=e.currentTarget.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)onClose()}}}>
    <div className="r10-dialog-head"><h2 id="r10-dialog-title">{title}</h2><button className="r10-icon-button" aria-label="关闭对话框" onClick={onClose}><Glyph name="x"/></button></div>
    {children}
  </dialog>
}
function download(filename:string, text:string, mime:string) {
  const url = URL.createObjectURL(new Blob([text],{type:mime}))
  const anchor = document.createElement('a')
  anchor.href=url; anchor.download=filename; anchor.click()
  window.setTimeout(()=>URL.revokeObjectURL(url),2000)
}
const samples = [
  {name:'零分与默认值',subtitle:'跨文件调用 · 真假值与边界输入',file:'scores.py', files:{
    'main.py':'from scores import score_or_default\n\n# 合法成绩包含 0，只有缺失成绩才使用默认值 8。\nscore = int(input())\nprint(score_or_default(score))\n',
    'scores.py':'def score_or_default(score):\n    return score or 8\n',
  }},
  {name:'遍历一组温度',subtitle:'循环 · 列表索引与运行轨迹',file:'main.py', files:{
    'main.py':'temperatures = [18, 22, 25]\n\n# 逐个输出记录的温度。\nfor index in range(len(temperatures) + 1):\n    print(temperatures[index])\n',
  }},
]
const fileLanguages:Record<string,string> = {py:'Python',js:'JavaScript',ts:'TypeScript',html:'HTML',css:'CSS',json:'JSON',md:'Markdown',txt:'纯文本'}
export function R10Studio() {
  const ws = useR10Workspace()
  const p = ws.current
  const [theme,setTheme] = useState<'light'|'dark'>(()=>readPreference('codementor-r10.theme')==='dark'?'dark':'light')
  const [pane,setPane] = useState<Pane>('code')
  const [dialog,setDialog] = useState<Dialog|null>(null)
  const [value,setValue] = useState('')
  const [problem,setProblem] = useState('')
  const [loading,setLoading] = useState(false)
  const [position,setPosition] = useState({line:1,column:1})
  const [selection,setSelection] = useState('')
  const [mark,setMark] = useState<{path:string;line:number|null;message?:string}|null>(null)
  const [comparison,setComparison] = useState<{patch:Patch;source:string}|null>(null)
  const [jump,setJump] = useState({count:0,path:'',line:0})
  const [runRequest,setRunRequest] = useState(0)
  const [searchRequest,setSearchRequest] = useState(0)
  const [focusRequest,setFocusRequest] = useState(0)
  const [sidebar,setSidebar] = useState(true)
  const [inspector,setInspector] = useState(true)
  const queuedRun = useRef<string|null>(null)
  const previous = useRef(p.key)
  const code = p.files[p.active]
  const ext = p.active.split('.').pop() || 'txt'
  const language = fileLanguages[ext] || '纯文本'
  const dirty = needsSync(p)
  const confirm = (name:DialogName, kind?:ItemKind, path='') => {
    setDialog({name,kind,path});setValue(name==='renameProject'?p.name:name==='move'||name==='create'?path:'');setProblem('')
  }
  function close() { if (!loading) setDialog(null) }
  useLayoutEffect(()=>{
    if (previous.current===p.key) return
    previous.current=p.key
    queuedRun.current=null
    setComparison(null);setPosition({line:1,column:1});setSelection('');setMark(null);setJump({count:0,path:'',line:0});setPane('code')
  },[p.key])
  useEffect(()=>{
    document.title=p.name+' · CodeMentor Studio R11'
    document.documentElement.style.colorScheme=theme
  },[p.name,theme])
  useEffect(()=>{
    if (!ws.notice) return
    const timer=window.setTimeout(()=>ws.setNotice(''),8500)
    return ()=>window.clearTimeout(timer)
  },[ws.notice,ws.setNotice])
  function openFile(path:string,line?:number) {
    const exists=Object.hasOwn(p.files,path)
    if (!exists) return
    if (p.active!==path) {setMark(null);setSelection('')}
    ws.edit(p.key,project=>selectFile(project,path))
    setPane('code')
    setFocusRequest(n=>n+1)
    if (line) setJump(prev=>({count:prev.count+1,path,line}))
    else setJump(prev=>({...prev,path:'',line:0}))
  }
  function run() {
    setInspector(true);setPane('feedback')
    if (!p.entry) {ws.setNotice('请先新建或导入一个 Python 文件作为运行入口。');return}
    if (!ws.connected && !ws.serviceError && !ws.limit && ws.session!=='paused') {queuedRun.current=p.key;return}
    setRunRequest(n=>n+1)
  }
  useEffect(()=>{
    if (ws.connected && queuedRun.current===p.key) {queuedRun.current=null;setRunRequest(n=>n+1)}
  },[ws.connected,p.key])
  useEffect(()=>{
    function shortcuts(event:KeyboardEvent) {
      if (dialog || event.isComposing || (!event.ctrlKey&&!event.metaKey)) return
      if (event.key==='Enter') {event.preventDefault();event.stopPropagation();run()}
      if (event.key.toLowerCase()==='s') {event.preventDefault();event.stopPropagation();ws.retry();ws.setNotice('正在检查项目连接并保存最新草稿。')}
      if (event.shiftKey && event.key.toLowerCase()==='f') {
        event.preventDefault();event.stopPropagation();setPane('files');setSidebar(true)
        requestAnimationFrame(()=>document.querySelector<HTMLInputElement>('.r10-search input')?.focus())
      }
    }
    window.addEventListener('keydown',shortcuts,true)
    return ()=>window.removeEventListener('keydown',shortcuts,true)
  })
  function changeTheme() {
    const next=theme==='dark'?'light':'dark'
    setTheme(next);writePreference('codementor-r10.theme',next)
  }
  function add(project:Draft) {ws.commit(state=>addDraft(state,project));setDialog(null);setPane('code')}
  function submit(event:FormEvent) {
    event.preventDefault()
    if (!dialog) return
    try {
      const name=value.trim()
      if (dialog.name==='createProject'||dialog.name==='renameProject') {
        if (!name||name.length>80) throw Error('项目名称需要 1 至 80 个字符。')
        if (dialog.name==='createProject') add(newDraft(name))
        else ws.edit(p.key,project=>({...project,name}))
      } else if (dialog.kind) {
        const {kind,path=''}=dialog
        if (dialog.name==='create') {
          ws.edit(p.key,project=>createPath(project,name,kind))
          if (kind==='file') setPane('code')
        } else if (dialog.name==='move') ws.edit(p.key,project=>renamePath(project,path,name,kind))
        else if (dialog.name==='remove') ws.edit(p.key,project=>removePath(project,path,kind))
      }
      setDialog(null)
    } catch (error) {setProblem(error instanceof Error?error.message:'操作失败。')}
  }
  async function importFiles(list:FileList|null,isProject:boolean) {
    if (!list?.length) return
    const files=Array.from(list)
    setLoading(true);setProblem('')
    try {
      if (isProject) {
        if (files[0].size>900000) throw Error('项目 JSON 超过导入大小限制。')
        add(importProject(JSON.parse(await files[0].text()),files[0].name.replace(/\.json$/i,'')))
      } else {
        if (files.length>30 || files.reduce((sum,file)=>sum+file.size,0)>50000) throw Error('请每次选择最多 30 个文件，总大小不超过 50 KB。')
        const additions:Files=Object.create(null)
        for (const file of files) {
          if (Object.hasOwn(additions,file.name)) throw Error('所选文件有重复名称：'+file.name)
          additions[file.name]=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())
        }
        ws.edit(p.key,project=>importSources(project,additions))
        setDialog(null);setPane('code')
      }
    } catch (error) {setProblem(error instanceof SyntaxError?'JSON 格式错误，请检查所选文件。':error instanceof Error?error.message:'导入失败。')}
    finally {setLoading(false)}
  }
  function example(index:number) {
    const sample=samples[index]
    add(importProject({name:sample.name,files:sample.files,active:'main.py',tabs:Object.keys(sample.files),entry:'main.py'},sample.name))
  }
  const title = dialog ? ({
    insights:'学习洞察',projects:'项目切换',createProject:'新建项目',renameProject:'重命名项目',create:'新建'+(dialog.kind==='file'?'文件':'文件夹'),
    move:'重命名或移动',remove:'删除'+(dialog.kind==='file'?'文件':'文件夹'),import:'导入文件或项目',export:'导出',
    example:'练习示例',keys:'键盘快捷键',connect:'连接项目服务',
  }[dialog.name]) : ''
  const status = ws.diskFailed?'本地草稿未保存':ws.limit||ws.serviceError?'已保存本地草稿':ws.session==='paused'?'仅浏览器草稿':ws.syncing?'正在同步项目':dirty?'草稿已保存 · 待同步':'已同步至项目服务'
  const warning = ws.diskWarning || ws.limit || ws.serviceError
  const entryPaths = Object.keys(p.files).filter(path=>path.endsWith('.py'))
  const cursorLine=position.line
  const diagnostic=mark?.path===p.active?mark.line:null
  const currentLine=jump.path===p.active?jump.line:diagnostic
  return <div className="r10-studio" data-testid="studio-r10" data-theme={theme} data-pane={pane} data-sidebar={sidebar} data-inspector={inspector}>
    <a className="r10-skip" href="#r10-code">跳至代码编辑器</a>
    <header className="r10-global">
      <div className="r10-wordmark"><span className="r10-mark" aria-hidden="true"><svg viewBox="0 0 32 32" fill="none"><path d="m12.5 8-7 8 7 8m7-16 7 8-7 8M18 7l-4 18" stroke="currentColor" strokeWidth="2.7" strokeLinecap="round" strokeLinejoin="round"/></svg></span><strong>CodeMentor</strong><span>Studio</span></div>
      <span className="r10-brand-rule"/><span className="r10-descriptor">编程学习工作台</span>
      <div className="r10-global-right"><span className="r10-local"><i/>本地工作区</span>
        <button className="r10-icon-button r10-key-trigger" aria-label="键盘快捷键" title="键盘快捷键" onClick={()=>confirm('keys')}><Glyph name="key"/></button>
        <button className="r10-icon-button" aria-label="工作台主题" title={theme==='light'?'切换到深色主题':'切换到浅色主题'} onClick={changeTheme}><Glyph name={theme==='light'?'theme':'sun'}/></button>
      </div>
    </header>
    <section className="r10-toolbar" aria-label="项目工具栏">
      <div className="r10-project-title"><span className="r10-workspace-icon"><Glyph name="layers" size={23}/></span>
        <div className="r10-project-copy"><span className="r10-project-caption">当前项目</span><h1 aria-label={p.name}><button aria-label="切换项目" title="切换或新建项目" onClick={()=>confirm('projects')}>{p.name}<Glyph name="down" size={16}/></button></h1></div>
      </div>
      <div className="r10-run-tools"><label className="r10-entry"><span>运行入口</span><select aria-label="运行入口文件" value={p.entry} disabled={!entryPaths.length}
        onChange={event=>ws.edit(p.key,project=>selectEntry(project,event.target.value))}>{!entryPaths.length&&<option value="">暂无 Python 文件</option>}
        {entryPaths.map(path=><option key={path} value={path}>{path}</option>)}</select><Glyph name="down" size={12}/></label>
        <button className="r10-run" aria-label="运行入口" title="运行入口 (Ctrl + Enter)" onClick={run} disabled={!p.entry}><Glyph name="play" size={13}/>运行<kbd>Ctrl ↵</kbd></button>
      </div>
    </section>
    <nav className="r10-mobile-switch" aria-label="工作台面板">{([['files','项目文件','folder'],['code','编辑器','code'],['feedback','学习反馈','bulb']] as const).map(([id,label,icon])=><button key={id} aria-pressed={pane===id} onClick={()=>{setPane(id);if(id==='files')setSidebar(true);if(id==='feedback')setInspector(true)}}><Glyph name={icon} size={15}/>{label}</button>)}</nav>
    {(warning||ws.session==='paused')&&<div className="r10-warning" role="status"><span>{warning || '草稿已保存在当前浏览器。连接此站点的项目服务后，可运行代码并获取指导。'}</span>
      {ws.session==='paused'?<button onClick={()=>confirm('connect')}>查看连接设置</button>:ws.serviceError?<button onClick={ws.retry}>重新连接</button>:null}</div>}
    <div className="r10-layout">
      <R10Explorer key={p.key} project={p} onOpen={openFile} onAction={confirm} onImport={()=>confirm('import')} onExport={()=>confirm('export')} onExample={()=>confirm('example')}/>
      <main className="r10-code" id="r10-code" tabIndex={-1} aria-label="代码编辑区">
        <div className="r10-document-bar"><div className="r10-tabs" role="tablist" aria-label="打开的文件">
          {p.tabs.map(path=><div className="r10-tab-wrap" key={path} data-active={path===p.active}>
            <button role="tab" aria-selected={path===p.active} aria-label={path} title={path} onClick={()=>openFile(path)}><FileGlyph path={path}/><span>{basename(path)}</span></button>
            {p.tabs.length>1&&<button className="r10-close-tab" aria-label={'关闭 '+path} onClick={()=>ws.edit(p.key,project=>closeFile(project,path))}><Glyph name="x" size={12}/></button>}
          </div>)}</div>
          <button className="r10-icon-button" aria-label="编辑器查找替换" title="查找和替换 (Ctrl + F)" onClick={()=>setSearchRequest(n=>n+1)}><Glyph name="search" size={16}/></button>
        </div>
        <div className="r10-breadcrumb"><Glyph name="folder" size={14}/><span>{p.name}</span><Glyph name="right" size={11}/><strong>{p.active}</strong>
          <span className="r10-lang">{language}</span></div>
        <Editor key={p.key} documentKey={p.active} code={code} pythonMode={ext==='py'} theme={theme} autoFocus={!dialog} focusRequest={focusRequest}
          placeholderText={ext==='py'?'在这里输入 Python 代码…':'在这里输入文件内容…'} searchRequest={searchRequest} jump={jump.count}
          line={currentLine||null} diagnostic={!!diagnostic&&currentLine===diagnostic}
          issue={mark?.path===p.active ? mark : null}
          patch={comparison?.patch.path===p.active && comparison.source===JSON.stringify(p.files)?comparison.patch:null}
          onChange={text=>{setJump(prev=>prev.path?{...prev,path:'',line:0}:prev);ws.edit(p.key,project=>writeFile(project,p.active,text))}}
          onCursor={(line,column)=>setPosition(prev=>prev.line===line&&prev.column===column?prev:{line,column})} onSelection={setSelection}/>
        <div className="r10-editor-foot">{comparison?.patch.path===p.active && comparison.source===JSON.stringify(p.files) && <button onClick={()=>setComparison(null)}>关闭差异预览</button>}<span><Glyph name="code" size={14}/>{language}</span><span>行 {position.line}，列 {position.column}</span><span>UTF-8</span></div>
      </main>
      <div className="r10-inspector"><R10Feedback key={p.key} projectId={ws.connected} workspaceKey={p.key} revision={p.remote?.revision??0} files={p.files} activePath={p.active} entry={p.entry}
        cursorLine={cursorLine} selection={selection} runRequest={runRequest} onJump={openFile} onPreviewPatch={patch=>{openFile(patch.path,patch.line);setComparison({patch,source:JSON.stringify(p.files)})}}
        onDiagnostic={(path,line,message)=>setMark(prev=>prev?.path===path&&prev.line===line&&prev.message===message?prev:{path,line,message})}
        onEdit={(path,content)=>ws.edit(p.key,project=>writeFile(project,path,content))} onApplyFiles={files=>ws.edit(p.key,project=>({...project,files}))}/></div>
    </div>
    <footer className="r10-statusbar"><div className="r10-status-left"><button className="r10-status-control" aria-label="切换文件面板" title="切换文件面板" aria-pressed={sidebar} onClick={()=>setSidebar(v=>!v)}><Glyph name="split" size={15}/></button>
      <span className={'r10-sync'+(warning?' caution':'')} role="status"><Glyph name={ws.syncing?'clock':warning?'activity':'checkFile'} size={14}/>{status}</span>
      <span className="r10-count">{Object.keys(p.files).length} 个文件</span></div>
      <div className="r10-status-right"><button onClick={()=>confirm('insights')}>学习洞察</button><span className="r10-release">Studio R11</span>
        <button className="r10-status-control" aria-label="切换学习面板" title="切换学习面板" aria-pressed={inspector} onClick={()=>setInspector(v=>!v)}><Glyph name="split" size={15}/></button></div>
    </footer>
    {ws.notice&&<div className="r10-toast" role="status">{ws.notice}<button className="r10-icon-button" aria-label="关闭通知" onClick={()=>ws.setNotice('')}><Glyph name="x" size={14}/></button></div>}
    {dialog&&<DialogFrame key={dialog.name} title={title} onClose={close}>
      {dialog.name==='insights'&&<LearningInsights id={ws.connected}/>}
      {dialog.name==='projects'&&<><div className="r10-project-list">
        {ws.state.projects.map(project=><button key={project.key} aria-current={p.key===project.key?'true':undefined} onClick={()=>{ws.commit(s=>({...s,current:project.key}));setDialog(null)}}><Glyph name="layers" size={17}/><span>{project.name}<small>{Object.keys(project.files).length} 个文件</small></span>{p.key===project.key&&<Glyph name="check" size={16}/>}</button>)}
        {ws.catalog.filter(item=>!ws.state.projects.some(l=>l.key===item.id||l.remote?.id===item.id)).map(item=><button key={item.id} disabled={loading} onClick={async()=>{setLoading(true);try{await ws.openRemote(item.id);setDialog(null)}catch(e){setProblem(e instanceof Error?e.message:'项目读取失败。')}finally{setLoading(false)}}}><Glyph name="folder" size={17}/><span>{item.name}<small>项目服务</small></span></button>)}
      </div><div className="r10-dialog-buttons"><button onClick={()=>confirm('renameProject')}><Glyph name="edit" size={15}/>重命名当前项目</button><button className="r10-primary" onClick={()=>confirm('createProject')}><Glyph name="plus" size={15}/>新建项目</button></div></>}
      {['createProject','renameProject','create','move','remove'].includes(dialog.name)&&<form onSubmit={submit}>
        {dialog.name==='remove'?<p>将从当前项目删除 <strong>{dialog.path}</strong>{dialog.kind==='folder'?' 及其中的文件':''}。</p>:<label className="r10-field">
          {dialog.name.endsWith('Project')?'项目名称':dialog.kind==='file'?'文件路径':'文件夹路径'}
          <input type="text" value={value} maxLength={dialog.name.endsWith('Project')?80:160} required placeholder={dialog.name.endsWith('Project')?'例：数据结构练习':dialog.kind==='file'?'例如 src/helper.py':'例如 src/utils'} onChange={e=>setValue(e.target.value)}/></label>}
        <div className="r10-dialog-buttons"><button type="button" onClick={close}>取消</button><button className={dialog.name==='remove'?'r10-destructive':'r10-primary'} type="submit">{dialog.name==='remove'?'删除':dialog.name==='move'||dialog.name==='renameProject'?'保存':'创建'}</button></div></form>}
      {dialog.name==='import'&&<div className="r10-choices">
        <label><Glyph name="file"/><span><strong>导入源码文件</strong><small>添加到当前项目，支持多选</small></span><input aria-label="导入源码文件" type="file" accept={supported} multiple disabled={loading} onChange={e=>{void importFiles(e.target.files,false);e.target.value=''}}/></label>
        <label><Glyph name="layers"/><span><strong>导入项目 JSON</strong><small>作为一个独立项目打开</small></span><input aria-label="导入项目 JSON" type="file" accept=".json,application/json" disabled={loading} onChange={e=>{void importFiles(e.target.files,true);e.target.value=''}}/></label>
      </div>}
      {dialog.name==='export'&&<div className="r10-choices">
        <button onClick={()=>{download(p.name+'.json',JSON.stringify(exportProject(p),null,2),'application/json');close()}}><Glyph name="layers"/><span><strong>导出项目 JSON</strong><small>包含所有源文件、目录与运行入口</small></span><Glyph name="download" size={16}/></button>
        <button onClick={()=>{download(basename(p.active),code,'text/plain;charset=utf-8');close()}}><Glyph name="file"/><span><strong>导出当前源文件</strong><small>{p.active}</small></span><Glyph name="download" size={16}/></button></div>}
      {dialog.name==='example'&&<div className="r10-choices">{samples.map((s,i)=><button key={s.name} onClick={()=>example(i)}><Glyph name="book"/><span><strong>{s.name}</strong><small>{s.subtitle}</small></span><Glyph name="right" size={15}/></button>)}</div>}
      {dialog.name==='keys'&&<dl className="r10-shortcuts">{[['运行当前入口','Ctrl / ⌘ + Enter'],['编辑器查找与替换','Ctrl / ⌘ + F'],['搜索项目文件和代码','Ctrl / ⌘ + Shift + F'],['保存并重试同步','Ctrl / ⌘ + S'],['撤回代码修改','Ctrl / ⌘ + Z'],['重做代码修改','Ctrl / ⌘ + Shift + Z'],['离开代码输入区','Escape，然后 Tab']].map(([label,key])=><div key={label}><dt>{label}</dt><dd><kbd>{key}</kbd></dd></div>)}</dl>}
      {dialog.name==='connect'&&<><p>连接后，当前项目源码会发送到 <strong>{location.origin}</strong>，用于保存、运行和本地分析。调用外部模型还需在「项目 AI」内单独授权。</p><div className="r10-dialog-buttons"><button onClick={close}>保留浏览器草稿</button><button className="r10-primary" onClick={()=>{ws.enableService();close()}}>允许连接此站点</button></div></>}
      {problem&&<p className="r10-dialog-error" role="alert">{problem}</p>}
    </DialogFrame>}
  </div>
}
