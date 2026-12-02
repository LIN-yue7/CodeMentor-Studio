"""Run a frozen virtual project with independently reset input, state and assertions."""

import hashlib
import json
import re
import time
from collections.abc import Mapping, Sequence

from app.services.project_interpreter import MAX_OUTPUT, Machine, ResourceLimit, Source, Unsupported

MAX_CASES = 12
MAX_STDIN_LINES = 32
MAX_STDIN_CHARS = 512
MAX_SUITE_SECONDS = 2.5
EXECUTION_KIND = 'restricted-ast-interpreter'
BOUNDARY = '仅记录选定入口、已加载的项目文件和本次输入在受限 Python 解释器中的行为。'
COMPARISON = '按字符比较，CRLF 视为 LF。非空预期末行可省略 print 产生的一个换行，其余空白均参与比较。'


def validate_stdin(lines):
    if isinstance(lines, (str, bytes)) or not isinstance(lines, Sequence):
        raise ValueError('标准输入须为按行排列的字符串数组')
    if len(lines) > MAX_STDIN_LINES:
        raise ValueError(f'每次最多提供 {MAX_STDIN_LINES} 行输入')
    if any(type(line) is not str or len(line) > MAX_STDIN_CHARS or '\n' in line or '\r' in line
           for line in lines):
        raise ValueError(f'每项必须是最多 {MAX_STDIN_CHARS} 字的单行文本')
    return tuple(lines)


def checked_source(files, entry):
    if not isinstance(files, Mapping) or not 1 <= len(files) <= 30 or type(entry) is not str:
        raise ValueError('请提供 1–30 个项目文件和有效入口')
    size = 0
    for path, code in files.items():
        if (type(path) is not str or type(code) is not str or len(path) > 160
                or not re.fullmatch(r'[\w./ -]+', path)
                or any(not part or part.startswith('.') for part in path.split('/'))):
            raise ValueError('项目包含无效的虚拟文件路径或内容')
        if len(code) > 50000:
            raise ValueError('项目源码超过 50 KB')
        size += len(code.encode('utf-8'))
        if size > 50000:
            raise ValueError('项目源码超过 50 KB')
    if entry not in files:
        raise ValueError('运行入口不在当前项目快照中')
    source = Source(files, entry)
    fingerprint = hashlib.sha256(json.dumps(dict(source.files), sort_keys=True).encode()).hexdigest()
    return source, fingerprint


def _trial(source, fingerprint, stdin, deadline):
    machine = Machine(source, stdin, deadline=deadline)
    status, error = 'completed', None
    try:
        machine.spend()
        if not source.entry.endswith('.py'):
            raise Unsupported('运行目前仅支持 Python 文件')
        machine.module(source.entry, '__main__')
        machine.spend()
    except SyntaxError as exc:
        status = 'syntax-error'
        machine.syntax_status = 'error'
        machine.location = {'path': exc.filename or source.entry, 'line': exc.lineno or 1,
                            'column': max(1, exc.offset or 1)}
        error = {**machine.location, 'type': type(exc).__name__, 'message': exc.msg}
    except Unsupported as exc:
        status = 'unsupported'
        error = {**machine.location, 'type': type(exc).__name__, 'message': str(exc)}
    except RecursionError:
        status = 'unsupported'
        error = {**machine.location, 'type': ResourceLimit.__name__, 'message': '表达式或调用过深'}
    except (ArithmeticError, LookupError, TypeError, ValueError, EOFError, NameError,
            AttributeError, ImportError) as exc:
        status = 'runtime-error'
        error = {**machine.location, 'type': type(exc).__name__, 'message': str(exc)[:500]}
    if error:
        machine.record('error', type=error['type'], message=error['message'])
    receipt = {
        'entry': source.entry, 'entry_path': source.entry, 'buffer_hash': fingerprint,
        'execution_kind': EXECUTION_KIND, 'boundary': BOUNDARY, 'status': status,
        'run_status': status, 'syntax_status': machine.syntax_status, 'assertion_status': 'not-checked',
        'stdout': machine.stdout, 'error': error, 'location': machine.last_output,
        'trace': machine.trace + list(machine.tail), 'trace_truncated': machine.trace_truncated,
        'steps': machine.steps,
    }
    return receipt, machine.output_spans


def execute_trial(files: Mapping[str, str], entry: str, stdin: Sequence[str] = ()) -> dict:
    """Actually execute this bounded snapshot once, without a test oracle, database or I/O.

    Input is a sequence of lines without terminators. A malformed request raises ValueError.
    Execution errors, unavailable features and exhausted resources produce structured receipts.
    """
    source, fingerprint = checked_source(files, entry)
    receipt, _ = _trial(source, fingerprint, validate_stdin(stdin), time.monotonic() + MAX_SUITE_SECONDS)
    return receipt


def output_matches(actual, expected):
    actual = actual.replace('\r\n', '\n')
    expected = expected.replace('\r\n', '\n')
    return (actual == expected or bool(expected) and not expected.endswith('\n')
            and actual == expected + '\n')


