"""Local runs for an owner-scoped virtual project and its current editor snapshot."""

import asyncio
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import Field, field_validator
from sqlalchemy import update
from starlette.concurrency import run_in_threadpool

from app.api.workbench import DB, Owner
from app.api.workbench_projects import SaveProject, owned
from app.models.workbench import Project, ProjectExecution
from app.schemas.workbench import Input
from app.services import project_learning
from app.services.project_interpreter import MAX_OUTPUT
from app.services.project_runs import (
    MAX_CASES, MAX_STDIN_CHARS, MAX_STDIN_LINES, compact_evidence, run_project, validate_stdin,
)

router = APIRouter(prefix='/api')
InputLines = Annotated[list[Annotated[str, Field(max_length=MAX_STDIN_CHARS)]],
                       Field(max_length=MAX_STDIN_LINES)]


class TrialInput(Input):
    stdin: InputLines = Field(default_factory=list)

    @field_validator('stdin')
    @classmethod
    def bounded_lines(cls, lines):
        validate_stdin(lines)
        return lines


class TestCase(TrialInput):
    name: str = Field(min_length=1, max_length=80)
    expected_stdout: str = Field(max_length=MAX_OUTPUT)


class ProjectRun(TrialInput):
    files: dict[str, str]
    entry: str = Field(min_length=1, max_length=160)
    cases: list[TestCase] = Field(default_factory=list, max_length=MAX_CASES)

    @field_validator('files')
    @classmethod
    def bounded_files(cls, files):
        return SaveProject.bounded_files(files)


@router.post('/projects/{project_id}/runs')
async def runs(project_id: UUID, payload: ProjectRun, request: Request, owner: Owner, db: DB):
    project = await owned(db, owner, project_id)
    if payload.entry not in payload.files:
        raise HTTPException(422, '运行入口不在当前项目中。')
    revision = project.revision
    scope = 'saved' if project.files == payload.files else 'draft'
    await db.rollback()  # Release the read transaction while the interpreter works.
    if not hasattr(request.app.state, 'project_run_slots'):
        request.app.state.project_run_slots = asyncio.Semaphore(2)
    async with request.app.state.project_run_slots:
        result = await run_in_threadpool(run_project, payload.files, payload.entry, payload.stdin,
                                         [case.model_dump() for case in payload.cases])
    # Guard against concurrent autosave. The returned run still describes its exact input snapshot.
    guard = await db.execute(update(Project).where(
        Project.owner == owner, Project.id == str(project_id), Project.revision == revision
    ).values(revision=Project.revision))
    if guard.rowcount != 1:
        await db.rollback()
        return {**result, 'evidence_saved': False}
    evidence = compact_evidence(result)
    browser_id = None
    if payload.entry.endswith('.py') and (result['run_status'] == 'unsupported'
            or any(case['run_status'] == 'unsupported' for case in result['cases'])):
        browser_id = str(uuid4())
        evidence['browser_run_id'] = browser_id
        if not payload.cases:
            evidence['stdin'] = [line[:80] for line in payload.stdin[:4]]
            evidence['stdin_truncated'] = len(payload.stdin) > 4 or any(len(line) > 80 for line in payload.stdin)
    await db.merge(ProjectExecution(owner=owner, project_id=str(project_id), path=payload.entry,
                                   result=evidence))
    totals = result['totals']
    if totals['total']:
        summary = (f"本次共 {totals['total']} 个指定用例，{totals['passed']} 个通过，"
                   f"{totals['failed']} 个失败，{totals['not_checked']} 个未检验。")
    else:
        summary = '本次仅运行所提供的输入，未设置预期输出。'
    await project_learning._event(
        db, owner, str(project_id), payload.entry, 'execution-' + result['status'],
        'restricted-execution', summary, result['buffer_hash'], revision, source=result['execution_kind'],
        observation_scope=scope, totals=totals, run_status=result['run_status'],
        assertion_status=result['assertion_status'],
    )
    await db.commit()
    return {**result, 'evidence_saved': True, 'browser_run_id': browser_id}


