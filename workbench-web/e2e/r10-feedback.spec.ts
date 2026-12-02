import {expect, test, type Page} from '@playwright/test'
import {mkdir} from 'node:fs/promises'
import {join} from 'node:path'

test.use({viewport: {width: 1440, height: 900}})

async function writeCode(page: Page, code: string) {
  const editor = page.getByRole('textbox', {name: 'Python 代码'})
  await editor.click(); await editor.press('ControlOrMeta+a')
  await page.keyboard.insertText(code)
  await expect(editor.locator('.cm-line').last()).toHaveText(code.split('\n').at(-1)!)
}
async function capture(page: Page, filename: string) {
  const dir = process.env.R10_FEEDBACK_SCREENSHOTS
  if (!dir) return
  await mkdir(dir, {recursive: true})
  await page.screenshot({path: join(dir, filename + '.png'), animations: 'disabled'})
}
test.beforeEach(async ({page}) => {
  await page.goto('/')
  await expect(page.getByTestId('studio-r10')).toBeVisible()
  await expect(page.locator('.r10f-connection i')).toHaveClass('is-connected', {timeout: 14000})
})

test('a new draft exposes a parser error at the exact line and rechecks the edit', async ({page}) => {
  const code = 'def recorded_score(value):\n    if value is not None\n        return value\n    return 8\n\nprint(recorded_score(0))'
  await writeCode(page, code)
  const local = page.locator('#r10f-panel-local')
  const issue = local.locator('.r10f-finding').first()
  await expect(issue.getByText('解析器证据')).toBeVisible()
  await expect(issue.locator('.r10f-location')).toContainText('L2')
  await expect(issue.locator('.r10f-source').first()).toContainText('if value is not None')
  await capture(page, '05-编辑时的解析器证据-1440x900')
  await writeCode(page, code.replace('is not None\n', 'is not None:\n'))
  await expect(local.getByRole('heading', {name: '当前文件语法可解析'})).toBeVisible()
  await expect(local.getByText(/上个版本的语法问题已通过复查/)).toBeVisible()
})

test('successful execution remains unasserted until named tests expose the zero-default bug', async ({page}) => {
  await writeCode(page, 'def recorded_score(score):\n    return score or 8\n\nscore = int(input())\nprint(recorded_score(score))')
  await page.getByRole('tab', {name: '运行与测试'}).click()
  const pane = page.locator('#r10f-panel-run')
  await pane.getByRole('textbox', {name: '标准输入', exact: true}).fill('0')
  await pane.getByRole('button', {name: '运行', exact: true}).click()
  await expect(pane.locator('.r10f-output')).toHaveText('8')
  await expect(pane.getByText('未设预期，业务逻辑待验证')).toBeVisible()
  await pane.getByRole('button', {name: '测试用例', exact: true}).click()
  for (const [name, input, expected] of [['合法零分', '0', '0'], ['普通成绩', '7', '7']]) {
    await pane.getByRole('button', {name: '添加用例', exact: false}).click()
    await pane.getByRole('textbox', {name: '用例名称'}).fill(name)
    await pane.getByRole('textbox', {name: '用例输入'}).fill(input)
    await pane.getByRole('textbox', {name: '预期输出'}).fill(expected)
  }
  await pane.getByRole('button', {name: '运行测试', exact: true}).click()
  await expect(pane.getByText('2 个用例 · 1 通过 · 1 失败')).toBeVisible()
  const diff = pane.locator('.r10f-compare')
  await expect(diff.locator('> div').nth(0)).toContainText('0')
  await expect(diff.locator('> div').nth(1)).toContainText('8')
  await capture(page, '06-零分反例的预期与实际-1440x900')
  await page.reload()
  await page.getByRole('tab', {name: '运行与测试'}).click()
  const selection = pane.getByRole('combobox', {name: '选择要编辑的用例'})
  await expect(selection.locator('option')).toHaveCount(2)
})

