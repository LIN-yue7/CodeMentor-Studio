import {useLayoutEffect, useRef} from 'react'
import {basicSetup} from 'codemirror'
import {python} from '@codemirror/lang-python'
import {Annotation, Compartment, EditorState, Prec, StateEffect, StateField} from '@codemirror/state'
import type {Patch} from './review-state'
import {Decoration, WidgetType, EditorView, keymap, placeholder} from '@codemirror/view'
import {HighlightStyle, indentUnit, syntaxHighlighting} from '@codemirror/language'
import {indentWithTab, redo} from '@codemirror/commands'
import {closeCompletion} from '@codemirror/autocomplete'
import {openSearchPanel} from '@codemirror/search'
import {tags} from '@lezer/highlight'

export type EditorTheme = 'legacy' | 'light' | 'dark'
const colors = {
  legacy:['#121619','#d8e3dc','#7a8b81','#202a25','#355044','#9bdfbd','#c6b2e5','#b4dfc7','#e5bb7b','#aecb98','#899b91','#a4c5d8'],
  dark:['#1b2222','#e2e9e5','#84958d','#263330','#354e46','#9bd6b7','#cfadec','#a7d9dc','#ecc18a','#b7d399','#90a298','#c1d4dc'],
  light:['#fffefa','#25342e','#839188','#f2f5ee','#c7e4d5','#12654f','#8c4281','#166a7e','#9a511d','#416d3b','#728171','#4a686d'],
} as const
function appearance(name: EditorTheme) {
  const [bg,ink,muted,tint,selection,accent,keyword,fn,number,string,comment,operator] = colors[name]
  return [
    EditorView.theme({
      '&':{color:ink, backgroundColor:bg},
      '.cm-content':{caretColor:accent},
      '.cm-cursor, .cm-dropCursor':{borderLeftColor:accent},
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection':{backgroundColor:selection},
      '.cm-gutters':{backgroundColor:bg,color:muted,border:'none'},
      '.cm-activeLineGutter, .cm-activeLine':{backgroundColor:tint},
      '.cm-activeLineGutter':{color:accent},
      '.cm-placeholder':{color:muted,fontStyle:'normal'},
      '.cm-panels, .cm-tooltip':{backgroundColor:bg,color:ink,borderColor:muted},
      '.cm-searchMatch':{backgroundColor:name==='light'?'#f5dc9b':'#69542e'},
      '.cm-searchMatch.cm-searchMatch-selected':{backgroundColor:name==='light'?'#e7c15a':'#82683e'},
      '.cm-foldPlaceholder, .cm-matchingBracket':{backgroundColor:selection,color:ink,border:'none'},
    }, {dark:name !== 'light'}),
    syntaxHighlighting(HighlightStyle.define([
      {tag:[tags.keyword,tags.controlKeyword,tags.definitionKeyword],color:keyword},
      {tag:[tags.function(tags.variableName),tags.definition(tags.variableName),tags.standard(tags.variableName)],color:fn},
      {tag:[tags.number,tags.bool,tags.null],color:number},
      {tag:[tags.string,tags.special(tags.string)],color:string},
      {tag:[tags.comment,tags.meta],color:comment,fontStyle:'italic'},
      {tag:[tags.operator,tags.punctuation],color:operator},
    ])),
  ]
}
const themes = {legacy:appearance('legacy'),light:appearance('light'),dark:appearance('dark')}
const mark = StateEffect.define<{line:number|null; diagnostic:boolean}>()
const evidenceLine = StateField.define({
  create:() => Decoration.none,
  update(decorations, transaction) {
    let next = decorations.map(transaction.changes)
    for (const effect of transaction.effects) if (effect.is(mark)) {
      const {line,diagnostic} = effect.value
      next = line && line > 0 && line <= transaction.state.doc.lines
        ? Decoration.set([Decoration.line({class:diagnostic?'cm-r10-diagnostic':'cm-evidence-line'}).range(transaction.state.doc.line(line).from)])
        : Decoration.none
    }
    return next
  },
  provide:field => EditorView.decorations.from(field),
})
class PatchWidget extends WidgetType {
  constructor(readonly text:string){super()}
  eq(other:PatchWidget){return this.text===other.text}
  toDOM(){
    const el=document.createElement('span')
    el.className='cm-review-insert'
    el.textContent='+ '+this.text
    return el
  }
}
type AnnotationProps = {issue?:{line:number|null;message?:string}|null;patch?:Patch|null}
const annotate=StateEffect.define<AnnotationProps>()
const inlineNotes=StateField.define({
  create:()=>Decoration.none,
  update(current,tr){
    for(const effect of tr.effects) if(effect.is(annotate)){
      const {issue,patch}=effect.value
      const ranges=[]
      if(issue?.line && issue.line<=tr.state.doc.lines){
        const ln=tr.state.doc.line(issue.line)
        ranges.push(Decoration.line({attributes:{title:issue.message || '诊断位置',class:'cm-inline-issue'}}).range(ln.from))
        if(ln.length) ranges.push(Decoration.mark({class:'cm-issue-underline',attributes:{title:issue.message || '诊断位置'}}).range(ln.from,ln.to))
      }
      if(patch && patch.line>0 && patch.line<=tr.state.doc.lines){
        const ln=tr.state.doc.line(patch.line)
        if(ln.text===patch.before){
          ranges.push(Decoration.line({class:'cm-review-remove'}).range(ln.from))
          ranges.push(Decoration.widget({widget:new PatchWidget(patch.after),side:1}).range(ln.to))
        }
      }
      return Decoration.set(ranges,true)
    }
    return tr.docChanged?Decoration.none:current
  },
  provide:f=>EditorView.decorations.from(f),
})
const syncChange = Annotation.define<boolean>()
const workspaceShortcuts = [
  keymap.of([indentWithTab]),
  Prec.high(EditorView.domEventHandlers({
    keydown(event, view) {
      // A shifted letter can arrive as lowercase. Match the modifiers before ordinary undo.
      if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey || event.isComposing || event.key.toLowerCase() !== 'z') return false
      redo(view)
      return true
    },
  })),
]
const phrases = EditorState.phrases.of({
  'Find':'查找','Replace':'替换','next':'下一个','previous':'上一个','all':'全选',
  'match case':'区分大小写','regexp':'正则','by word':'全词','replace':'替换','replace all':'全部替换',
  'close':'关闭','Go to line':'跳至行','go':'跳转','Selection deleted':'已删除选中内容',
})
type Props = AnnotationProps & {
  code:string; onChange:(code:string)=>void; line:number|null; jump:number; pythonMode?:boolean
  onCursor?:(line:number,column:number)=>void; onSelection?:(text:string)=>void; theme?:EditorTheme
  documentKey?:string; placeholderText?:string; searchRequest?:number; diagnostic?:boolean; autoFocus?:boolean; focusRequest?:number
}
function context(view: EditorView, props: Props) {
  const selection = view.state.selection.main
  const line = view.state.doc.lineAt(selection.head)
  props.onCursor?.(line.number,selection.head - line.from + 1)
  props.onSelection?.(view.state.sliceDoc(selection.from, selection.to))
}
export default function Editor(props: Props) {
  const callbacks = useRef(props)
  callbacks.current = props
  const target = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const docs = useRef(new Map<string, {state:EditorState; scroll:number}>())
  const active = useRef(props.documentKey || '')
  const language = useRef(new Compartment())
  const theme = useRef(new Compartment())
  const lastJump = useRef(props.jump)
  const lastSearch = useRef(props.searchRequest)
  const lastFocus = useRef(props.focusRequest)
  const languageExtensions = () => {
    const pythonMode = callbacks.current.pythonMode ?? true
    const text = callbacks.current.placeholderText
    return [
      ...(pythonMode ? [python()] : []),
      EditorView.contentAttributes.of({'aria-label': pythonMode ? 'Python 代码' : '文本代码', spellcheck:'false'}),
      ...(text ? [placeholder(text)] : []),
    ]
  }
  const makeState = (code:string) => EditorState.create({doc:code, extensions:[
    basicSetup, language.current.of(languageExtensions()), theme.current.of(themes[callbacks.current.theme || 'legacy']),
    EditorState.tabSize.of(4), indentUnit.of('    '), phrases, evidenceLine, inlineNotes, EditorView.lineWrapping,
    ...(callbacks.current.documentKey ? workspaceShortcuts : []),
    EditorView.updateListener.of(update => {
      if (update.docChanged && !update.transactions.some(tr => tr.annotation(syncChange))) callbacks.current.onChange(update.state.doc.toString())
      if (update.docChanged || update.selectionSet) context(update.view, callbacks.current)
    }),
  ]})
  useLayoutEffect(() => {
    if (!target.current) return
    const view = new EditorView({state:makeState(callbacks.current.code),parent:target.current})
    editor.current = view
    if (callbacks.current.autoFocus && window.matchMedia('(pointer:fine)').matches) view.focus()
    return () => { view.destroy(); editor.current = null; docs.current.clear() }
  }, [])
  useLayoutEffect(() => {
    const view = editor.current
    if (!view) return
    const key = props.documentKey || ''
    if (active.current !== key) {
      closeCompletion(view)
      docs.current.set(active.current, {state:view.state, scroll:view.scrollDOM.scrollTop})
      const stored = docs.current.get(key)
      const reusable = stored && stored.state.doc.toString() === props.code
      view.setState(reusable ? stored.state : makeState(props.code))
      active.current = key
      view.scrollDOM.scrollTop = reusable ? stored.scroll : 0
      if (callbacks.current.autoFocus && window.matchMedia('(pointer:fine)').matches) view.focus()
      context(view, callbacks.current)
    } else if (view.state.doc.toString() !== props.code) {
      view.dispatch({changes:{from:0,to:view.state.doc.length,insert:props.code},annotations:syncChange.of(true)})
    }
  }, [props.code,props.documentKey])
  useLayoutEffect(() => {
    editor.current?.dispatch({effects:[
      language.current.reconfigure(languageExtensions()),
      theme.current.reconfigure(themes[props.theme || 'legacy']),
    ]})
  },[props.pythonMode,props.theme,props.documentKey,props.placeholderText])
  useLayoutEffect(() => {
    const view = editor.current
    if (!view) return
    const line = props.line
    const move = props.jump !== lastJump.current && line && line > 0 && line <= view.state.doc.lines
    lastJump.current = props.jump
    view.dispatch({effects:mark.of({line, diagnostic:!!props.diagnostic}),
      ...(move ? {selection:{anchor:view.state.doc.line(line!).from},scrollIntoView:true} : {})})
    if (move) view.focus()
  },[props.line,props.jump,props.diagnostic,props.documentKey])
  useLayoutEffect(() => {
    if (editor.current && lastSearch.current !== props.searchRequest) openSearchPanel(editor.current)
    lastSearch.current = props.searchRequest
  },[props.searchRequest])
  useLayoutEffect(() => {
    if (lastFocus.current !== props.focusRequest && window.matchMedia('(pointer:fine)').matches) editor.current?.focus()
    lastFocus.current = props.focusRequest
  },[props.focusRequest])
  useLayoutEffect(()=>{editor.current?.dispatch({effects:annotate.of({issue:props.issue,patch:props.patch})})},[props.issue,props.patch,props.documentKey,props.code])
  return <div className="editor" ref={target} />
}
