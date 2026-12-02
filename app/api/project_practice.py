"""Optional short transfer questions, chosen from code structure and scored on the server."""
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request
from pydantic import Field
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from datetime import datetime, timezone

from app.api.workbench import Owner, DB
from app.api.workbench_projects import CoachInput, owned, validate_focus
from app.models.workbench import ProjectLearningEvent, ProjectExecution, ProjectPrivacy, ProjectPracticeVariant
from app.services.model_practice import generate, variant_key
from app.services.transfer_practice import question_for
from app.services.workspace_coach import snapshot_id

router = APIRouter(prefix='/api/projects')


async def make_question(project, payload, db):
    validate_focus(payload.files, payload.path, payload.entry, payload.selection)
    entry = payload.entry or payload.path
    run = await db.get(ProjectExecution, (project.owner, str(project.id), entry))
    error_type = None
    if run and run.result.get('buffer_hash') == snapshot_id(payload.files):
        error = run.result.get('error') or {}
        if error.get('path') == payload.path:
            error_type = error.get('type')
    return question_for(project.id, payload.files, payload.path, error_type)


class PracticeAnswer(CoachInput):
    question_id: str = Field(min_length=64,max_length=64)
    choice: str = Field(pattern='^[012]$')


@router.post('/{id}/practice')
async def practice(id:UUID, payload:CoachInput, owner:Owner, db:DB):
    project = await owned(db, owner, id)
    built = await make_question(project, payload, db)
    if built is None:
        return {'available':False}
    question, _, _, _ = built
    prior = await db.get(ProjectLearningEvent, (owner,str(id),question['id']))
    return {**question,'available':True,'first_attempt':prior.data['attempt'] if prior else None}


@router.post('/{id}/practice/variant')
async def variant(id: UUID, payload: CoachInput, request: Request, owner: Owner, db: DB):
    project = await owned(db, owner, id)
    built = await make_question(project, payload, db)
    if not built:
        return {'available': False}
    local = built[0]
    key = variant_key(local['id'])
    identity = (owner, str(id), key)
    cached = await db.get(ProjectPracticeVariant, identity)
    if cached is None:
        permission = await db.get(ProjectPrivacy, (owner, str(id)))
        if not permission or not permission.allow_external:
            raise HTTPException(403, '请先在项目 AI 面板授权。出题仅向模型发送误区名称。')
        data = await generate(request, request.app.state.tutor, owner, local)
        insert = postgres_insert if db.bind.dialect.name == 'postgresql' else sqlite_insert
        await db.execute(insert(ProjectPracticeVariant).values(owner=owner, project_id=str(id), key=key, data=data)
                         .on_conflict_do_nothing(index_elements=['owner', 'project_id', 'key']))
        await db.commit()
        cached = await db.get(ProjectPracticeVariant, identity)
    prior = await db.get(ProjectLearningEvent, identity)
    return {**cached.data['question'], 'available': True, 'first_attempt': prior.data['attempt'] if prior else None}


@router.post('/{id}/practice/answer')
async def answer(id:UUID, payload:PracticeAnswer, owner:Owner, db:DB):
    project = await owned(db,owner,id)
    built = await make_question(project, payload, db)
    if built and payload.question_id == variant_key(built[0]['id']):
        row = await db.get(ProjectPracticeVariant, (owner, str(id), payload.question_id))
        if row:
            built = row.data['question'], row.data['correct'], row.data['reason'], built[3]
    if built is None or payload.question_id != built[0]['id']:
        raise HTTPException(409, '代码版本已改变，请重新打开当前练习。')
    question, correct, reason, fingerprint = built
    attempt = {'choice':payload.choice,'correct':payload.choice==correct,'correct_choice':correct,'reason':reason}
    event = dict(id=question['id'], path=payload.path,kind='practice-first-answer',concept=question['topic'],
                 message=f"已作答一道{question['label']}变式题，本题" + ('答对。' if attempt['correct'] else '待复习。'),
                 source='scored-first-attempt', buffer_hash=fingerprint, revision=project.revision,
                 created_at=datetime.now(timezone.utc).isoformat(), attempt=attempt)
    insert = postgres_insert if db.bind.dialect.name=='postgresql' else sqlite_insert
    await db.execute(insert(ProjectLearningEvent).values(owner=owner,project_id=str(id),key=question['id'],data=event)
                     .on_conflict_do_nothing(index_elements=['owner','project_id','key']))
    await db.commit()
    row = await db.get(ProjectLearningEvent,(owner,str(id),question['id']))
    return row.data['attempt']


@router.get('/{id}/insights')
async def insights(id: UUID, owner: Owner, db: DB, word: bool = False):
    from fastapi.responses import Response
    from app.services.project_learning import read_learning
    from app.services.studio_insights import summarize, word_report
    project = await owned(db, owner, id)
    data = summarize(project.name, (await read_learning(db, owner, str(id)))['items'])
    if word:
        return Response(word_report(data), media_type='application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                        headers={'Content-Disposition':'attachment; filename="CodeMentor-learning.docx"'})
    return data
