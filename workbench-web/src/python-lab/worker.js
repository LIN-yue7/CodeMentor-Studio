// This part of the blob worker receives no session, API client or parent window.
self.onmessage = async function bootstrap(event) {
  self.onmessage = null
  const port = event.ports[0]
  const {wasm, stdlib, lock, driver} = event.data
  try {
    if (self.origin !== 'null') throw Error('浏览器未提供不透明工作线程来源。')
    // Prove the inherited connect-src policy using a local blob, with no network traffic.
    const probe = URL.createObjectURL(new Blob(['local CSP probe']))
    let isolated = false
    try { await fetch(probe) } catch { isolated = true } finally { URL.revokeObjectURL(probe) }
    if (!isolated) throw Error('工作线程的网络限制未生效。')
    const base = 'https://runtime.invalid/'
    let assets = new Map([
      [base + 'pyodide.asm.wasm', [wasm, 'application/wasm']],
      [base + 'python_stdlib.zip', [stdlib, 'application/zip']],
    ])
    self.fetch = async value => {
      const entry = assets.get(typeof value === 'string' ? value : value.url || String(value))
      if (!entry) throw Error('此实验室仅可读取已打包的运行资源。')
      return new Response(entry[0], {headers: {'Content-Type': entry[1]}})
    }
    const factory = self._createPyodideModule
    const wasmMemory = new WebAssembly.Memory({initial: 320, maximum: 2048})
    self._createPyodideModule = settings => factory({...settings, wasmMemory})
    const runtime = await self.loadPyodide({
      indexURL: base, packageBaseUrl: base,
      lockFileContents: new TextDecoder().decode(lock), fullStdLib: false,
      jsglobals: Object.freeze(Object.create(null)), stdin: () => undefined,
      stdout: () => {}, stderr: () => {},
    })
    assets.clear()
    const python = runtime.runPython('import sys; sys.version.split()[0]')
    port.postMessage({kind: 'ready', python, isolation: 'opaque-worker/connect-none'})
    port.onmessage = request => {
      port.onmessage = null
      try {
        const {files, entry, stdin} = request.data
        const root = '/learner/'
        for (const [path, content] of Object.entries(files)) {
          if (path.startsWith('/') || path.includes('\\') ||
              path.split('/').some(part => !part || part.startsWith('.'))) {
            throw Error('项目包含无效的相对路径。')
          }
          const name = root + path
          runtime.FS.mkdirTree(name.slice(0, name.lastIndexOf('/')))
          runtime.FS.writeFile(name, content, {encoding: 'utf8'})
        }
        if (!(entry in files) || !entry.endsWith('.py')) throw Error('请选择当前项目中的 Python 入口。')
        runtime.globals.set('_lab_payload', JSON.stringify({paths: Object.keys(files), entry, stdin}))
        const result = JSON.parse(runtime.runPython(driver, {filename: '<lab-driver>'}))
        port.postMessage({kind: 'result', result})
      } catch (err) {
        port.postMessage({kind: 'failed', message: String(err?.message || err).slice(0, 500)})
      }
    }
    port.start()
  } catch (err) {
    port.postMessage({kind: 'failed', message: String(err?.message || err).slice(0, 500)})
  }
}
