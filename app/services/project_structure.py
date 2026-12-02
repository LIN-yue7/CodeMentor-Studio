"""Static links between explicit project calls and definitions in the editor snapshot."""
import ast
from collections import Counter

from app.services.project_retrieval import _bindings, _call_name

FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef)
SCOPES = (*FUNCTIONS, ast.ClassDef, ast.Lambda, ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)


def scope_nodes(body):
    """Walk one code scope without attributing nested functions' calls to its caller."""
    pending = list(reversed(body))
    while pending:
        node = pending.pop()
        yield node
        if not isinstance(node, SCOPES):
            pending.extend(reversed(list(ast.iter_child_nodes(node))))


def bound_names(nodes):
    for node in nodes:
        if isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)):
            yield node.id
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            yield from (a.asname or a.name.split('.')[0] for a in node.names)
        elif isinstance(node, (*FUNCTIONS, ast.ClassDef, ast.ExceptHandler)) and node.name:
            yield node.name


def project_structure(files):
    trees, errors, definitions, bindings = {}, [], {}, {}
    for path, code in files.items():
        if not path.endswith('.py'):
            continue
        try:
            tree = ast.parse(code)
        except (SyntaxError, ValueError, RecursionError) as exc:
            errors.append({'path': path, 'line': getattr(exc, 'lineno', None) or 1, 'message': str(exc).split('\n')[0]})
            continue
        trees[path] = tree
        counts = Counter(bound_names(scope_nodes(tree.body)))
        definitions[path] = {f.name: f for f in tree.body if isinstance(f, FUNCTIONS) and counts[f.name] == 1}
        imports = _bindings(tree.body, path, files)
        bindings[path] = {name: dest for name, dest in imports.items() if counts[name.split('.')[0]] == 1}

    calls, branches = [], []
    for path, tree in trees.items():
        # A following sibling is textual fall-through, not a guarantee it executes.
        following = {}
        for parent in ast.walk(tree):
            for _, children in ast.iter_fields(parent):
                if isinstance(children, list):
                    statements = [n for n in children if isinstance(n, ast.stmt)]
                    following.update({n: nxt.lineno for n, nxt in zip(statements, statements[1:])})
        for scope in [tree, *(f for f in tree.body if isinstance(f, FUNCTIONS))]:
            nodes = list(scope_nodes(scope.body))
            local = set()
            if scope is not tree:
                local.update(bound_names(nodes))
                local.update(n.arg for n in ast.walk(scope.args) if isinstance(n, ast.arg))
            for node in nodes:
                if isinstance(node, (ast.If, ast.While)):
                    branches.append({'path': path, 'line': node.lineno, 'kind': type(node).__name__.lower(),
                                     'condition': ast.unparse(node.test)[:180], 'body_line': node.body[0].lineno,
                                     'else_line': node.orelse[0].lineno if node.orelse else None,
                                     'following_line': following.get(node)})
                if not isinstance(node, ast.Call):
                    continue
                name = _call_name(node.func)
                if not name or name.split('.')[0] in local:
                    continue
                target_path, target_name = path, name
                if name in bindings[path]:
                    target_path, target_name = bindings[path][name]
                elif '.' in name:
                    module, attr = name.rsplit('.', 1)
                    binding = bindings[path].get(module)
                    if not binding or binding[1] is not None:
                        continue
                    target_path, target_name = binding[0], attr
                target = definitions.get(target_path, {}).get(target_name)
                if target:
                    calls.append({'name': name, 'source': {'path': path, 'line': node.lineno,
                                  'symbol': getattr(scope, 'name', '<module>')},
                                  'target': {'path': target_path, 'line': target.lineno, 'symbol': target.name}})
    return {'source': 'python-ast', 'calls': calls[:80], 'branches': branches[:80],
            'truncated': len(calls) > 80 or len(branches) > 80, 'parse_errors': errors}
