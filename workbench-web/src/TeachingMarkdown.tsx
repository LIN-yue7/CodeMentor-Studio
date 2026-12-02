import {useMemo} from 'react'
import {Marked} from 'marked'
import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/core'
import python from 'highlight.js/lib/languages/python'
import 'highlight.js/styles/github.css'

hljs.registerLanguage('python', python)
const parser = new Marked({renderer: {
  code({text,lang}) {
    const language = lang === 'py' || lang === 'python' ? 'python' : 'plaintext'
    const html = language === 'python' ? hljs.highlight(text,{language}).value :
      text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    return '<pre><code class="hljs">'+html+'</code></pre>'
  },
}})
export function TeachingMarkdown({text}:{text:string}) {
  const html = useMemo(()=>DOMPurify.sanitize(parser.parse(text,{async:false}),{
    ALLOWED_TAGS:['p','code','pre','span','strong','em','ul','ol','li','blockquote','br','h1','h2','h3','h4','table','thead','tbody','td','th','tr'],
    ALLOWED_ATTR:['class'],
  }),[text])
  return <div className="r10f-markdown" dangerouslySetInnerHTML={{__html:html}}/>
}
