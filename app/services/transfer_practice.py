"""Small transfer problems selected from runtime errors or syntax in the active file."""
import ast
import hashlib
import random

from app.services.workspace_coach import snapshot_id

# Correct answer is first until each version-specific question shuffles the options.
BANK = {
    'index': ('序列下标', '长度为 {n} 的列表，最后一个元素的非负下标是多少？', ('{last}', '{n}', '-2'), '下标从 0 开始。长度减 1 才是最后一个非负下标。'),
    'division': ('零除', '均分函数的参数是 total 和 count。哪种情况必须在执行 total / count 前处理？', ('count 等于 0', 'total 等于 0', 'total 小于 count'), '分母等于零会触发 ZeroDivisionError，分子为零可以正常计算。'),
    'key': ('字典缺键', "库存字典只有键 'A'。哪个表达式在缺少 'B' 时返回备用值 {n}？", ("stock.get('B', {n})", "stock['B'] or {n}", "stock.get({n}, 'B')"), 'get 的第一个参数是要找的键，第二个才是缺键时返回的值。'),
    'name': ('变量作用域', '函数里要读取全局变量 x，又在函数末尾给 x 赋值。首次读取时为什么可能报错？', ('本地 x 还未绑定', '全局变量只支持字符串', '赋值自动在读取之前执行'), '普通赋值使 x 成为本地名称。读取发生在本地绑定之前。'),
    'integer': ('输入转换', "int('3.5') 将产生什么结果？", ('ValueError', '3', '3.5'), 'int 解析字符串时要求整数形式。带小数点的字符串不符合这种形式。'),
    'types': ('类型不兼容', "input() 读入 {n}，直接与整数 1 相加会怎样？", ('TypeError', '{next}', '自动转成整数'), 'input 返回 str。请先决定是数值加法还是文本拼接，再显式转换。'),
    'attribute': ('属性与类型', 'xs = [3, 1]。执行 ys = xs.sort() 后 ys 是什么？', ('None', '[1, 3]', '[3, 1]'), 'list.sort 就地修改列表，返回 None。把结果当列表使用会出错。'),
    'condition': ('真假值与缺失', '库存只在 None 时缺失。记录为 0、备用值为 {n} 时，应保留什么？', ('0', '{n}', 'None'), '0 是有效数量。用 is None 判断缺失能保留合法的零。'),
    'range': ('循环边界', 'list(range(2, {n})) 包含的最大整数是？', ('{last}', '{n}', '{next}'), 'range 的结束边界不包含在产生的序列中。'),
    'return': ('提前返回', '函数执行 for x in [{n}, {next}]: return x，最终返回什么？', ('{n}', '{next}', 'None'), '首轮执行 return 就离开整个函数。'),
    'alias': ('浅拷贝', 'rows = [[]] * 2，随后 rows[0].append(1)。rows[1] 是什么？', ('[1]', '[]', 'None'), '重复运算复制的是内部列表的引用，两行指向同一个列表。'),
    'default': ('可变默认参数', 'def add(x, bag=[]): bag.append(x); return len(bag)。连续两次省略 bag，第二次返回几？', ('2', '1', '0'), '默认列表在定义时创建，连续调用会复用同一个列表。'),
    'iterator': ('迭代器耗尽', 'it = iter([1, 2])。第一次 list(it) 后，再次 list(it) 得到什么？', ('[]', '[1, 2]', 'None'), '同一个迭代器的位置随消费向前移动，耗尽后不会自动复位。'),
    'split': ('分隔符', "len('a,,b'.split(',')) 是多少？", ('3', '2', '1'), '显式分隔符之间允许空字段，中间的空字符串也占一个元素。'),
    'precision': ('浮点精度', '比较按十进制输入计算的浮点近似值时，哪种方式能表达允许的误差？', ('math.isclose 并指定容差', '比较对象 id', '用 is 代替 =='), '二进制浮点表示会引入舍入。容差应由任务的精度要求决定。'),
    'identity': ('身份与相等', 'a = [1]; b = [1]。哪项必为真？', ('a == b', 'a is b', 'id(a) == id(b)'), '两个独立创建的列表可以元素相等，但不是同一对象。'),
    'eof': ('输入耗尽', '只提供了一行输入，连续执行两次 input()。第二次会发生什么？', ('EOFError', '返回空字符串', '复用上一行'), '空行和输入结束不同。读取已耗尽的标准输入会触发 EOFError。'),
    'indent': ('代码块缩进', '希望 print(x) 只在 if 条件成立时运行，应将它放在哪里？', ('if 头部下一行并缩进', 'if 头部前一行', '与 if 同层的下一行'), '缩进表示语句属于哪个代码块。'),
    'syntax': ('语句结构', '哪一个循环头部可以接下一行缩进的循环体？', ('for x in xs:', 'for x of xs:', 'for x in xs;'), 'Python 的 for 头部使用 in 和结尾的冒号。'),
    'import': ('模块导入', '执行 from math import sqrt 后，哪个名称可直接使用？', ('sqrt', 'math', 'math.sqrt 且无需 math 名称'), 'from 导入把指定成员绑定到当前命名空间，不会同时绑定模块名。'),
}

