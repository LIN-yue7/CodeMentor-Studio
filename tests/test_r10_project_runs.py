"""Regression cases for execution facts, exact output and bounded trace evidence."""
from fastapi.testclient import TestClient

from app.workbench import create_workbench


def test_zero_is_a_failed_assertion_even_when_program_completes():
    with TestClient(create_workbench()) as client:
        client.post('/api/session')
        project = client.post('/api/projects', json={'name': '成绩'}).json()
        result = client.post(f"/api/projects/{project['id']}/runs", json={
            'files': {'main.py': 'from score import pick\nprint(pick(int(input())))',
                      'score.py': 'def pick(x):\n    return x or 8'},
            'entry': 'main.py',
            'cases': [{'name': '普通', 'stdin': ['7'], 'expected_stdout': '7'},
                      {'name': '零分', 'stdin': ['0'], 'expected_stdout': '0'}],
        })
        assert result.status_code == 200, result.text
        body = result.json()
        assert body['status'] == 'tests-failed'
        assert body['run_status'] == 'completed' and body['syntax_status'] == 'ok'
        assert body['totals'] == {'total': 2, 'passed': 1, 'failed': 1, 'not_checked': 0}
        assert body['error'] is None
        assert body['cases'][1]['actual_stdout'] == '8\n'
        assert body['cases'][1]['expected_stdout'] == '0'
        assert body['cases'][1]['assertion_status'] == 'failed'
        assert body['cases'][1]['location']['path'] == 'main.py'
        assert body['cases'][1]['failure_reason']


def test_unasserted_run_and_real_cross_file_failure_trace():
    from app.services.project_verification import execute_trial

    result = execute_trial({
        'src/start.py': 'from totals import collect\nprint(collect([4, 6]))',
        'src/totals.py': ('def collect(cells):\n    score = 0\n    for i in range(len(cells) + 1):\n'
                          '        if cells[i] is not None:\n            score += cells[i]\n    return score'),
    }, 'src/start.py')
    assert result['status'] == 'runtime-error'
    assert result['assertion_status'] == 'not-checked' and result['syntax_status'] == 'ok'
    assert result['error']['type'] == 'IndexError'
    assert (result['error']['path'], result['error']['line']) == ('src/totals.py', 4)
    trace = result['trace']
    loop = [step for step in trace if step['event'] == 'loop']
    assert [step['value'] for step in loop] == [0, 1, 2]
    assert [step['locals']['score'] for step in loop] == [0, 4, 10]
    assert [step['value'] for step in trace if step['event'] == 'condition'] == [True, True]
    assert trace[-2]['event'] == 'subscript' and trace[-2]['index'] == trace[-2]['length'] == 2
    assert trace[-1]['event'] == 'error' and trace[-1]['locals']['i'] == 2


def test_cases_reset_globals_and_mutable_defaults_and_preserve_stdout():
    from app.services.project_runs import run_project

    program = ('def remember(items=[]):\n    items.append(input())\n    return len(items)\n'
               'print("n", remember(), sep="=", end="  \\n")')
    results = run_project({'main.py': program}, 'main.py', [], [
        {'name': 'first', 'stdin': [''], 'expected_stdout': 'n=1  '},
        {'name': 'exact-newline', 'stdin': ['a'], 'expected_stdout': 'n=1  \r\n'},
        {'name': 'trailing-spaces-matter', 'stdin': ['b'], 'expected_stdout': 'n=1'},
        {'name': 'extra-newline-matters', 'stdin': ['c'], 'expected_stdout': 'n=1  \n\n'},
    ])
    assert [r['actual_stdout'] for r in results['cases']] == ['n=1  \n'] * 4
    assert [r['status'] for r in results['cases']] == ['passed', 'passed', 'failed', 'failed']
    assert results['totals']['passed'] == results['totals']['failed'] == 2
    assert results['error'] is None


