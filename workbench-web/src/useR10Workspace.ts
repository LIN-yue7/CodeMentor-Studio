import {useCallback, useEffect, useRef, useState} from 'react'
import {acknowledge, addDraft, fromRemote, needsSync, newDraft, restoreWorkspace, snapshot, syncLimit, updateDraft} from './r10-workspace'
import type {Draft, RemoteProject, Workspace} from './r10-workspace'

const storageKey = 'codementor-studio-r10.workspace.1'
type ProjectInfo = {id:string; name:string}
type Session = 'connecting' | 'ready' | 'offline' | 'paused'
type Mutation = (state: Workspace) => Workspace
function message(error: unknown) { return error instanceof Error ? error.message : '操作失败。' }
export function readPreference(key: string) {
  try { return localStorage.getItem(key) } catch { return null }
}
export function writePreference(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* The preference still applies in this tab. */ }
}
export const loopback = ['localhost','127.0.0.1','[::1]'].includes(location.hostname) || /^127\.\d+\.\d+\.\d+$/.test(location.hostname)
function loadLocal() {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(storageKey)
    return {state: restoreWorkspace(raw), raw, warning: '', writable: true}
  } catch (error) {
    let writable = true
    if (raw) {
      try { localStorage.setItem(storageKey + '.recovery.' + Date.now(), raw) } catch { writable = false }
    }
    const warning = raw ? '上次草稿无法读取。' + (writable ? '原始数据已在此浏览器保留恢复副本。' : '原始数据仍保留在原位置。') : '浏览器未开放本地存储，请导出项目以保留修改。'
    return {state: restoreWorkspace(null), raw, warning: warning + ' ' + message(error), writable}
  }
}
class RequestError extends Error {
  status: number
  constructor(status: number, detail: string) { super(detail); this.status = status }
}
async function request<T>(path: string, data?: object): Promise<T> {
  const response = await fetch('/api' + path, {
    method: data ? 'POST' : 'GET', credentials:'same-origin',
    headers: data ? {'Content-Type':'application/json'} : undefined,
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(10000),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw new RequestError(response.status, typeof payload.detail === 'string' ? payload.detail : '项目服务返回 ' + response.status + '。')
  return payload as T
}

export function useR10Workspace() {
  const [initial] = useState(loadLocal)
  const [state, setState] = useState(initial.state)
  const stateRef = useRef(initial.state)
  const lastRaw = useRef(initial.raw)
  const [diskWarning, setDiskWarning] = useState(initial.warning)
  const [diskFailed, setDiskFailed] = useState(!initial.writable)
  const [notice, setNotice] = useState('')
  const [enabled, setEnabled] = useState(loopback)
  const [generation, reconnect] = useState(0)
  const [session, setSession] = useState<Session>(enabled ? 'connecting' : 'paused')
  const [serviceError, setServiceError] = useState('')
  const [catalog, setCatalog] = useState<ProjectInfo[]>([])
  const [errors, setErrors] = useState<Record<string,string>>({})
  const [busy, setBusy] = useState<string[]>([])
  const [connections, setConnections] = useState<string[]>([])
  const verified = useRef(new Set<string>())
  const requests = useRef(new Set<string>())
  const catalogRef = useRef<ProjectInfo[]>([])
  const current = state.projects.find(project => project.key === state.current)!
  const persist = useCallback((next: Workspace) => {
    if (!initial.writable) return
    try {
      const raw = JSON.stringify(next)
      localStorage.setItem(storageKey, raw)
      lastRaw.current = raw
      setDiskFailed(false)
      if (!initial.warning) setDiskWarning('')
    } catch {
      setDiskFailed(true)
      setDiskWarning('浏览器未能保存最新草稿。请导出项目 JSON，或释放浏览器存储空间。')
    }
  }, [initial])
  const commit = useCallback((mutate: Mutation) => {
    let base = stateRef.current
    const raw = readPreference(storageKey)
    if (raw && raw !== lastRaw.current && initial.writable) {
      try {
        const other = restoreWorkspace(raw)
        base = {...other, current: other.projects.some(p => p.key === base.current) ? base.current : other.current}
        lastRaw.current = raw
      } catch { /* Keep the in-memory project until it can be saved or exported. */ }
    }
    const next = mutate(base)
    if (next === stateRef.current) return
    stateRef.current = next
    persist(next)
    setState(next)
  }, [initial, persist])
  useEffect(() => {
    if (!initial.raw) persist(stateRef.current)
    const observe = (event: StorageEvent) => {
      if (event.key !== storageKey || !event.newValue || event.newValue === lastRaw.current) return
      try {
        const next = restoreWorkspace(event.newValue)
        if (next.projects.some(p => p.key === stateRef.current.current)) next.current = stateRef.current.current
        stateRef.current = next
        lastRaw.current = event.newValue
        setState(next)
      } catch { /* Unreadable external state cannot replace the open editor. */ }
    }
    window.addEventListener('storage', observe)
    return () => window.removeEventListener('storage', observe)
  }, [initial, persist])
  useEffect(() => {
    if (!diskFailed) return
    const protect = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', protect)
    return () => window.removeEventListener('beforeunload', protect)
  }, [diskFailed])
  const remember = useCallback((project: ProjectInfo) => {
    const next = [...catalogRef.current.filter(item => item.id !== project.id), {id:project.id, name:project.name}]
    catalogRef.current = next
    setCatalog(next)
  }, [])
  useEffect(() => {
    if (!enabled) return
    let alive = true
    setSession('connecting')
    setServiceError('')
    verified.current.clear()
    setConnections([])
    async function connect() {
      await request('/session', {})
      const listing = await request<{items:ProjectInfo[]}>('/projects')
      if (!alive) return
      catalogRef.current = listing.items
      setCatalog(listing.items)
      const previous = readPreference('studio-last-project')
      if (!initial.raw && previous && listing.items.some(p => p.id === previous)) {
        const remote = await request<RemoteProject>('/projects/' + previous)
        if (!alive) return
        let recovered = fromRemote(remote)
        const path = readPreference('studio-file-' + previous)
        if (path && Object.hasOwn(recovered.files, path)) recovered = {...recovered, active:path, tabs:[path]}
        commit(s => {
          const first = s.projects[0]
          if (s.projects.length === 1 && first.key === initial.state.current && first.name === '我的练习' && !first.remote && !first.folders.length && snapshot(first) === snapshot(initial.state.projects[0])) {
            return {version:1, current:recovered.key, projects:[recovered]}
          }
          return addDraft(s, recovered, false)
        })
      }
      if (alive) setSession('ready')
    }
    connect().catch(error => {
      if (!alive) return
      setServiceError('项目服务连接失败。' + message(error))
      setSession('offline')
    })
    return () => { alive = false }
  }, [enabled, generation, initial, commit])
  const retry = useCallback(() => {
    setErrors({})
    reconnect(n => n + 1)
  }, [])
  useEffect(() => {
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  }, [retry])
  const mergeRemote = useCallback((key: string, remote: RemoteProject) => {
    commit(s => {
      const p = s.projects.find(item => item.key === key)
      if (!p) return s
      if (!p.remote || p.remote.base === snapshot(remote) || snapshot(p) === snapshot(remote)) {
        return updateDraft(s, key, item => acknowledge(item, remote))
      }
      const fresh = fromRemote(remote)
      const active = Object.hasOwn(fresh.files, p.active) ? p.active : fresh.active
      const tabs = p.tabs.filter(path => Object.hasOwn(fresh.files, path))
      const entry = Object.hasOwn(fresh.files, p.entry) ? p.entry : fresh.entry
      const updated = {...fresh, key, active, entry, tabs: [...new Set([...tabs, active])],
        folders: [...new Set([...fresh.folders, ...p.folders.filter(path => !Object.keys(fresh.files).some(file => file === path || path.startsWith(file + '/')))])]}
      let next = updateDraft(s, key, () => updated)
      if (needsSync(p)) {
        const copy = {...p, key:newDraft().key, name:p.name.slice(0,65) + '（本地副本）', remote:null}
        next = addDraft(next, copy, s.current === key)
        setNotice('服务端项目也有修改。已将本地编辑存入独立副本，两个版本均可在项目列表中打开。')
      }
      return next
    })
    remember(remote)
  }, [commit, remember])
  const limit = syncLimit(current.files)
  useEffect(() => {
    const key = current.key
    if (session !== 'ready' || errors[key] || requests.current.has(key)) return
    if (verified.current.has(key) && (limit || !needsSync(current))) return
    const timer = window.setTimeout(async () => {
      if (requests.current.has(key)) return
      requests.current.add(key)
      setBusy(keys => [...keys, key])
      try {
        let p = stateRef.current.projects.find(item => item.key === key)
        if (!p) return
        if (!verified.current.has(key)) {
          const existing = p.remote?.id || key
          const known = catalogRef.current.some(item => item.id === existing)
          const remote = known ? await request<RemoteProject>('/projects/' + existing) : await request<RemoteProject>('/projects', {name:p.name, client_id:key})
          if (!known && p.remote) {
            commit(s => updateDraft(s, key, item => acknowledge(item, remote)))
            remember(remote)
          } else mergeRemote(key, remote)
          verified.current.add(key)
          setConnections([...verified.current])
        }
        p = stateRef.current.projects.find(item => item.key === key)
        if (p?.remote && needsSync(p) && !syncLimit(p.files)) {
          const {id, revision} = p.remote
          try {
            const remote = await request<RemoteProject>('/projects/' + id, {name:p.name, files:p.files, revision})
            commit(s => updateDraft(s, key, item => acknowledge(item, remote)))
            remember(remote)
          } catch (error) {
            if (!(error instanceof RequestError) || error.status !== 409) throw error
            mergeRemote(key, await request<RemoteProject>('/projects/' + id))
          }
        }
      } catch (error) {
        setErrors(old => ({...old, [key]:'项目服务同步失败。' + message(error)}))
      } finally {
        requests.current.delete(key)
        setBusy(keys => keys.filter(item => item !== key))
      }
    }, verified.current.has(key) ? 650 : 0)
    return () => window.clearTimeout(timer)
  }, [current, session, limit, errors, busy, commit, mergeRemote, remember])
  const openRemote = async (id: string) => {
    const local = stateRef.current.projects.find(p => p.remote?.id === id || p.key === id)
    if (local) { commit(s => ({...s, current:local.key})); return }
    const remote = await request<RemoteProject>('/projects/' + id)
    commit(s => addDraft(s, fromRemote(remote)))
  }
  const edit = useCallback((key: string, change: (project:Draft) => Draft) => commit(s => updateDraft(s, key, change)), [commit])
  return {state, current, edit, commit, openRemote, catalog, diskWarning, diskFailed, notice, setNotice, session,
    serviceError: errors[current.key] || serviceError, limit, syncing:busy.includes(current.key), retry,
    connected:session === 'ready' && connections.includes(current.key) && !limit ? current.remote?.id || null : null,
    enableService: () => setEnabled(true)}
}
