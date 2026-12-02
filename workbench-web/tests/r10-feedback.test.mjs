import {test} from 'node:test'
import assert from 'node:assert/strict'

const feedback = await import('../src/R10FeedbackState.ts').catch(() => ({}))
const files = {'main.py': 'print(input())'}

test('single runs preserve zero and explicitly entered empty stdin lines without creating assertions', () => {
  assert.equal(typeof feedback.buildRunRequest, 'function')
  assert.deepEqual(feedback.buildRunRequest(files, 'main.py', 'single', '0\r\n\r\n', []),
    {files, entry: 'main.py', stdin: ['0', '']})
  assert.deepEqual(feedback.buildRunRequest(files, 'main.py', 'single', '', []),
    {files, entry: 'main.py', stdin: []})
})

test('expected silence must be chosen and differs from an unspecified expectation', () => {
  assert.equal(typeof feedback.buildRunRequest, 'function')
  const draft = {id: 'b', name: '无输出分支', input: '', expected: null}
  assert.throws(() => feedback.buildRunRequest(files, 'main.py', 'tests', '', [draft]), /预期/)
  assert.deepEqual(feedback.buildRunRequest(files, 'main.py', 'tests', '', [{...draft, expected: ''}]),
    {files, entry: 'main.py', cases: [{name: '无输出分支', stdin: [], expected_stdout: ''}]})
})

test('invalid or oversized test data is surfaced while whitespace in a valid assertion is preserved', () => {
  assert.equal(typeof feedback.buildRunRequest, 'function')
  const draft = {id: 'a', name: '边界值', input: '0', expected: ' 0 \n'}
  assert.deepEqual(feedback.buildRunRequest(files, 'main.py', 'tests', '', [draft]).cases,
    [{name: '边界值', stdin: ['0'], expected_stdout: ' 0 \n'}])
  assert.throws(() => feedback.buildRunRequest(files, 'main.py', 'tests', '', []), /用例/)
  assert.throws(() => feedback.buildRunRequest(files, 'main.py', 'single', 'x'.repeat(513), []), /512/)
})

test('adding a proposed test preserves exact model stdin, including trailing empty input', () => {
  assert.equal(typeof feedback.draftFromSuggestion, 'function')
  const proposal = {name: '两个空行', stdin: ['', ''], expected_stdout: '', reason: '题目允许空行'}
  const draft = feedback.draftFromSuggestion(proposal)
  assert.deepEqual(feedback.buildRunRequest(files, 'main.py', 'tests', '', [draft]).cases,
    [{name: '两个空行', stdin: ['', ''], expected_stdout: ''}])
})
