import test from 'node:test'
import assert from 'node:assert/strict'

const w = await import('../src/r10-workspace.ts').catch(() => ({}))
const make = () => {
  assert.equal(typeof w.newDraft, 'function', 'create an instantly editable project')
  return w.newDraft('练习')
}

test('first visit and recovered drafts open a real blank file without a server', () => {
  const p = make()
  assert.deepEqual(p.files, {'main.py': ''})
  assert.equal(p.active, 'main.py')
  assert.equal(p.entry, 'main.py')
  const edited = w.writeFile(p, 'main.py', 'print(0)')
  const store = w.restoreWorkspace(JSON.stringify({version: 1, current: p.key, projects: [edited]}))
  assert.equal(store.projects[0].files['main.py'], 'print(0)')
  assert.equal(store.current, p.key)
})

test('nested moves update tabs, active file, empty directories and run entry together', () => {
  let p = w.createPath(make(), '练习/空文件夹', 'folder')
  p = w.createPath(p, '练习/math.py', 'file')
  p = w.selectEntry(p, '练习/math.py')
  p = w.renamePath(p, '练习', 'src', 'folder')
  assert.equal(p.entry, 'src/math.py')
  assert.equal(p.active, 'src/math.py')
  assert.ok(p.tabs.includes('src/math.py'))
  assert.ok(p.folders.includes('src/空文件夹'))
  assert.throws(() => w.renamePath(p, 'src', 'src/nested', 'folder'))
  assert.throws(() => w.renamePath(p, 'src/math.py', 'main.py', 'file'))
  p = w.removePath(p, 'src', 'folder')
  assert.equal(p.entry, 'main.py')
  assert.equal(p.active, 'main.py')
  assert.deepEqual(p.tabs, ['main.py'])
})

test('search reports actual matched lines, source imports are atomic and safe', () => {
  let p = w.writeFile(make(), 'main.py', 'value = 0\nprint(value)\n')
  p = w.importSources(p, {'src/helper.py': 'def value():\n    return 8'})
  assert.deepEqual(w.searchProject(p, 'value').map(({path, line}) => [path, line]), [
    ['main.py', 1], ['main.py', 2], ['src/helper.py', 1],
  ])
  assert.throws(() => w.importSources(p, {'a.py': 'ok', 'main.py': 'overwrite'}))
  assert.throws(() => w.createPath(p, '../outside.py', 'file'))
  assert.throws(() => w.createPath(p, 'main.py/x.py', 'file'))
  assert.throws(() => w.createPath(p, 'unsafe.env', 'file'))
  assert.equal(p.files['main.py'], 'value = 0\nprint(value)\n')
})

test('export/import preserves workspace layout and creates a separate project identity', () => {
  let p = w.createPath(make(), '空目录', 'folder')
  p = w.createPath(p, 'helper.py', 'file')
  p = w.selectEntry(p, 'helper.py')
  const copy = w.importProject(w.exportProject(p), '导入项目')
  assert.notEqual(p.key, copy.key)
  assert.equal(copy.remote, null)
  assert.deepEqual(copy.files, p.files)
  assert.equal(copy.entry, 'helper.py')
  assert.equal(copy.active, 'helper.py')
  assert.ok(copy.folders.includes('空目录'))
  const old = w.importProject({name: 'R9 项目', id: 'untrusted', revision: 9, files: {'demo.py': 'pass'}}, '')
  assert.equal(old.entry, 'demo.py')
  assert.equal(old.remote, null)
})

test('importing a source into the untouched scratch opens that source as the runnable entry', () => {
  const direct = w.importSources(make(), {'main.py': 'print(1)'})
  assert.equal(direct.files['main.py'], 'print(1)')
  const named = w.importSources(make(), {'program.py': 'print(2)'})
  assert.equal(named.entry, 'program.py')
  assert.deepEqual(named.files, {'program.py': 'print(2)'})
})

test('late server receipts keep newer edits and updating one project leaves the other intact', () => {
  const p = w.writeFile(make(), 'main.py', 'print(1)')
  const current = w.writeFile(p, 'main.py', 'print(2)')
  const other = w.newDraft('另一个项目')
  const state = {version: 1, current: other.key, projects: [current, other]}
  const next = w.updateDraft(state, p.key, draft => w.acknowledge(draft, {
    id: p.key, name: p.name, revision: 1, files: p.files,
  }))
  assert.equal(next.current, other.key)
  assert.equal(next.projects[0].files['main.py'], 'print(2)')
  assert.equal(w.needsSync(next.projects[0]), true)
  assert.equal(next.projects[1], other)
})