class BrowserLocation(Input):
    path: str = Field(min_length=1, max_length=160)
    line: int = Field(ge=1, le=50001)


class BrowserError(BrowserLocation):
    type: str = Field(max_length=80)
    message: str = Field(max_length=360)


class BrowserStep(BrowserLocation):
    event: Literal['call', 'return', 'line', 'exception']


class BrowserTrial(Input):
    status: Literal['completed', 'syntax-error', 'runtime-error', 'timeout']
    syntax: Literal['ok', 'error', 'not-checked']
    assertion: Literal['passed', 'failed', 'not-checked']
    stdout: str = Field(max_length=400)
    stdout_truncated: bool
    error: BrowserError | None


class BrowserReceipt(Input):
    entry: str = Field(min_length=1, max_length=160)
    run_id: UUID
    selected: int = Field(ge=0, lt=MAX_CASES)
    trials: list[BrowserTrial] = Field(min_length=1, max_length=MAX_CASES)
    trace: list[BrowserStep] = Field(max_length=12)
    trace_truncated: bool


@router.post('/projects/{project_id}/runs/browser')
async def browser_receipt(project_id: UUID, payload: BrowserReceipt, owner: Owner, db: DB):
    await owned(db, owner, project_id)
    key = (owner, str(project_id), payload.entry)
    row = await db.get(ProjectExecution, key)
    run_id = str(payload.run_id)
    if row is None or row.result.get('browser_run_id') != run_id:
        return {'evidence_saved': False}
    evidence = dict(row.result)
    del evidence['browser_run_id']
    cases = evidence['cases']
    if len(payload.trials) != max(1, len(cases)) or payload.selected >= len(payload.trials):
        raise HTTPException(422, '浏览器回执与原运行用例数量不一致。')
    totals = dict(total=len(cases), passed=0, failed=0, not_checked=0)
    updated = []
    for case, trial in zip(cases, payload.trials):
        status = 'failed' if trial.status == 'runtime-error' else trial.assertion
        totals[status.replace('-', '_')] += 1
        updated.append({**case, 'actual_stdout': trial.stdout[:180],
                        'actual_stdout_truncated': trial.stdout_truncated or len(trial.stdout) > 180,
                        'run_status': trial.status, 'status': status, 'assertion_status': trial.assertion,
                        'location': trial.error.model_dump(include={'path', 'line'}) if trial.error else None})
    selected = payload.trials[payload.selected]
    assertion = ('failed' if any(t.assertion == 'failed' for t in payload.trials) else
                 'passed' if cases and totals['passed'] == len(cases) else 'not-checked')
    status = selected.status
    if cases and status == 'completed':
        status = 'tests-failed' if totals['failed'] else 'tests-passed'
    evidence.update(execution_kind='browser-cpython', boundary='浏览器隔离 CPython 的客户端回执，仅覆盖本次入口、输入和用例。',
                    status=status, run_status=selected.status, syntax_status=selected.syntax,
                    assertion_status=assertion, stdout=selected.stdout, stdout_truncated=selected.stdout_truncated,
                    error=selected.error.model_dump() if selected.error else None,
                    location=selected.error.model_dump(include={'path', 'line'}) if selected.error else None,
                    cases=updated, totals=totals, trace=[step.model_dump() for step in payload.trace],
                    trace_truncated=payload.trace_truncated)
    # Consume only the originating receipt, even if another tab reran the same snapshot.
    result = await db.execute(update(ProjectExecution).where(
        ProjectExecution.owner == owner, ProjectExecution.project_id == str(project_id),
        ProjectExecution.path == payload.entry, ProjectExecution.result['browser_run_id'].as_string() == run_id,
    ).values(result=evidence).execution_options(synchronize_session=False))
    await db.commit()
    return {'evidence_saved': result.rowcount == 1}
