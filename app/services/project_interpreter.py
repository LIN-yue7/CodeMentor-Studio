"""Bounded execution of project-owned Python AST nodes; no host code or imports."""

import ast
import io
import math
import operator
import time
import tokenize
from collections import deque
from dataclasses import dataclass
from itertools import islice
from types import MappingProxyType

MAX_STEPS = 4000
MAX_ITEMS = 1000
MAX_OUTPUT = 4000
MAX_TRACE = 160
MAX_SECONDS = 0.45
MAX_DEPTH = 24
MAX_TRACE_BYTES = 36000


class Unsupported(Exception):
    """Valid Python outside this interpreter's supported semantics."""


class ResourceLimit(Unsupported):
    """The current execution exceeded an explicit resource limit."""


class Returned(Exception):
    def __init__(self, value):
        self.value = value


class BreakLoop(Exception):
    pass


class ContinueLoop(Exception):
    pass


@dataclass(eq=False)
class Function:
    node: ast.FunctionDef
    globals: dict
    path: str
    local_names: set
    defaults: tuple


@dataclass(eq=False)
class Module:
    bindings: dict


@dataclass(frozen=True)
class Builtin:
    name: str


class LimitedIterator:
    def __init__(self, iterator, source):
        self.depth = source.depth + 1 if isinstance(source, LimitedIterator) else 1
        if self.depth > MAX_DEPTH:
            raise ResourceLimit('迭代器嵌套超过深度上限')
        self.iterator = iterator

    def __iter__(self):
        return self

    def __next__(self):
        return next(self.iterator)


@dataclass
class Frame:
    bindings: dict
    globals: dict
    local_names: set

    def read(self, name):
        if name in self.bindings:
            return self.bindings[name]
        if name in self.local_names:
            raise UnboundLocalError(f"局部变量 '{name}' 在此处还没有赋值")
        if name in self.globals:
            return self.globals[name]
        if name in BUILTINS:
            return Builtin(name)
        if name in HOST_NAMES or name.startswith('__'):
            raise Unsupported(f'受限运行未开放 {name}')
        raise NameError(f"名称 '{name}' 未定义")


BUILTINS = frozenset(('abs', 'bool', 'enumerate', 'float', 'int', 'len', 'list', 'max',
                      'min', 'print', 'input', 'range', 'round', 'str', 'sum', 'tuple', 'map'))
HOST_NAMES = frozenset(('open', 'eval', 'exec', 'compile', 'getattr', 'setattr', 'delattr',
                        'globals', 'locals', 'vars', 'dir', 'type', 'object', 'super',
                        'breakpoint', 'help', 'memoryview', 'classmethod', 'staticmethod'))
NUMERIC = (int, float, bool)
SEQUENCE = (list, tuple, str, range)
ITERABLE = (*SEQUENCE, LimitedIterator)


def bounded(value):
    if type(value) is int and value.bit_length() > 256:
        raise ResourceLimit('整数超过 256 位上限')
    if type(value) is float and not math.isfinite(value):
        raise Unsupported('受限数值运算仅支持有限浮点数')
    if type(value) is str and any(0xD800 <= ord(char) <= 0xDFFF for char in value):
        raise Unsupported('受限运行仅支持有效的 Unicode 文本')
    if type(value) in SEQUENCE:
        try:
            size = len(value)
        except OverflowError as exc:
            raise ResourceLimit('序列过长') from exc
        if size > MAX_ITEMS:
            raise ResourceLimit(f'字符串或序列超过 {MAX_ITEMS} 个元素')
    if type(value) is complex:
        raise Unsupported('受限数值运算暂不支持复数')
    return value