def test_input_eof_is_distinct_from_completed_empty_output_and_blank_line():
    from app.services.project_runs import run_project

    result = run_project({'m.py': 'if input():\n    print()'}, 'm.py', [], [
        {'name': 'empty text', 'stdin': [''], 'expected_stdout': ''},
        {'name': 'printed blank line', 'stdin': ['a'], 'expected_stdout': ''},
        {'name': 'missing stdin', 'stdin': [], 'expected_stdout': ''},
    ])
    empty, blank, missing = result['cases']
    assert empty['status'] == 'passed' and empty['actual_stdout'] == ''
    assert blank['status'] == 'failed' and blank['actual_stdout'] == '\n'
    assert missing['run_status'] == 'runtime-error' and missing['error']['type'] == 'EOFError'
    assert missing['assertion_status'] == 'not-checked' and result['error']['line'] == 1


def test_runtime_and_syntax_statuses_and_malformed_inputs():
    from app.services.project_verification import execute_trial

    normal = execute_trial({'m.py': 'n = int(input("n? "))\nprint(n / 2, n // 2)'}, 'm.py', ['5'])
    assert normal['stdout'] == 'n? 2.5 2\n' and normal['status'] == 'completed'
    bad = execute_trial({'m.py': 'print(3 / 0)'}, 'm.py')
    assert bad['error']['type'] == 'ZeroDivisionError' and bad['syntax_status'] == 'ok'
    syntax = execute_trial({'m.py': 'from calc import f', 'calc.py': 'def f():\n  break'}, 'm.py')
    assert syntax['run_status'] == 'syntax-error' and syntax['syntax_status'] == 'error'
    assert (syntax['error']['path'], syntax['error']['line']) == ('calc.py', 2)
    js = execute_trial({'start.js': '1'}, 'start.js')
    assert js['status'] == 'unsupported' and js['syntax_status'] == 'not-checked'


def test_resource_bounds_keep_terminal_evidence_and_module_scope():
    from app.services.project_verification import execute_trial

    result = execute_trial({'m.py': 'i = 0\nwhile True:\n    i += 1'}, 'm.py')
    assert result['run_status'] == 'unsupported' and result['error']['type'] == 'ResourceLimit'
    assert result['trace_truncated'] and len(result['trace']) <= 160
    assert result['trace'][-1]['event'] == 'error'
    for code in ['import math', 'import os', 'open("private")',
                 'print("x" * 99999999)', 'print(2 ** 9999999)']:
        restricted = execute_trial({'m.py': code}, 'm.py')
        assert restricted['run_status'] == 'unsupported' and not restricted['stdout']
    unbound = execute_trial({'m.py': 'x=5\ndef f():\n    print(x)\n    x=0\nf()'}, 'm.py')
    assert unbound['error']['type'] == 'UnboundLocalError' and unbound['stdout'] == ''


def test_virtual_project_validation_and_session_isolation():
    with TestClient(create_workbench()) as client:
        client.post('/api/session')
        project = client.post('/api/projects', json={'name': 'owner'}).json()
        url = f"/api/projects/{project['id']}/runs"
        body = {'files': {'m.py': 'print(input())'}, 'entry': 'm.py', 'stdin': ['draft']}
        result = client.post(url, json=body)
        assert result.status_code == 200 and result.json()['stdout'] == 'draft\n'
        assert result.json()['assertion_status'] == 'not-checked' and result.json()['totals']['total'] == 0
        assert client.get('/api/projects/' + project['id']).json()['files'] == {'main.py': ''}
        for update in [{'entry': 'gone.py'}, {'files': {'../m.py': ''}}, {'stdin': ['a\nb']},
                       {'cases': [{'name': 'x', 'stdin': [], 'expected_stdout': ''}] * 13}]:
            assert client.post(url, json={**body, **update}).status_code == 422
        client.cookies.clear()
        assert client.post(url, json=body).status_code == 401
        client.post('/api/session')
        assert client.post(url, json=body).status_code == 404