test('the interpreter supplies an out-of-range access and the recorded frame jumps between files', async ({page}) => {
  await writeCode(page, 'from ledger import total\n\nprint(total([4, 9]))')
  await page.getByRole('button', {name: '新建文件', exact: true}).click()
  await page.getByRole('textbox', {name: '文件路径'}).fill('ledger.py')
  await page.getByRole('dialog').getByRole('button', {name: '创建', exact: true}).click()
  await writeCode(page, 'def total(rows):\n    subtotal = 0\n    for i in range(len(rows) + 1):\n        subtotal = subtotal + rows[i]\n    return subtotal')
  await page.getByRole('tab', {name: 'main.py', exact: true}).click()
  await page.getByRole('button', {name: '运行入口', exact: true}).click()
  const pane = page.locator('#r10f-panel-run')
  await expect(pane.locator('.r10f-error-detail')).toContainText('IndexError')
  const trace = pane.locator('.r10f-trace')
  await trace.locator('summary').click()
  const slider = trace.getByRole('slider', {name: '选择执行帧'})
  await slider.focus(); await slider.press('End'); await slider.press('ArrowLeft')
  await expect(trace.locator('.r10f-frame-value')).toContainText('下标 2 / 长度 2')
  await trace.locator('.r10f-location').click()
  await expect(page.getByRole('tab', {name: 'ledger.py', exact: true})).toHaveAttribute('aria-selected', 'true')
  await expect(trace.locator('.r10f-location')).toContainText('L4')
  await expect(trace.locator('.r10f-vars')).toContainText('subtotal')
  await trace.scrollIntoViewIfNeeded()
  await capture(page, '07-跨文件下标与真实变量轨迹-1440x900')
  await trace.getByRole('button', {name: '下一帧'}).click()
  await expect(trace.locator('.r10f-frame-value')).toContainText('list index out of range')
})

test('model context is readable before consent and no model request runs on its own', async ({page}) => {
  let external = 0
  page.on('request', req => {if (req.url().endsWith('/review-stream')) external++})
  await writeCode(page, 'def first(values):\n    return values[0]\n\nprint(first([]))')
  await page.getByRole('tab', {name: '项目 AI', exact: true}).click()
  const pane = page.locator('#r10f-panel-ai')
  await pane.getByRole('textbox', {name: '本次问题'}).fill('空列表经过这个函数时，哪一行会中断？请说明如何验证修改。')
  await pane.getByRole('button', {name: '预览发送内容'}).click()
  await expect(pane.locator('.r10f-preview-code')).toContainText('return values[0]')
  await expect(pane.getByRole('button', {name: '确认发送并请求 AI 指导'})).toBeDisabled()
  await expect(pane.getByRole('checkbox', {name: '允许向已配置的模型发送本项目上下文'})).not.toBeChecked()
  await capture(page, '08-AI发送前的真实上下文预览-1440x900')
  expect(external).toBe(0)
})

test('a simulated model receipt allows explicit test adoption, patch approval and guarded undo', async ({page}) => {
  const original = 'def recorded_score(score):\n    return score or 8\n\nprint(recorded_score(0))'
  await writeCode(page, original)
  await page.getByRole('tab', {name: '项目 AI', exact: true}).click()
  const ai = page.locator('#r10f-panel-ai')
  await ai.getByRole('textbox', {name: '本次问题'}).fill('题目要求合法 0 分按 0 打印。请给出补丁和边界用例。')
  const prepared = page.waitForResponse(r => r.url().endsWith('/review-preview'))
  await ai.getByRole('button', {name: '预览发送内容'}).click()
  const snapshot = await (await prepared).json()
  let runs = 0
  page.on('request', req => {if (req.url().endsWith('/runs')) runs++})
  await page.route('**/review-stream', route => route.fulfill({
    contentType: 'application/x-ndjson', body: JSON.stringify({event: 'completed', data: {
      status: 'accepted', mode: 'simulated', model: '界面验收固定响应', buffer_hash: snapshot.buffer_hash,
      patch_check: {status: 'review-required', reason: 'output-changed'},
      review: {explanation: '模拟教学回答。', hints: ['检查默认值的触发条件。'],
        citations: [{path: 'main.py', line: 2, quote: '    return score or 8'}],
        patches: [{path: 'main.py', line: 2, before: '    return score or 8',
          after: '    return score if score is not None else 8', reason: '仅缺失时返回默认值。'}],
        case_suggestions: [{name: '零分有效', stdin: [], expected_stdout: '0', reason: '任务规定合法零分按零打印。'}]},
    }}) + '\n',
  }))
  await ai.getByLabel('允许向已配置的模型发送本项目上下文').check()
  await ai.getByRole('button', {name: '确认发送并请求 AI 指导'}).click()
  await expect(ai.locator('.r10f-review')).toContainText('模拟模型')
  await ai.getByRole('button', {name: '加入测试草稿'}).click()
  const runPane = page.locator('#r10f-panel-run')
  await expect(runPane.getByRole('textbox', {name: '预期输出'})).toHaveValue('0')
  expect(runs).toBe(0)
  await page.getByRole('tab', {name: '项目 AI', exact: true}).click()
  await ai.getByRole('button', {name: '批准并应用到草稿'}).click()
  await expect(page.getByRole('textbox', {name: 'Python 代码'})).toContainText('score is not None')
  await ai.getByRole('button', {name: '撤回上次 AI 修改'}).click()
  await expect(page.getByRole('textbox', {name: 'Python 代码'})).toContainText('score or 8')
})