def brief(value, depth=0):
    if type(value) in (*NUMERIC, type(None)):
        return value
    if type(value) is str:
        return value if len(value) <= 48 else value[:47] + '…'
    if type(value) in (list, tuple):
        if depth >= 2:
            return {'type': type(value).__name__, 'length': len(value)}
        count = 4 if depth == 0 else 2
        items = [brief(item, depth + 1) for item in value[:count]]
        if len(value) > count:
            return {'type': type(value).__name__, 'length': len(value), 'first': items}
        return items
    if type(value) is range:
        return {'type': 'range', 'start': value.start, 'stop': value.stop, 'step': value.step}
    return {'type': type(value).__name__}


class Source:
    """Parsed modules are shared across cases. No case shares a runtime namespace."""

    def __init__(self, files, entry):
        self.files = MappingProxyType(dict(files))
        self.entry = entry
        self.trees = {}
        self.lines = {}
        self.positions = {}

    def parse(self, path):
        if path in self.trees:
            return self.trees[path]
        text = self.files[path]
        # Cap parser work before creating a potentially deep recursive AST.
        count = depth = 0
        try:
            for token in tokenize.generate_tokens(io.StringIO(text).readline):
                count += 1
                if count > 4500:
                    raise ResourceLimit('单文件超过 4500 个词法单元')
                if token.type == tokenize.OP:
                    depth += token.string in ('(', '[', '{')
                    depth -= token.string in (')', ']', '}')
                    if depth > 64:
                        raise ResourceLimit('源代码括号嵌套超过 64 层')
        except (tokenize.TokenError, IndentationError):
            pass  # Let Python's parser report the actual syntax error and position.
        tree = ast.parse(text, filename=path)
        pending = [(tree, 0)]
        while pending:
            node, level = pending.pop()
            if level > 64:
                raise ResourceLimit('语法树嵌套超过 64 层')
            pending.extend((child, level + 1) for child in ast.iter_child_nodes(node))
        compile(tree, path, 'exec', dont_inherit=True, optimize=0)  # Contextual syntax only.
        self.trees[path] = tree
        self.lines[path] = text.replace('\r\n', '\n').replace('\r', '\n').split('\n')
        return tree

    def position(self, path, node):
        if node not in self.positions:
            line = node.lineno
            source_line = self.lines[path][line - 1]
            # AST columns count UTF-8 bytes; the editor shows character columns.
            column = len(source_line.encode('utf-8')[:node.col_offset].decode('utf-8')) + 1
            self.positions[node] = {'path': path, 'line': line, 'column': column}
        return self.positions[node]

    def import_path(self, name):
        relative = name.replace('.', '/') + '.py'
        directory = self.entry.rpartition('/')[0]
        for path in ([directory + '/' + relative, relative] if directory else [relative]):
            if path in self.files:
                return path
        raise Unsupported('只能导入当前项目中的 Python 模块：' + name)


