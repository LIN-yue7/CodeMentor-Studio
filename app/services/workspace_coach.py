"""Local, source-bound teaching cues. All fields are derived from the current draft or a matching run."""
import ast
import hashlib
import json

from app.services.project_diagnostics import inspect_python
from app.services.project_retrieval import retrieve_project


def snapshot_id(files):
    return hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()


def simple_name(node, name):
    return isinstance(node, ast.Name) and node.id == name


def index_cues(path, code):
    """Recognize a direct indexing statement in a range(len(seq)+1) loop.

    Guarded accesses and dynamic bindings require investigation; never label a
    static pattern as an observed exception. Keep matches inside the loop body.
    """
    tree = ast.parse(code)
    for loop in ast.walk(tree):
        if not isinstance(loop, ast.For) or not isinstance(loop.target, ast.Name):
            continue
        call = loop.iter
        if not isinstance(call, ast.Call) or not simple_name(call.func, 'range') or len(call.args) != 1:
            continue
        bound = call.args[0]
        if not (isinstance(bound, ast.BinOp) and isinstance(bound.op, ast.Add)
                and isinstance(bound.right, ast.Constant) and type(bound.right.value) is int
                and bound.right.value == 1):
            continue
        length = bound.left
        if not (isinstance(length, ast.Call) and simple_name(length.func, 'len')
                and len(length.args) == 1 and isinstance(length.args[0], ast.Name)):
            continue
        seq, index = length.args[0].id, loop.target.id
        for statement in loop.body:
            # A prior mutation, branch or exit may change whether the access is reached.
            if not isinstance(statement, (ast.Expr, ast.Assign, ast.AugAssign)):
                break
            sub = next((n for n in ast.walk(statement) if isinstance(n, ast.Subscript)
                        and simple_name(n.value, seq) and simple_name(n.slice, index)), None)
            if sub:
                expr = f'{seq}[{index}]'
                yield dict(title='循环的最后一个下标需要核对', location={'path': path, 'line': sub.lineno},
                           summary=f'循环上界多取了一位。若序列长度保持不变，最后一次访问 {expr} 会越过末尾。',
                           principle=f'对于长度为 n 的列表，非负下标从 0 到 n−1。range 的右端不包含在内，所以 range(len({seq}) + 1) 会取到 len({seq})。',
                           hint=f'若目标是逐个访问元素，可将上界改为 range(len({seq}))。若需要额外一轮，再单独处理那一轮。',
                           example=f'for {index} in range(len({seq})):',
                           verification='先用两个元素观察每轮下标，再以空列表检查循环应执行几次。',
                           alternatives=[f'若无需下标，可直接遍历 {seq} 的元素。'], source='static', concept='index-bound')
                break
            if any(isinstance(n, (ast.Call, ast.NamedExpr, ast.Store)) for n in ast.walk(statement)):
                break


def runtime_issue(error):
    message = str(error.get('message', ''))[:300]
    kind = error.get('type') or message.partition(':')[0]
    if kind == 'IndexError':
        title, principle, hint, check = ('运行时访问了无效下标',
            '长度为 n 的序列允许非负下标 0 至 n−1。负下标从末尾起算，最小为 −n。',
            '在轨迹中比较失败那一步的下标和序列长度，然后核对生成下标的表达式。', '保留触发异常的输入，同时添加空序列和一个元素的用例。')
    elif kind == 'ZeroDivisionError':
        title, principle, hint, check = ('除数在这次运行中为零', '除法、整除和取模都要求除数非零。',
            '沿轨迹查看除数从哪里得到，再决定零输入应拒绝还是给出有定义的结果。', '用相同的零输入与一个非零输入复查两个分支。')
    elif kind == 'TypeError':
        title, principle, hint, check = ('这次运算收到不匹配的值', '运算符或函数调用对输入的类型与数量有要求。',
            '查看报错行两侧的值；若来自另一函数，观察该函数本次实际返回了什么。', '保留这组输入，再核对一个本应成功的输入。')
    else:
        title, principle, hint, check = ('运行在这一行中断', '异常详情来自当前代码的受限执行。',
            '回到异常前一步，比较输入、局部变量和当前语句。', '保留原输入，修复后先重跑这一个用例。')
    return dict(title=title, location={'path': error.get('path'), 'line': error.get('line', 1)},
                summary=message, principle=principle, hint=hint, verification=check, source='execution')


def coach(files, path, cursor_line, task, execution=None, learning=()):
    current = inspect_python(path, files[path])
    fingerprint = snapshot_id(files)
    cues = [dict(title=i['title'], location={'path': path, 'line': i['line']}, summary=i['message'],
                 principle=i['why'], hint=i['fix'], verification=i['prevention'], source='parser',
                 concept=i['concept'], example=i.get('example') or '') for i in current['issues']]
    if current['status'] == 'syntax-ok':
        cues.extend(list(index_cues(path, files[path]))[:4])
    observations = []
    if execution and execution.get('buffer_hash') == fingerprint:
        error = execution.get('error')
        if error and execution.get('run_status', execution.get('status')) == 'runtime-error' and error.get('path') in files:
            cues.insert(0, runtime_issue(error))
        totals = execution.get('totals') or {}
        if totals.get('total'):
            observations.append(f"本版本按已指定的 {totals['total']} 个用例执行，其中 {totals['passed']} 个符合预期。")
    recent = next((e for e in learning if e.get('kind') == 'syntax-rechecked' and e.get('path') == path), None)
    if recent and current['status'] == 'syntax-ok':
        observations.append('该文件的历史记录中有一次保存后通过语法复查。可用本次运行核对接下来的行为。')
    concepts = {cue.get('concept') for cue in cues}
    prior = {e.get('buffer_hash') for e in learning if e.get('path') == path and e.get('kind') == 'syntax-error'
             and e.get('concept') in concepts and e.get('buffer_hash')}
    if len(prior) >= 2:
        observations.append(f'这个知识点在该文件的 {len(prior)} 个已记录版本中出现过。可将本次触发条件与上一次对照。')
    practice = next((e for e in learning if e.get('path') == path and e.get('kind') == 'practice-first-answer'), None)
    if practice:
        observations.append(practice['message'])
    retrieval = retrieve_project(files, path, cursor_line, task, issues=current['issues'])
    return {'issues': cues[:5], 'snapshot_hash': fingerprint, 'observations': observations,
            'syntax_status': {'syntax-ok': 'ok', 'syntax-error': 'error'}.get(current['status'], 'not-checked'),
            'relevant_paths': retrieval['related_files'], 'summary': current['summary']}