ERROR_TOPIC = {'IndexError':'index', 'KeyError':'key', 'ZeroDivisionError':'division',
               'NameError':'name', 'UnboundLocalError':'name', 'TypeError':'types',
               'ValueError':'integer', 'AttributeError':'attribute', 'EOFError':'eof',
               'IndentationError':'indent', 'SyntaxError':'syntax', 'ModuleNotFoundError':'import'}


def topic_for(code, error):
    if error in ERROR_TOPIC:
        return ERROR_TOPIC[error]
    try:
        nodes = list(ast.walk(ast.parse(code)))
    except SyntaxError as exc:
        return ERROR_TOPIC.get(type(exc).__name__, 'syntax')
    except (ValueError, RecursionError):
        return None
    for node in nodes:
        if isinstance(node, ast.FunctionDef) and any(isinstance(v, (ast.List, ast.Dict, ast.Set)) for v in node.args.defaults):
            return 'default'
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Mult) and isinstance(node.left, ast.List):
            return 'alias'
        if isinstance(node, (ast.Is, ast.IsNot)):
            return 'condition' if any(isinstance(v, ast.Constant) and v.value is None for v in nodes) else 'identity'
    for node in nodes:
        if isinstance(node, ast.Call):
            name = getattr(node.func, 'id', getattr(node.func, 'attr', ''))
            topic = {'range':'range','iter':'iterator','next':'iterator','map':'iterator','split':'split',
                     'sort':'attribute','get':'key','float':'precision','int':'integer'}.get(name)
            if topic:
                return topic
    for cls,topic in ((ast.Subscript,'index'), (ast.Div,'division'), (ast.FloorDiv,'division'),
                      (ast.BoolOp,'condition'), (ast.If,'condition'), (ast.Return,'return'),
                      (ast.ImportFrom,'import'), (ast.Import,'import')):
        if any(isinstance(node,cls) for node in nodes):
            return topic
    return None


def question_for(project_id, files, path, error=None):
    if not path.endswith('.py') or not files[path].strip():
        return None
    topic = topic_for(files[path], error)
    if not topic:
        return None
    fingerprint = snapshot_id(files)
    key = hashlib.sha256(f'practice-v2/{project_id}/{fingerprint}/{path}/{topic}'.encode()).hexdigest()
    rng = random.Random(int(key[:16],16))
    n = rng.randint(4,15)
    fields = dict(n=n,last=n-1,next=n+1)
    label,prompt,answers,reason = BANK[topic]
    options = [item.format(**fields) for item in answers]
    correct = options[0]
    rng.shuffle(options)
    choices = [dict(id=str(i),text=text) for i,text in enumerate(options)]
    question = dict(id=key,topic=topic,label=label,prompt=prompt.format(**fields),options=choices)
    return question, str(options.index(correct)), reason, fingerprint
