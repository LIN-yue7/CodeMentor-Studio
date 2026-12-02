import {useState} from 'react'
import {basename, parentPath, searchProject} from './r10-workspace'
import type {Draft, ItemKind} from './r10-workspace'
import {FileGlyph, Glyph} from './R10Glyph'
type Props = {
  project:Draft; onOpen:(path:string,line?:number)=>void
  onAction:(action:'create'|'move'|'remove',kind:ItemKind,path:string)=>void
  onImport:()=>void; onExport:()=>void; onExample:()=>void
}
export function R10Explorer({project:p,onOpen,onAction,onImport,onExport,onExample}:Props) {
  const [query,setQuery] = useState('')
  const [folded,setFolded] = useState<string[]>([])
  const [menu,setMenu] = useState<{path:string;kind:ItemKind}|null>(null)
  const paths = Object.keys(p.files)
  const results = searchProject(p,query)
  function rows(parent:string, depth:number): React.ReactNode {
    const children = [
      ...p.folders.filter(path => parentPath(path)===parent).map(path=>({path,kind:'folder' as const})),
      ...paths.filter(path => parentPath(path)===parent).sort((a,b)=>a.localeCompare(b)).map(path=>({path,kind:'file' as const})),
    ]
    return children.map(({path,kind}) => {
      const folder = kind==='folder'
      const collapsed = folded.includes(path)
      return <div key={path}>
        <div className={'r10-tree-item' + (p.active===path?' selected':'')} style={{paddingLeft:8+depth*13}} onContextMenu={event=>{event.preventDefault();setMenu({path,kind})}}>
          <button className="r10-tree-name" aria-label={(folder?'文件夹 ':'打开 ')+path} aria-expanded={folder?!collapsed:undefined} aria-current={p.active===path?'page':undefined}
            onClick={()=>{setMenu(null);if(folder) setFolded(items => collapsed?items.filter(x=>x!==path):[...items,path]);else onOpen(path)}}>
            {folder?<><Glyph name={collapsed?'right':'down'} size={12}/><Glyph name="folder" size={16}/></>:<FileGlyph path={path}/>}
            <span>{basename(path)}</span>
          </button>
          <button title={'管理 '+path} aria-label={'管理 '+path} className="r10-tree-more" aria-expanded={menu?.path===path}
            onClick={()=>setMenu(menu?.path===path?null:{path,kind})}><Glyph name="more" size={15}/></button>
        </div>
        {menu?.path===path&&<div className="r10-tree-actions" aria-label={'操作 '+path}>
          {folder&&<button onClick={()=>{setMenu(null);onAction('create','file',path+'/')}}>在此新建文件</button>}
          <button onClick={()=>{setMenu(null);onAction('move',kind,path)}}>重命名或移动</button>
          <button onClick={()=>{setMenu(null);onAction('remove',kind,path)}}>删除{folder?'文件夹':'文件'}</button>
        </div>}
        {folder&&!collapsed&&rows(path,depth+1)}
      </div>
    })
  }
  return <aside className="r10-explorer" aria-label="项目资源管理器">
    <div className="r10-pane-heading"><h2>项目文件</h2><div className="r10-compact-actions">
      <button className="r10-icon-button" title="新建文件" aria-label="新建文件" onClick={()=>{setQuery('');onAction('create','file','')}}><Glyph name="newFile" size={17}/></button>
      <button className="r10-icon-button" title="新建文件夹" aria-label="新建文件夹" onClick={()=>{setQuery('');onAction('create','folder','')}}><Glyph name="folderPlus" size={17}/></button>
    </div></div>
    <div className="r10-search"><Glyph name="search" size={15}/><input aria-label="搜索项目代码" placeholder="搜索文件或代码" value={query} onChange={e=>setQuery(e.target.value)}/>
      {query&&<button className="r10-icon-button" aria-label="清除搜索" onClick={()=>setQuery('')}><Glyph name="x" size={13}/></button>}</div>
    <div className="r10-explorer-scroll">
      {query.trim()?<div className="r10-search-results">
        <p>{results.length===100?'前 100 条匹配':results.length+' 条匹配'}</p>
        {results.map(item=><button key={item.path+':'+item.line} title={item.text} onClick={()=>onOpen(item.path,item.line)}>
          <strong>{item.path}<span>:{item.line}</span></strong><small>{item.text}</small></button>)}
      </div>:<nav className="r10-tree" aria-label="项目文件树">{rows('',0)}</nav>}
    </div>
    <div className="r10-explorer-base">
      <button className="r10-example" onClick={onExample}><Glyph name="book" size={16}/>打开练习示例<Glyph name="right" size={13}/></button>
      <div className="r10-io"><button onClick={onImport}><Glyph name="upload" size={15}/>导入</button><button onClick={onExport}><Glyph name="download" size={15}/>导出</button></div>
    </div>
  </aside>
}
