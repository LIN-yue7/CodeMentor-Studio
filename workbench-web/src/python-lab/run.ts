import asmSource from 'pyodide/pyodide.asm.js?raw'
import loaderSource from 'pyodide/pyodide.js?raw'
import wasmUrl from 'pyodide/pyodide.asm.wasm?url'
import stdlibUrl from 'pyodide/python_stdlib.zip?url'
import lockSource from 'pyodide/pyodide-lock.json?raw'
import bridge from './frame.js?raw'
import worker from './worker.js?raw'
import driver from './driver.py?raw'

export type LabStep = {path: string; line: number; step: number; event: string; function: string;
  locals: Record<string, unknown>; value?: unknown; type?: string}
export type LabResult = {status: 'completed' | 'runtime-error' | 'timeout'; stdout: string; stderr: string;
  python: string; events: number; trace: LabStep[]; trace_truncated: boolean;
  error: {type: string; message: string; path: string | null; line: number | null} | null}
export type Stage = 'loading' | 'starting' | 'running'
type Snapshot = {files: Record<string, string>; entry: string; stdin: string[]}

async function asset(url: string, signal: AbortSignal) {
  const path = new URL(url, location.href)
  if (path.origin !== location.origin) throw Error('Python 运行资源必须由当前工作台提供。')
  const response = await fetch(path, {signal, credentials: 'omit', redirect: 'error'})
  if (!response.ok) throw Error('本机缺少浏览器 Python 运行资源。')
  return response.arrayBuffer()
}

export async function runBrowserPython(snapshot: Snapshot, signal: AbortSignal,
                                        changeStage: (stage: Stage) => void): Promise<LabResult> {
  if (!('Worker' in window) || !window.WebAssembly || !window.MessageChannel || !crypto.randomUUID) {
    throw Error('当前浏览器无法建立隔离的 WebAssembly 工作线程。')
  }
  const {files, entry, stdin} = snapshot
  const paths = Object.keys(files)
  if (!entry.endsWith('.py') || !Object.hasOwn(files, entry)) throw Error('请选择项目中的 Python 入口。')
  if (paths.length > 30 || paths.some(p => p.length > 160 || p.includes('\\') ||
        p.split('/').some(part => !part || part.startsWith('.')))) throw Error('项目文件路径超过支持范围。')
  const encoder = new TextEncoder()
  if (Object.values(files).reduce((size, text) => size + encoder.encode(text).length, 0) > 50000) {
    throw Error('项目不能超过 50 KB。')
  }
  if (stdin.length > 32 || stdin.some(line => [...line].length > 512 || /[\r\n]/.test(line))) {
    throw Error('输入最多 32 行，每行最多 512 个字符。')
  }
  changeStage('loading')
  const controls = AbortSignal.any([signal, AbortSignal.timeout(45000)])
  const [wasm, stdlib] = await Promise.all([wasmUrl, stdlibUrl].map(url => asset(url, controls)))
  const [core, loader, lock] = [asmSource, loaderSource, lockSource].map(text => encoder.encode(text).buffer)
  controls.throwIfAborted()
  const frame = document.createElement('iframe')
  frame.sandbox.add('allow-scripts')
  frame.hidden = true
  frame.title = '隔离的 Python 运行环境'
  frame.referrerPolicy = 'no-referrer'
  const nonce = crypto.randomUUID().replaceAll('-', '')
  const csp = "default-src 'none'; connect-src 'none'; script-src 'nonce-" + nonce +
    "' 'wasm-unsafe-eval'; worker-src blob:; child-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
  frame.srcdoc = '<!doctype html><html><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="' + csp + '"></head><body>' +
    '<script nonce="' + nonce + '">' + bridge + '</' + 'script></body></html>'
  changeStage('starting')
  return await new Promise<LabResult>((resolve, reject) => {
    const channel = new MessageChannel()
    let runtimeVersion = ''
    let settled = false
    let booted = false
    let fallback: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => {
      settled = true
      clearTimeout(fallback)
      controls.removeEventListener('abort', abort)
      window.removeEventListener('message', ready)
      channel.port1.close()
      frame.remove()
    }
    const fail = (message: string) => { if (!settled) {cleanup(); reject(Error(message))} }
    const abort = () => {channel.port1.postMessage({kind: 'cancel'}); fail('运行已取消或启动超时。')}
    const timeout = () => {
      if (settled) return
      cleanup()
      resolve({status: 'timeout', python: runtimeVersion, error: null, stdout: '', stderr: '',
        events: 0, trace: [], trace_truncated: false})
    }
    function ready(event: MessageEvent) {
      if (event.source !== frame.contentWindow || event.data?.marker !== 'codementor-python-lab' ||
          event.data.kind !== 'frame-ready' || settled || booted) return
      if (event.origin !== 'null') { fail('浏览器未建立独立的不透明来源。'); return }
      booted = true
      frame.contentWindow!.postMessage({marker: 'codementor-python-lab', core, loader,
        wasm, stdlib, lock, driver, bootstrap: worker}, '*',
      [channel.port2, core, loader, wasm, stdlib, lock])
    }
    channel.port1.onmessage = ({data}) => {
      if (settled) return
      if (data.kind === 'ready' && !runtimeVersion) {
        if (data.isolation !== 'opaque-worker/connect-none') {fail('浏览器隔离校验未通过。'); return}
        runtimeVersion = String(data.python)
        changeStage('running')
        // The sandbox independently terminates its own worker at 3000 ms.
        fallback = setTimeout(timeout, 3400)
        channel.port1.postMessage({kind: 'execute', files, entry, stdin})
      } else if (data.kind === 'timeout') timeout()
      else if (data.kind === 'result' && runtimeVersion) {cleanup(); resolve(data.result)}
      else if (data.kind === 'failed') fail(String(data.message || '隔离运行失败。').slice(0, 500))
    }
    window.addEventListener('message', ready)
    controls.addEventListener('abort', abort, {once: true})
    channel.port1.start()
    document.body.appendChild(frame)
  })
}
