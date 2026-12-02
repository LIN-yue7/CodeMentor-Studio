export type Files = Record<string, string>
export type ItemKind = 'file' | 'folder'
export type RemoteProject = { id: string; name: string; revision: number; files: Files }
export type Draft = {
  key: string
  name: string
  files: Files
  folders: string[]
  active: string
  tabs: string[]
  entry: string
  remote: { id: string; revision: number; base: string } | null
}
export type Workspace = { version: 1; current: string; projects: Draft[] }

export const supported = '.py,.js,.ts,.json,.html,.css,.md,.txt'
const extensions = /\.(py|js|ts|json|html|css|md|txt)$/
const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const safeCharacters = /^[\p{L}\p{N}_ .-]+$/u
function localId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-')
}
const has = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key)
const unique = (values: string[]) => [...new Set(values)]
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
export const basename = (path: string) => path.split('/').pop() || path
export const parentPath = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const under = (path: string, target: string) => path === target || path.startsWith(target + '/')
function ancestors(path: string) {
  const parts = path.split('/')
  return parts.slice(1).map((_, index) => parts.slice(0, index + 1).join('/'))
}
function validatePath(path: string, kind: ItemKind) {
  if (!path || path.length > 160 || path.split('/').some(part => !part.trim() || part.startsWith('.') || !safeCharacters.test(part))) {
    throw Error('请输入相对路径，例如 src/helper.py。文件名可使用中文、字母、数字、空格、下划线和连字符。')
  }
  if (kind === 'file' && !extensions.test(path)) throw Error('支持 .py、.js、.ts、.json、.html、.css、.md 和 .txt 文件。')
}
function checkStructure(files: Files, folders: string[]) {
  const paths = Object.keys(files)
  if (!paths.length || paths.length > 30) throw Error('每个项目可包含 1 至 30 个文件。')
  if (folders.length > 120) throw Error('每个项目最多可使用 120 个文件夹。')
  for (const path of paths) {
    validatePath(path, 'file')
    if (typeof files[path] !== 'string') throw Error('文件内容需要是文本。')
  }
  for (const folder of folders) {
    validatePath(folder, 'folder')
    if (has(files, folder)) throw Error('该路径已用作文件。')
  }
  if ([...paths, ...folders].some(path => ancestors(path).some(parent => has(files, parent)))) throw Error('文件不能作为另一个文件或文件夹的上级目录。')
}
export function syncLimit(files: Files) {
  const bytes = Object.values(files).reduce((n, value) => n + new TextEncoder().encode(value).length, 0)
  return bytes > 50000 ? '项目源码超过 50 KB，运行和项目服务同步暂不可用。可继续编辑和导出草稿。' : ''
}
function normalize(p: Draft): Draft {
  checkStructure(p.files, p.folders)
  const paths = Object.keys(p.files)
  const tabs = unique(p.tabs.filter(path => has(p.files, path)))
  const active = has(p.files, p.active) ? p.active : tabs[tabs.length - 1] || paths[0]
  if (!tabs.includes(active)) tabs.push(active)
  const entry = has(p.files, p.entry) && p.entry.endsWith('.py') ? p.entry : paths.find(path => path === 'main.py') || paths.find(path => path.endsWith('.py')) || ''
  return {...p, active, tabs, entry, folders: unique([...p.folders, ...[...p.folders, ...paths].flatMap(ancestors)]).sort()}
}
export function newDraft(name = '我的练习'): Draft {
  const key = localId()
  return {key, name, files: {'main.py': ''}, folders: [], active: 'main.py', tabs: ['main.py'], entry: 'main.py', remote: null}
}
export function exportProject(p: Draft) {
  return {format: 'codementor-project-r10', name: p.name, files: p.files, folders: p.folders, active: p.active, tabs: p.tabs, entry: p.entry}
}
export function importProject(data: unknown, fallback: string): Draft {
  if (typeof data !== 'object' || !data || !('files' in data) || typeof data.files !== 'object' || !data.files || Array.isArray(data.files)) throw Error('项目 JSON 需要包含 files 文件内容表。')
  const saved = data as Partial<Draft>
  const name = (typeof saved.name === 'string' && saved.name.trim()) || fallback || '导入项目'
  const files = {...saved.files}
  const tooLarge = Object.values(files).every(item => typeof item === 'string') && syncLimit(files)
  if (tooLarge) throw Error(tooLarge)
  return normalize({...newDraft(name.slice(0,80)), files, folders: strings(saved.folders), tabs: strings(saved.tabs), active: typeof saved.active === 'string' ? saved.active : '', entry: typeof saved.entry === 'string' ? saved.entry : ''})
}
export function restoreWorkspace(raw: string | null): Workspace {
  if (raw) {
    const parsed = JSON.parse(raw) as Workspace
    if (parsed.version !== 1 || !Array.isArray(parsed.projects) || !parsed.projects.length) throw Error('草稿格式不完整。')
    const projects = parsed.projects.map(p => {
      if (!p || !idPattern.test(p.key) || !p.name || typeof p.files !== 'object' || !p.files || Array.isArray(p.files)) throw Error('草稿中的项目格式不完整。')
      const remote = p.remote && idPattern.test(p.remote.id) && Number.isInteger(p.remote.revision) && typeof p.remote.base === 'string' ? p.remote : null
      return normalize({...p, folders: strings(p.folders), tabs: strings(p.tabs), remote})
    })
    return {version: 1, projects, current: projects.some(p => p.key === parsed.current) ? parsed.current : projects[0].key}
  }
  const project = newDraft()
  return {version: 1, current: project.key, projects: [project]}
}
export function updateDraft(state: Workspace, key: string, change: (p: Draft) => Draft): Workspace {
  const index = state.projects.findIndex(p => p.key === key)
  if (index < 0) return state
  const prev = state.projects[index]
  const next = change(prev)
  if (prev === next) return state
  const projects = [...state.projects]
  projects[index] = next
  return {...state, projects}
}
export function addDraft(state: Workspace, p: Draft, activate = true): Workspace {
  if (state.projects.some(item => item.key === p.key)) return activate ? {...state, current: p.key} : state
  return {...state, current: activate ? p.key : state.current, projects: [...state.projects, p]}
}
export function selectFile(p: Draft, path: string): Draft {
  if (!has(p.files, path) || p.active === path) return p
  return {...p, active: path, tabs: unique([...p.tabs, path])}
}
export function closeFile(p: Draft, path: string): Draft {
  if (p.tabs.length < 2) return p
  const index = p.tabs.indexOf(path)
  const tabs = p.tabs.filter(tab => tab !== path)
  return {...p, tabs, active: p.active === path ? tabs[Math.max(0, index - 1)] : p.active}
}
export function selectEntry(p: Draft, path: string): Draft {
  if (!path.endsWith('.py') || !has(p.files, path)) throw Error('请选择项目中的 Python 文件作为运行入口。')
  return {...p, entry: path}
}
export function writeFile(p: Draft, path: string, value: string): Draft {
  if (!has(p.files, path) || p.files[path] === value) return p
  return {...p, files: {...p.files, [path]: value}}
}
export function createPath(p: Draft, raw: string, kind: ItemKind): Draft {
  const path = raw.trim()
  validatePath(path, kind)
  if (has(p.files, path) || p.folders.includes(path)) throw Error('这个路径已经存在。')
  if (kind === 'folder') return normalize({...p, folders: [...p.folders, path]})
  return normalize({...p, files: {...p.files, [path]: ''}, active: path, tabs: [...p.tabs, path]})
}
export function renamePath(p: Draft, path: string, raw: string, kind: ItemKind): Draft {
  const next = raw.trim()
  validatePath(next, kind)
  if (next === path) return p
  if (has(p.files, next) || p.folders.includes(next)) throw Error('目标路径已经存在。')
  if (kind === 'folder' && under(next, path)) throw Error('文件夹不能移入自身内部。')
  const remap = (s: string) => (kind === 'folder' ? under(s, path) : s === path) ? next + s.slice(path.length) : s
  const files = Object.fromEntries(Object.entries(p.files).map(([key, code]) => [remap(key), code]))
  return normalize({...p, files, folders: p.folders.map(remap), tabs: p.tabs.map(remap), active: remap(p.active), entry: remap(p.entry)})
}
export function removePath(p: Draft, path: string, kind: ItemKind): Draft {
  const keep = (value: string) => kind === 'folder' ? !under(value, path) : value !== path
  const files = Object.fromEntries(Object.entries(p.files).filter(([key]) => keep(key)))
  if (!Object.keys(files).length) throw Error('项目需要至少一个文件。请先新建文件，再删除此项。')
  return normalize({...p, files, folders: p.folders.filter(keep), tabs: p.tabs.filter(keep)})
}
export function importSources(p: Draft, additions: Files): Draft {
  const paths = Object.keys(additions)
  if (!paths.length) throw Error('请选择源码文件。')
  const untouched = Object.keys(p.files).length === 1 && p.files['main.py'] === '' && !p.folders.length
  const existing = untouched ? {} : p.files
  const collision = paths.find(path => has(existing, path) || p.folders.includes(path))
  if (collision) throw Error('路径已存在：' + collision + '。可以先重命名原文件。')
  const files = {...existing, ...additions}
  const tooLarge = syncLimit(files)
  if (tooLarge) throw Error(tooLarge)
  return normalize({...p, files, active: paths[0], tabs: [...p.tabs, paths[0]]})
}
export function searchProject(p: Draft, term: string) {
  const q = term.trim().toLowerCase()
  const results: {path: string; line: number; text: string}[] = []
  if (!q) return results
  for (const [path, code] of Object.entries(p.files).sort(([a], [b]) => a.localeCompare(b))) {
    const before = results.length
    for (const [i, line] of code.split(/\r?\n/).entries()) {
      if (line.toLowerCase().includes(q)) results.push({path, line: i + 1, text: line.trim()})
      if (results.length >= 100) return results
    }
    if (results.length === before && path.toLowerCase().includes(q)) results.push({path, line: 1, text: '文件名匹配'})
    if (results.length >= 100) break
  }
  return results
}
export function snapshot(p: Pick<Draft, 'name' | 'files'>) {
  return JSON.stringify([p.name, Object.entries(p.files).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)])
}
export function acknowledge(p: Draft, remote: RemoteProject): Draft {
  return {...p, remote: {id: remote.id, revision: remote.revision, base: snapshot(remote)}}
}
export const needsSync = (p: Draft) => !p.remote || p.remote.base !== snapshot(p)
export function fromRemote(remote: RemoteProject): Draft {
  const project = importProject(remote, remote.name)
  return acknowledge({...project, key: remote.id}, remote)
}