def test_new_inputs_change_the_result_in_real_functions_and_while_loops():
    from app.services.project_verification import execute_trial

    files = {'entry.py': ('from grades import weigh as calculate\n'
                          'scores = list(map(int, input().split()))\nprint(calculate(scores))'),
             'grades.py': ('def weigh(xs: list[int]) -> int:\n    total = 0\n    i = 0\n'
                           '    while i < len(xs):\n        total += xs[i] * (i + 1)\n'
                           '        i += 1\n    return total')}
    one = execute_trial(files, 'entry.py', ['1 -2 5'])
    two = execute_trial(files, 'entry.py', ['7 3'])
    assert (one['stdout'], two['stdout']) == ('12\n', '13\n')
    assert one['buffer_hash'] == two['buffer_hash']
    assert any(x['event'] == 'return-value' and x['value'] == 12 and x['path'] == 'grades.py'
               for x in one['trace'])


def test_mismatch_locates_the_print_that_emitted_the_first_difference():
    from app.services.project_runs import run_project

    results = run_project({'a.py': 'print("first")\nprint("second")'}, 'a.py', [], [
        {'name': 'first', 'stdin': [], 'expected_stdout': 'wrong\nsecond'},
        {'name': 'second', 'stdin': [], 'expected_stdout': 'first\nwrong'},
    ])
    assert [c['location']['line'] for c in results['cases']] == [1, 2]
    assert all(c['error'] is None for c in results['cases'])


def test_bounded_conversion_and_iterator_nesting():
    from app.services.project_verification import execute_trial

    for program in ('print(round(3, -257))',
                    'v = [5]\nfor i in range(32):\n    v = map(int, v)\nprint(list(v))'):
        result = execute_trial({'x.py': program}, 'x.py')
        assert result['status'] == 'unsupported' and result['error']['type'] == 'ResourceLimit'


def test_browser_receipt_is_single_use_and_exposed_to_the_matching_mentor_snapshot(monkeypatch):
    from app.services.project_agent import _dispatch
    from app.services import project_workflow

    async def inspect_snapshot(tutor, owner, project_id, payload, data, snapshot):
        return _dispatch(snapshot, 'get_execution_result', {})

    monkeypatch.setattr(project_workflow, 'run_workflow', inspect_snapshot)
    with TestClient(create_workbench()) as client:
        client.post('/api/session')
        base = '/api/projects/' + client.post('/api/projects', json={'name': 'browser'}).json()['id']
        body = {'files': {'main.py': 'import json\nprint(input())'}, 'entry': 'main.py', 'stdin': ['a' * 100]}
        first = client.post(base + '/runs', json=body).json()
        retry = client.post(base + '/runs', json=body).json()
        receipt = {'run_id': first['browser_run_id'], 'entry': 'main.py', 'selected': 0,
                   'trials': [{'status': 'completed', 'syntax': 'ok', 'assertion': 'not-checked',
                               'stdout': 'a' * 400, 'stdout_truncated': True, 'error': None}],
                   'trace': [{'path': 'main.py', 'event': 'line', 'line': 2}], 'trace_truncated': False}
        assert client.post(base + '/runs/browser', json=receipt).json() == {'evidence_saved': False}
        receipt['run_id'] = retry['browser_run_id']
        assert client.post(base + '/runs/browser', json=receipt).json() == {'evidence_saved': True}
        assert client.post(base + '/runs/browser', json=receipt).json() == {'evidence_saved': False}
        client.post(base + '/privacy', json={'allow_external': True})
        review = {'revision': 0, 'files': body['files'], 'path': 'main.py', 'entry': 'main.py', 'coach_version': 'r10'}
        result = client.post(base + '/review', json=review).json()['result']
        assert result['execution_kind'] == 'browser-cpython' and result['stdout_truncated']
        assert result['stdin_truncated'] and result['stdin'] == ['a' * 80]
        assert result['trace'][0]['line'] == 2 and result['assertion_status'] == 'not-checked'
        review['files'] = {'main.py': 'print(2)'}
        assert client.post(base + '/review', json=review).json()['status'] == 'not-run'
