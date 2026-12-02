// The parent authenticates both this frame's WindowProxy and its opaque message origin.
(() => {
  const marker = 'codementor-python-lab'
  globalThis.addEventListener('message', function init(event) {
    if (event.source !== parent || event.data?.marker !== marker || !event.ports[0]) return
    globalThis.removeEventListener('message', init)
    const port = event.ports[0]
    if (globalThis.origin !== 'null') {
      port.postMessage({kind: 'failed', message: '浏览器未隔离实验室来源。'})
      return
    }
    let worker, objectURL, timer
    function dispose() {
      clearTimeout(timer)
      worker?.terminate()
      if (objectURL) URL.revokeObjectURL(objectURL)
    }
    try {
      const {core, loader, wasm, stdlib, lock, driver, bootstrap} = event.data
      objectURL = URL.createObjectURL(new Blob([core, '\n', loader, '\n', bootstrap],
        {type: 'application/javascript'}))
      worker = new Worker(objectURL, {name: 'CodeMentor isolated CPython'})
      const link = new MessageChannel()
      worker.onerror = error => {
        dispose()
        port.postMessage({kind: 'failed', message: '工作线程启动或运行失败。' + (error.message || '')})
      }
      link.port1.onmessage = ({data}) => {
        if (data.kind === 'ready') {
          port.postMessage(data)
          return
        }
        dispose()
        port.postMessage(data)
      }
      port.onmessage = ({data}) => {
        if (data.kind === 'execute') {
          timer = setTimeout(() => {
            dispose()
            port.postMessage({kind: 'timeout'})
          }, 3000)
          link.port1.postMessage(data)
        } else if (data.kind === 'cancel') dispose()
      }
      worker.postMessage({wasm, stdlib, lock, driver}, [link.port2, wasm, stdlib, lock])
      port.start()
    } catch (error) {
      dispose()
      port.postMessage({kind: 'failed', message: String(error?.message || error).slice(0, 350)})
    }
  })
  parent.postMessage({marker, kind: 'frame-ready'}, '*')
})()