test('an old model response cannot attach a proposed patch after another edit', async ({page}) => {
  await writeCode(page, 'print(1)')
  await page.getByRole('tab', {name: '项目 AI', exact: true}).click()
  const ai = page.locator('#r10f-panel-ai')
  const prepared = page.waitForResponse(r => r.url().endsWith('/review-preview'))
  await ai.getByRole('button', {name: '预览发送内容'}).click()
  const snapshot = await (await prepared).json()
  let release!: () => void
  const hold = new Promise<void>(done => {release = done})
  let started!: () => void
  const waiting = new Promise<void>(done => {started = done})
  let delivered!: () => void
  const finished = new Promise<void>(done => {delivered = done})
  await page.route('**/review-stream', async route => {
    started(); await hold
    await route.fulfill({contentType: 'application/x-ndjson', body: JSON.stringify({
      event: 'completed', data: {status: 'accepted', mode: 'simulated', buffer_hash: snapshot.buffer_hash,
        review: {explanation: '过期旧结果', hints: ['旧版本。'], citations: [], patches: []}},
    }) + '\n'}).catch(() => {})
    delivered()
  })
  await ai.getByLabel('允许向已配置的模型发送本项目上下文').check()
  await ai.getByRole('button', {name: '确认发送并请求 AI 指导'}).click()
  await waiting
  try {await writeCode(page, 'print(2)')} finally {release()}
  await finished
  await expect(ai.locator('.r10f-review')).toHaveCount(0)
  await expect(ai.getByRole('button', {name: '确认发送并请求 AI 指导'})).toHaveCount(0)
  await expect(ai.getByRole('button', {name: '预览发送内容'})).toBeEnabled()
})

test('main Run falls back to isolated CPython with the same input and test cases, and the coach receives its receipt', async ({page}) => {
  test.setTimeout(90000)
  await writeCode(page, 'import json\nprint(json.loads(input())["value"])')
  await page.getByRole('tab', {name: '运行与测试'}).click()
  const pane = page.locator('#r10f-panel-run')
  await pane.getByRole('textbox', {name: '标准输入', exact: true}).fill('{"value": 19}')
  const saved = page.waitForResponse(r => r.url().endsWith('/runs/browser'), {timeout: 40000})
  await page.getByRole('button', {name: '运行入口', exact: true}).click()
  expect(await (await saved).json()).toEqual({evidence_saved: true})
  await expect(pane.locator('.r10f-evidence')).toHaveText('浏览器 CPython 实跑')
  await expect(pane.locator('.r10f-output')).toHaveText('19')
  await pane.getByRole('button', {name: '测试用例', exact: true}).click()
  for (const [input, expected] of [['{"value": 0}', '0'], ['{"value": 11}', '12']]) {
    await pane.getByRole('button', {name: /添加用例/}).click()
    await pane.getByRole('textbox', {name: '用例输入'}).fill(input)
    await pane.getByRole('textbox', {name: '预期输出'}).fill(expected)
  }
  await pane.getByRole('button', {name: '运行测试', exact: true}).click()
  await expect(pane.getByText('2 个用例 · 1 通过 · 1 失败')).toBeVisible({timeout: 40000})
  await expect(pane.locator('.r10f-compare .r10f-stdout').last()).toHaveText('11')
  await page.getByRole('tab', {name: /指导/}).click()
  await expect(page.getByText('本版本按已指定的 2 个用例执行，其中 1 个符合预期。')).toBeVisible()
})

test('moving the caret keeps an in-flight review and shows the before/after case receipt', async ({page})=>{
  await writeCode(page, 'x=1\nprint(x)')
  await page.getByRole('tab',{name:'项目 AI',exact:true}).click()
  const ai=page.locator('#r10f-panel-ai')
  await ai.getByLabel('允许向已配置的模型发送本项目上下文').check()
  let release!:()=>void
  const reply=new Promise<void>(r=>{release=r})
  await page.route('**/review-stream',async route=>{
    await reply
    await route.fulfill({contentType:'application/x-ndjson',body:JSON.stringify({event:'completed',data:{
      status:'accepted',mode:'simulated',review:{explanation:'验证回执',hints:[],citations:[]},
      patch_check:{status:'sampled',reason:'confirmed-cases-pass',case_results:[{name:'零值',before:'failed',after:'passed',expected:'0',actual:'0'}]}
    }})+'\n'})
  })
  const started=page.waitForRequest(r=>r.url().endsWith('/review-stream'))
  await ai.getByRole('button',{name:'发送给 AI',exact:true}).click()
  await started
  await page.locator('.cm-line').first().click()
  release()
  await expect(ai.getByText('已确认的测试用例全部通过。')).toBeVisible()
  await expect(ai.getByRole('row',{name:/零值.*失败.*通过/})).toBeVisible()
  await capture(page,'09-中文用例对照-模拟模型界面回归')
})
