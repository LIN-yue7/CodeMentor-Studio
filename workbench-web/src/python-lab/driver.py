"""Run a virtual project inside this disposable browser CPython worker."""
import builtins
import io
import json
import os
import sys
import types
from collections import deque


def run_project(payload):
    root = "/learner"
    paths = set(payload["paths"])
    entry = payload["entry"]
    full_entry = root + "/" + entry
    trace, tail, event_count = [], deque(maxlen=8), 0

    def preview(value, depth=0):
        typ = type(value)
        if typ is str:
            return value[:50] + ("…" if len(value) > 50 else "")
        if typ is int:
            return value if value.bit_length() < 50 else f"<{value.bit_length()} bits>"
        if typ in (bool, type(None)):
            return value
        if typ is float:
            return str(value)
        if typ in (list, tuple):
            if depth:
                return f"<{len(value)} 项>"
            return [preview(item, 1) for item in value[:5]] + (["…"] if len(value) > 5 else [])
        if typ is dict:
            return f"<dict · {len(value)} 项>"
        return "<对象>"

    def project_path(filename):
        if isinstance(filename, str) and filename.startswith(root + "/"):
            path = filename[len(root) + 1:]
            if path in paths:
                return path
        return None

    def record(frame, event, arg):
        nonlocal event_count
        path = project_path(frame.f_code.co_filename)
        if not path:
            return None
        if event in ("line", "call", "return", "exception"):
            local = {}
            for key, value in frame.f_locals.items():
                if len(local) == 5:
                    break
                if type(key) is str and not key.startswith("_"):
                    local[key[:40]] = preview(value)
            item = dict(path=path, line=frame.f_lineno, event=event, locals=local,
                        function=frame.f_code.co_name[:60], step=event_count + 1)
            if event == "return":
                item["value"] = preview(arg)
            if event == "exception":
                item["type"] = arg[0].__name__[:65]
            event_count += 1
            if len(trace) < 88:
                trace.append(item)
            else:
                tail.append(item)
        return record

    class LimitedText(io.TextIOBase):
        def __init__(self):
            self.parts = []
            self.size = 0

        def write(self, value):
            if not isinstance(value, str):
                raise TypeError("需要文本")
            remaining = max(0, 4000 - self.size)
            if remaining and value:
                self.parts.append(value[:remaining])
            self.size += len(value)
            if self.size > 4000:
                raise RuntimeError("该输出流超过 4000 字符上限")
            return len(value)

        def text(self):
            return "".join(self.parts)

    output, errors = LimitedText(), LimitedText()
    old_stdout, old_stderr, old_stdin = sys.stdout, sys.stderr, sys.stdin
    old_main = sys.modules["__main__"]
    module = types.ModuleType("__main__")
    module.__file__ = full_entry
    module.__package__ = None
    module.__dict__["__builtins__"] = builtins
    os.chdir(os.path.dirname(full_entry))
    sys.path[:0] = [os.path.dirname(full_entry), root]
    sys.argv = [full_entry]
    error = None
    try:
        sys.modules["__main__"] = module
        sys.stdout, sys.stderr = output, errors
        sys.stdin = io.StringIO("".join(line + "\n" for line in payload["stdin"]))
        with open(full_entry, encoding="utf-8") as source:
            code = compile(source.read(), full_entry, "exec", dont_inherit=True)
        sys.settrace(record)
        exec(code, module.__dict__)
    except BaseException as exc:
        sys.settrace(None)
        if not (isinstance(exc, SystemExit) and exc.code in (None, 0)):
            path, line = None, None
            tb = exc.__traceback__
            while tb is not None:
                current = project_path(tb.tb_frame.f_code.co_filename)
                if current:
                    path, line = current, tb.tb_lineno
                tb = tb.tb_next
            if isinstance(exc, SyntaxError):
                path, line = project_path(exc.filename), exc.lineno
            try:
                message = str(exc)[:360]
            except BaseException:
                message = "异常对象没有可读消息"
            error = dict(type=type(exc).__name__[:80], message=message, path=path, line=line)
    finally:
        sys.settrace(None)
        sys.stdout, sys.stderr, sys.stdin = old_stdout, old_stderr, old_stdin
        sys.modules["__main__"] = old_main
    return json.dumps(dict(
        status="runtime-error" if error else "completed", error=error, stdout=output.text(),
        stderr=errors.text(), trace=trace + list(tail), trace_truncated=event_count > 96,
        events=event_count, python=sys.version.split()[0], execution_kind="browser-cpython",
    ), ensure_ascii=True)


run_project(json.loads(_lab_payload))