def mismatch_detail(actual, expected, spans):
    raw = actual
    actual, expected = (value.replace('\r\n', '\n') for value in (raw, expected))
    offset = next((i for i, (a, b) in enumerate(zip(actual, expected)) if a != b),
                  min(len(actual), len(expected)))
    prefix = actual[:offset]
    line, column = prefix.count('\n') + 1, offset - prefix.rfind('\n')
    # Trace the first differing character back through CRLF normalization to the
    # print/input prompt that emitted it. Missing output has no source location.
    raw_index = 0
    for _ in prefix:
        raw_index += 2 if raw.startswith('\r\n', raw_index) else 1
    location = next((position for end, position in spans if raw_index < end), None)
    return f'标准输出第 {line} 行第 {column} 个字符与预期不同。', location


def run_project(files, entry, stdin, cases):
    source, fingerprint = checked_source(files, entry)
    deadline = time.monotonic() + MAX_SUITE_SECONDS
    totals = {'total': len(cases), 'passed': 0, 'failed': 0, 'not_checked': 0}
    if not cases:
        result, _ = _trial(source, fingerprint, validate_stdin(stdin), deadline)
        return {**result, 'totals': totals, 'cases': [], 'comparison': COMPARISON}
    if len(cases) > MAX_CASES:
        raise ValueError(f'每次最多运行 {MAX_CASES} 个用例')
    results = []
    for case in cases:
        expected = case['expected_stdout']
        if type(expected) is not str or len(expected) > MAX_OUTPUT:
            raise ValueError('预期输出超过上限')
        inputs = validate_stdin(case['stdin'])
        trial, spans = _trial(source, fingerprint, inputs, deadline)
        actual, error = trial['stdout'], trial['error']
        assertion = 'not-checked'
        location = trial['location']
        if trial['run_status'] == 'completed':
            assertion = 'passed' if output_matches(actual, expected) else 'failed'
            status = assertion
            reason = None
            if status == 'failed':
                reason, location = mismatch_detail(actual, expected, spans)
        else:
            status = 'failed' if trial['run_status'] == 'runtime-error' else 'not-checked'
            reason = error['type'] + ' · ' + error['message']
            location = {key: error[key] for key in ('path', 'line', 'column')}
        totals[status.replace('-', '_')] += 1
        results.append({
            'name': case['name'], 'stdin': list(inputs), 'expected_stdout': expected,
            'actual_stdout': actual, 'status': status, 'assertion_status': assertion,
            'run_status': trial['run_status'], 'syntax_status': trial['syntax_status'],
            'failure_reason': reason, 'error': error, 'location': location, 'trace': trial['trace'],
            'trace_truncated': trial['trace_truncated'], 'steps': trial['steps'],
        })
    selected = next((r for r in results if r['error']),
                    next((r for r in results if r['status'] != 'passed'), results[0]))
    if selected['error']:
        status = selected['run_status']
    else:
        status = 'tests-failed' if totals['failed'] else 'tests-passed'
    if any(r['assertion_status'] == 'failed' for r in results):
        assertion_status = 'failed'
    else:
        assertion_status = 'passed' if totals['passed'] == len(results) else 'not-checked'
    return {
        'entry': entry, 'entry_path': entry, 'buffer_hash': fingerprint, 'status': status,
        'run_status': selected['run_status'], 'syntax_status': selected['syntax_status'],
        'assertion_status': assertion_status, 'execution_kind': EXECUTION_KIND, 'boundary': BOUNDARY,
        'comparison': COMPARISON, 'stdout': selected['actual_stdout'], 'error': selected['error'],
        'location': selected['location'], 'selected_case': results.index(selected),
        'trace': selected['trace'], 'trace_truncated': selected['trace_truncated'],
        'steps': selected['steps'], 'totals': totals, 'cases': results,
    }


def compact_evidence(result):
    """The AI receives digest-bound facts and compact examples from completed local runs."""
    compact = {key:result[key] for key in ('buffer_hash', 'entry_path', 'execution_kind',
                                           'status', 'run_status', 'syntax_status', 'assertion_status',
                                           'totals', 'error', 'location', 'boundary')}
    compact['stdout'] = result['stdout'][:400]
    compact['stdout_truncated'] = len(result['stdout']) > 400
    compact['cases'] = []
    for case in result['cases']:
        compact['cases'].append({
            **{key:case[key] for key in ('name', 'status', 'assertion_status', 'run_status', 'location')},
            'expected_stdout': case['expected_stdout'][:180], 'actual_stdout': case['actual_stdout'][:180],
            'expected_stdout_truncated': len(case['expected_stdout']) > 180,
            'actual_stdout_truncated': len(case['actual_stdout']) > 180,
            'stdin': [line[:80] for line in case['stdin'][:4]],
            'stdin_truncated': len(case['stdin']) > 4 or any(len(line) > 80 for line in case['stdin']),
        })
    compact['trace'] = [{k:v for k, v in item.items() if k not in ('locals', 'values')}
                        for item in result['trace'][-12:]]
    compact['trace_truncated'] = result['trace_truncated'] or len(result['trace']) > 12
    return compact