class Machine:
    def __init__(self, source, stdin, *, deadline):
        self.source = source
        self.stdin = iter(stdin)
        self.modules = {}
        self.stdout = ''
        self.last_output = None
        self.output_spans = []
        self.syntax_status = 'not-checked'
        self.steps = self.depth = 0
        self.deadline = min(deadline, time.monotonic() + MAX_SECONDS)
        self.location = {'path': source.entry, 'line': 1, 'column': 1}
        self.frame = Frame({}, {}, set())
        self.trace = []
        self.tail = deque(maxlen=6)
        self.trace_bytes = 0
        self.trace_truncated = False
        self.sequence = 0

    def spend(self):
        self.steps += 1
        if self.steps > MAX_STEPS:
            raise ResourceLimit(f'本次运行超过 {MAX_STEPS} 个执行步骤')
        if time.monotonic() > self.deadline:
            raise ResourceLimit('本次运行超过时间限制')

    def at(self, node, frame, path):
        self.location = self.source.position(path, node)
        self.frame = frame

    def record(self, event, **info):
        self.sequence += 1
        visible = ((k, v) for k, v in reversed(self.frame.bindings.items())
                   if not k.startswith('__') and not isinstance(v, (Function, Module, Builtin)))
        local = {k[:60]: brief(v) for k, v in islice(visible, 6)}
        item = {**self.location, 'event': event, 'step': self.sequence, 'locals': local, **info}
        size = len(str(item).encode('utf-8'))
        if size > 2800:
            item['locals'] = {}
            item['locals_truncated'] = True
            size = len(str(item).encode('utf-8'))
        if (not self.trace_truncated and len(self.trace) < MAX_TRACE - self.tail.maxlen
                and self.trace_bytes + size <= MAX_TRACE_BYTES):
            self.trace.append(item)
            self.trace_bytes += size
        else:
            self.trace_truncated = True
            self.tail.append(item)

    def module(self, path, name):
        if path in self.modules:
            return self.modules[path]
        if self.depth >= MAX_DEPTH:
            raise ResourceLimit('导入或函数调用过深')
        self.location = {'path': path, 'line': 1, 'column': 1}
        bindings = {'__name__': name}
        self.frame = frame = Frame(bindings, bindings, set())
        tree = self.source.parse(path)
        self.syntax_status = 'ok'
        self.modules[path] = Module(bindings)
        self.depth += 1
        try:
            self.block(tree.body, frame, path)
        finally:
            self.depth -= 1
        return self.modules[path]

    def store(self, target, value, frame, path):
        self.at(target, frame, path)
        if isinstance(target, ast.Name):
            frame.bindings[target.id] = value
            return
        if isinstance(target, (ast.Tuple, ast.List)):
            if type(value) not in SEQUENCE:
                raise Unsupported('解包赋值仅支持列表、元组、range 或字符串')
            if len(target.elts) != len(value):
                raise ValueError('解包时变量数与元素数不符')
            for child, item in zip(target.elts, value):
                self.store(child, item, frame, path)
            return
        if isinstance(target, ast.Subscript):
            seq = self.expr(target.value, frame, path)
            index = self.expr(target.slice, frame, path)
            self.at(target, frame, path)
            if type(seq) is not list or type(index) not in (int, bool):
                raise Unsupported('索引赋值仅支持列表的整数下标')
            try:
                seq[index] = value
            except IndexError:
                self.record('subscript', index=index, length=len(seq), operation='write', valid=False)
                raise
            self.record('subscript', index=index, length=len(seq), value=brief(value),
                        operation='write', valid=True)
            return
        raise Unsupported('受限运行不支持此赋值目标')

    def define(self, node, frame, path):
        args = node.args
        if (node.decorator_list or args.posonlyargs or args.kwonlyargs or args.vararg or args.kwarg
                or getattr(node, 'type_params', ())):
            raise Unsupported('暂不支持此函数签名或装饰器')
        annotations = [node.returns, *(arg.annotation for arg in args.args)]
        if any(ann is not None and not simple_annotation(ann, frame) for ann in annotations):
            raise Unsupported('暂不支持需要执行表达式的类型注解')
        local_names = {arg.arg for arg in args.args}
        for statement in node.body:
            for item in ast.walk(statement):
                if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Global,
                                     ast.Nonlocal, ast.ClassDef)):
                    raise Unsupported('暂不支持嵌套定义、global 或 nonlocal')
                if isinstance(item, ast.Name) and isinstance(item.ctx, (ast.Store, ast.Del)):
                    local_names.add(item.id)
                if isinstance(item, ast.alias):
                    local_names.add(item.asname or item.name.split('.')[0])
        defaults = tuple(self.expr(value, frame, path) for value in args.defaults)
        frame.bindings[node.name] = Function(node, frame.globals, path, local_names, defaults)

    def block(self, nodes, frame, path):
        for node in nodes:
            self.at(node, frame, path)
            self.spend()
            if isinstance(node, ast.FunctionDef):
                self.define(node, frame, path)
            elif isinstance(node, (ast.Import, ast.ImportFrom)):
                self.import_names(node, frame, path)
            elif isinstance(node, ast.If):
                self.block(node.body if self.condition(node.test, frame, path) else node.orelse,
                           frame, path)
            elif isinstance(node, (ast.For, ast.While)):
                self.loop(node, frame, path)
            elif isinstance(node, ast.Return):
                value = self.expr(node.value, frame, path) if node.value else None
                self.at(node, frame, path)
                self.record('return-value', value=brief(value))
                raise Returned(value)
            elif isinstance(node, (ast.Assign, ast.AnnAssign)):
                if isinstance(node, ast.AnnAssign):
                    if not simple_annotation(node.annotation, frame):
                        raise Unsupported('暂不支持此变量注解')
                    if node.value is None:
                        continue
                    targets = [node.target]
                else:
                    targets = node.targets
                value = self.expr(node.value, frame, path)
                for target in targets:
                    self.store(target, value, frame, path)
                self.at(node, frame, path)
                self.record('assign', variable=target_name(targets[-1]), value=brief(value))
            elif isinstance(node, ast.AugAssign) and isinstance(node.target, ast.Name):
                old = frame.read(node.target.id)
                right = self.expr(node.value, frame, path)
                self.at(node, frame, path)
                value = self.binary(node.op, old, right)
                if isinstance(node.op, ast.Add) and type(old) is list:
                    old[:] = value
                    value = old
                self.store(node.target, value, frame, path)
                self.record('assign', variable=node.target.id, value=brief(value))
            elif isinstance(node, ast.Expr):
                self.expr(node.value, frame, path)
            elif isinstance(node, ast.Break):
                raise BreakLoop()
            elif isinstance(node, ast.Continue):
                raise ContinueLoop()
            elif not isinstance(node, ast.Pass):
                raise Unsupported('暂不支持语句 ' + type(node).__name__)

    def import_names(self, node, frame, path):
        if isinstance(node, ast.ImportFrom):
            if node.level or not node.module:
                raise Unsupported('暂不支持相对包导入')
            module = self.module(self.source.import_path(node.module), node.module)
            self.at(node, frame, path)
            for alias in node.names:
                if alias.name == '*':
                    raise Unsupported('暂不支持星号导入')
                if alias.name not in module.bindings:
                    raise ImportError(f'项目模块 {node.module} 中没有 {alias.name}')
                frame.bindings[alias.asname or alias.name] = module.bindings[alias.name]
        else:
            for alias in node.names:
                self.at(node, frame, path)
                if '.' in alias.name and not alias.asname:
                    raise Unsupported('多级模块可使用 from 包.模块 import 名称 或 import 包.模块 as 别名')
                module = self.module(self.source.import_path(alias.name), alias.name)
                frame.bindings[alias.asname or alias.name] = module

    def condition(self, node, frame, path):
        value = bool(self.expr(node, frame, path))
        self.at(node, frame, path)
        self.record('condition', value=value, branch='true' if value else 'false')
        return value

    def loop(self, node, frame, path):
        if isinstance(node, ast.For):
            items = self.expr(node.iter, frame, path)
            if type(items) not in ITERABLE:
                raise Unsupported('for 仅支持项目中的有限序列和迭代器')
            iterator = iter(items)
        while True:
            self.at(node, frame, path)
            self.spend()
            if isinstance(node, ast.For):
                try:
                    value = next(iterator)
                except StopIteration:
                    break
                self.store(node.target, value, frame, path)
                self.at(node, frame, path)
                self.record('loop', variable=target_name(node.target), value=brief(value))
            elif not self.condition(node.test, frame, path):
                break
            try:
                self.block(node.body, frame, path)
            except ContinueLoop:
                continue
            except BreakLoop:
                return
        self.block(node.orelse, frame, path)

    def expr(self, node, frame, path):
        self.at(node, frame, path)
        self.spend()
        if isinstance(node, ast.Constant):
            if type(node.value) not in (str, *NUMERIC, type(None)):
                raise Unsupported('不支持此常量')
            return bounded(node.value)
        if isinstance(node, ast.Name):
            return frame.read(node.id)
        if isinstance(node, (ast.List, ast.Tuple)):
            if len(node.elts) > MAX_ITEMS:
                raise ResourceLimit('序列过长')
            values = [self.expr(item, frame, path) for item in node.elts]
            return values if isinstance(node, ast.List) else tuple(values)
        if isinstance(node, ast.Subscript):
            seq = self.expr(node.value, frame, path)
            index = self.expr(node.slice, frame, path)
            self.at(node, frame, path)
            if type(seq) not in SEQUENCE or type(index) not in (int, bool, slice):
                raise Unsupported('仅支持列表、元组、字符串或 range 的整数下标和切片')
            label = str(index) if type(index) is slice else index
            try:
                value = seq[index]
            except IndexError:
                self.record('subscript', index=label, length=len(seq), operation='read', valid=False)
                raise
            self.record('subscript', index=label, length=len(seq), value=brief(value),
                        operation='read', valid=True)
            return value
        if isinstance(node, ast.Slice):
            parts = [self.expr(n, frame, path) if n is not None else None
                     for n in (node.lower, node.upper, node.step)]
            if any(v is not None and type(v) not in (int, bool) for v in parts):
                raise TypeError('切片下标必须是整数')
            return slice(*parts)
        if isinstance(node, ast.BinOp):
            a = self.expr(node.left, frame, path)
            b = self.expr(node.right, frame, path)
            self.at(node, frame, path)
            return self.binary(node.op, a, b)
        if isinstance(node, ast.UnaryOp):
            value = self.expr(node.operand, frame, path)
            self.at(node, frame, path)
            if isinstance(node.op, ast.Not):
                return not value
            if type(value) in NUMERIC and isinstance(node.op, (ast.UAdd, ast.USub)):
                return +value if isinstance(node.op, ast.UAdd) else -value
            raise Unsupported('不支持此一元运算')
        if isinstance(node, ast.BoolOp):
            for part in node.values:
                value = self.expr(part, frame, path)
                if bool(value) == isinstance(node.op, ast.Or):
                    break
            return value
        if isinstance(node, ast.IfExp):
            return self.expr(node.body if self.condition(node.test, frame, path) else node.orelse,
                             frame, path)
        if isinstance(node, ast.Compare):
            left_node = node.left
            a = self.expr(left_node, frame, path)
            for op, operand in zip(node.ops, node.comparators):
                b = self.expr(operand, frame, path)
                self.at(node, frame, path)
                if not self.compare(op, a, b, left_node, operand):
                    return False
                a, left_node = b, operand
            return True
        if isinstance(node, ast.Attribute):
            obj = self.expr(node.value, frame, path)
            self.at(node, frame, path)
            if type(obj) is Module and not node.attr.startswith('_'):
                if node.attr not in obj.bindings:
                    raise AttributeError('项目模块中没有 ' + node.attr)
                return obj.bindings[node.attr]
            raise Unsupported('仅支持项目模块的公开名称或白名单方法调用')
        if isinstance(node, ast.Call):
            return self.call(node, frame, path)
        raise Unsupported('暂不支持表达式 ' + type(node).__name__)

    def binary(self, op, a, b):
        if isinstance(op, ast.Add) and type(a) in (str, list, tuple) and type(a) is type(b):
            if len(a) + len(b) > MAX_ITEMS:
                raise ResourceLimit('连接后的序列超过上限')
            return a + b
        if isinstance(op, ast.Mult):
            seq, n = (b, a) if type(a) in (int, bool) else (a, b)
            if type(seq) in (str, list, tuple) and type(n) in (int, bool):
                if len(seq) * max(0, n) > MAX_ITEMS:
                    raise ResourceLimit('重复后的序列超过上限')
                return seq * min(max(0, n), MAX_ITEMS)
        operations = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
                      ast.Div: operator.truediv, ast.FloorDiv: operator.floordiv,
                      ast.Mod: operator.mod, ast.Pow: operator.pow}
        if type(op) not in operations:
            raise Unsupported('暂不支持此二元运算')
        if type(a) not in NUMERIC or type(b) not in NUMERIC:
            if isinstance(op, ast.Mod) and type(a) is str:
                raise Unsupported('暂不支持百分号字符串格式化')
            raise TypeError(f'{type(a).__name__} 和 {type(b).__name__} 不能进行此运算')
        if isinstance(op, ast.Pow) and abs(b) > 256:
            raise ResourceLimit('幂运算的指数超过上限')
        return bounded(operations[type(op)](a, b))

    def equal(self, a, b, depth=0):
        self.spend()
        if depth > MAX_DEPTH:
            raise ResourceLimit('序列比较超过深度上限')
        if a is b:
            return True
        if type(a) in (list, tuple) or type(b) in (list, tuple):
            return (type(a) is type(b) and len(a) == len(b)
                    and all(self.equal(x, y, depth + 1) for x, y in zip(a, b)))
        return a == b

    def compare(self, op, a, b, left_node, right_node):
        if isinstance(op, (ast.Is, ast.IsNot)):
            if not any(isinstance(n, ast.Constant) and type(n.value) in (type(None), bool)
                       for n in (left_node, right_node)):
                raise Unsupported('is 比较仅支持 None、True 或 False')
            return (a is b) == isinstance(op, ast.Is)
        if isinstance(op, (ast.Eq, ast.NotEq)):
            return self.equal(a, b) == isinstance(op, ast.Eq)
        if isinstance(op, (ast.In, ast.NotIn)):
            if type(b) not in SEQUENCE:
                raise Unsupported('in 仅支持有限序列')
            found = a in b if type(b) is str else any(self.equal(a, v) for v in b)
            return found == isinstance(op, ast.In)
        if not ((type(a) in NUMERIC and type(b) in NUMERIC) or type(a) is type(b) is str):
            if type(a) is type(b) and type(a) in (list, tuple):
                raise Unsupported('暂不支持序列的大小比较')
            raise TypeError('这两种值不能比较大小')
        operators = {ast.Lt: operator.lt, ast.LtE: operator.le,
                     ast.Gt: operator.gt, ast.GtE: operator.ge}
        return operators[type(op)](a, b)

    def call(self, node, frame, path):
        receiver = None
        if isinstance(node.func, ast.Attribute):
            receiver = self.expr(node.func.value, frame, path)
            if type(receiver) is Module:
                self.at(node.func, frame, path)
                name = node.func.attr
                if name.startswith('_'):
                    raise Unsupported('仅支持项目模块的公开名称')
                if name not in receiver.bindings:
                    raise AttributeError('项目模块中没有 ' + name)
                function, receiver = receiver.bindings[name], None
            elif type(receiver) in (str, list) and node.func.attr in ('strip', 'split', 'join', 'append'):
                function = node.func.attr
            else:
                raise Unsupported('暂不支持该方法调用')
        else:
            function = self.expr(node.func, frame, path)
        if any(kw.arg is None for kw in node.keywords):
            raise Unsupported('暂不支持解包关键字参数')
        args = [self.expr(arg, frame, path) for arg in node.args]
        kwargs = {kw.arg: self.expr(kw.value, frame, path) for kw in node.keywords}
        self.at(node, frame, path)
        if receiver is not None:
            return self.method(receiver, function, args, kwargs)
        if type(function) is Builtin:
            return self.builtin(function.name, args, kwargs)
        if type(function) is not Function:
            raise TypeError('该值不能作为函数调用')
        params = [p.arg for p in function.node.args.args]
        if len(args) > len(params) or set(kwargs) - set(params) or set(params[:len(args)]) & kwargs.keys():
            raise TypeError('调用实参与函数形参不匹配')
        values = dict(zip(params, args))
        values.update(kwargs)
        for index, name in enumerate(params):
            if name not in values:
                start = len(params) - len(function.defaults)
                if index < start:
                    raise TypeError('缺少参数 ' + name)
                values[name] = function.defaults[index - start]
        if self.depth >= MAX_DEPTH:
            raise ResourceLimit('函数调用超过深度上限')
        local = Frame(values, function.globals, function.local_names)
        self.at(function.node, local, function.path)
        self.record('call-parameters', function=function.node.name[:80], caller={'path':path,'line':node.lineno},
                    values={name[:60]: brief(value) for name, value in list(values.items())[:6]})
        self.depth += 1
        try:
            self.block(function.node.body, local, function.path)
            self.at(function.node, local, function.path)
            self.record('return-value', function=function.node.name[:80], value=None, implicit=True)
            return None
        except Returned as result:
            return result.value
        finally:
            self.depth -= 1

    def display(self, value, *, nested=False, seen=None):
        self.spend()
        if type(value) in (list, tuple):
            seen = set() if seen is None else seen
            if id(value) in seen:
                return '[...]' if type(value) is list else '(...)'
            if len(seen) >= MAX_DEPTH:
                raise ResourceLimit('输出嵌套超过上限')
            seen.add(id(value))
            parts, size = [], 2
            for item in value:
                part = self.display(item, nested=True, seen=seen)
                size += len(part) + (2 if parts else 0)
                if size > MAX_OUTPUT:
                    raise ResourceLimit('输出超过上限')
                parts.append(part)
            seen.remove(id(value))
            text = ', '.join(parts)
            if type(value) is list:
                return '[' + text + ']'
            return '(' + text + (',' if len(value) == 1 else '') + ')'
        if type(value) not in (*NUMERIC, str, type(None), range):
            raise Unsupported('暂不支持显示函数、模块或迭代器')
        return repr(value) if nested else str(value)

    def write(self, text):
        if len(self.stdout) + len(text) > MAX_OUTPUT:
            raise ResourceLimit(f'输出超过 {MAX_OUTPUT} 个字符')
        if text:
            self.output_spans.append((len(self.stdout) + len(text), self.location))
        self.stdout += text
        self.last_output = self.location
        self.record('output', value=brief(text))

    def builtin(self, name, args, kwargs):
        if name == 'print':
            sep, end = kwargs.get('sep'), kwargs.get('end')
            if kwargs.keys() - {'sep', 'end'}:
                raise Unsupported('print 仅支持 sep 和 end 关键字参数')
            if any(v is not None and type(v) is not str for v in (sep, end)):
                raise TypeError('print 的 sep 和 end 必须是字符串或 None')
            sep = ' ' if sep is None else sep
            end = '\n' if end is None else end
            size, parts = len(self.stdout) + len(end), []
            for arg in args:
                part = self.display(arg)
                size += len(part) + (len(sep) if parts else 0)
                if size > MAX_OUTPUT:
                    raise ResourceLimit('输出超过上限')
                parts.append(part)
            self.write(sep.join(parts) + end)
            return None
        if kwargs:
            raise Unsupported(f'{name} 暂不支持关键字参数')
        if name == 'input':
            if len(args) > 1:
                raise TypeError('input 最多接受一个提示参数')
            if args:
                self.write(self.display(args[0]))
            try:
                value = next(self.stdin)
            except StopIteration as exc:
                raise EOFError('本次提供的标准输入已用完') from exc
            self.record('input', value=brief(value))
            return value
        if name == 'range':
            return bounded(range(*args))
        if name == 'enumerate' and 1 <= len(args) <= 2 and type(args[0]) in ITERABLE:
            return LimitedIterator(enumerate(*args), args[0])
        if name == 'map' and len(args) == 2 and type(args[1]) in ITERABLE:
            if type(args[0]) is not Builtin or args[0].name not in ('int', 'float', 'str', 'bool'):
                raise Unsupported('map 仅支持有限序列及 int、float、str、bool 转换')
            converter = args[0].name
            return LimitedIterator(map(lambda item: self.builtin(converter, [item], {}), args[1]),
                                   args[1])
        if name in ('list', 'tuple') and len(args) <= 1:
            if args and type(args[0]) not in ITERABLE:
                raise TypeError('需要可迭代的参数')
            items = []
            for item in args[0] if args else ():
                self.spend()
                if len(items) >= MAX_ITEMS:
                    raise ResourceLimit('序列过长')
                items.append(item)
            return items if name == 'list' else tuple(items)
        if name == 'str' and len(args) <= 1:
            return bounded(self.display(args[0]) if args else '')
        if name == 'len' and len(args) == 1:
            if type(args[0]) not in SEQUENCE:
                raise TypeError('该值没有长度')
            return len(args[0])
        if name in ('int', 'float', 'bool', 'abs', 'round'):
            fn = {'int': int, 'float': float, 'bool': bool, 'abs': abs, 'round': round}[name]
            if name == 'round' and len(args) == 2 and type(args[1]) is int and abs(args[1]) > 256:
                raise ResourceLimit('round 的小数位数超过上限')
            if name != 'bool' and any(type(v) not in (*NUMERIC, str, type(None)) for v in args):
                raise TypeError('需要数值或数字字符串')
            return bounded(fn(*args))
        if name in ('sum', 'min', 'max') and args:
            if len(args) == 1 or name == 'sum':
                items = args[0]
                if type(items) not in ITERABLE:
                    raise TypeError('需要可迭代的参数')
            else:
                items = args
            if name == 'sum':
                if len(args) > 2:
                    raise TypeError('sum 最多接受两个参数')
                total = args[1] if len(args) == 2 else 0
                if type(total) not in NUMERIC:
                    raise Unsupported('sum 的起始值必须是数值')
                for value in items:
                    self.spend()
                    if type(value) not in NUMERIC:
                        raise TypeError('sum 需要数值元素')
                    total = bounded(total + value)
                return total
            best = sentinel = object()
            for value in items:
                self.spend()
                if type(value) not in (*NUMERIC, str):
                    raise Unsupported('min/max 仅支持数值或字符串')
                if best is sentinel or (value < best if name == 'min' else value > best):
                    best = value
            if best is sentinel:
                raise ValueError(f'{name} 收到空序列')
            return best
        raise TypeError(f'{name} 的参数个数或类型不正确')

    def method(self, obj, name, args, kwargs):
        if kwargs:
            raise Unsupported('这些方法暂不支持关键字参数')
        if type(obj) is str:
            if name == 'strip':
                return bounded(obj.strip(*args))
            if name == 'split':
                return bounded(obj.split(*args))
            if name == 'join' and len(args) == 1 and type(args[0]) in ITERABLE:
                parts, size = [], 0
                for part in args[0]:
                    self.spend()
                    if type(part) is not str:
                        raise TypeError('join 需要字符串元素')
                    size += len(part) + (len(obj) if parts else 0)
                    if size > MAX_ITEMS:
                        raise ResourceLimit('连接的字符串过长')
                    parts.append(part)
                return obj.join(parts)
        if type(obj) is list and name == 'append' and len(args) == 1:
            if len(obj) >= MAX_ITEMS:
                raise ResourceLimit('列表过长')
            obj.append(args[0])
            self.record('assign', value=brief(obj), operation='append')
            return None
        raise Unsupported('暂不支持该方法或参数')


def target_name(target):
    if isinstance(target, ast.Name):
        return target.id[:80]
    if isinstance(target, (ast.Tuple, ast.List)):
        return ', '.join(target_name(child) for child in target.elts)[:80]
    return '[]'


def simple_annotation(node, frame):
    if isinstance(node, ast.Constant):
        return node.value is None or type(node.value) is str
    if isinstance(node, ast.Name):
        return (node.id in ('int', 'float', 'str', 'bool', 'list', 'tuple')
                and node.id not in frame.bindings and node.id not in frame.globals)
    if isinstance(node, ast.Subscript) and isinstance(node.value, ast.Name):
        return (node.value.id in ('list', 'tuple') and simple_annotation(node.value, frame)
                and simple_annotation(node.slice, frame))
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.BitOr):
        return simple_annotation(node.left, frame) and simple_annotation(node.right, frame)
    return False
