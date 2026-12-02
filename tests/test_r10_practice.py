from fastapi.testclient import TestClient
from app.workbench import create_workbench


def test_first_practice_answer_is_persisted_owner_scoped_and_bound_to_draft():
    with TestClient(create_workbench()) as c, TestClient(create_workbench()) as other:
        c.post('/api/session')
        other.post('/api/session')
        project = c.post('/api/projects', json={'name':'practice'}).json()
        url = '/api/projects/'+project['id']
        body = {'files':{'a.py':'x=[1, 2]\nprint(x[0])'}, 'path':'a.py'}
        question = c.post(url+'/practice', json=body)
        assert question.status_code == 200
        q = question.json()
        assert q['topic']=='index' and len(q['options'])==3 and 'correct' not in q
        assert other.post(url+'/practice', json=body).status_code==404
        answer = {**body, 'question_id':q['id'], 'choice':q['options'][0]['id']}
        first = c.post(url+'/practice/answer', json=answer)
        assert first.status_code == 200 and first.json()['choice']==answer['choice']
        assert c.post(url+'/practice/answer', json={**answer,'choice':q['options'][1]['id']}).json()==first.json()
        assert c.post(url+'/practice',json=body).json()['first_attempt']==first.json()
        assert c.post(url+'/practice/answer',json={**answer,'files':{'a.py':'print(3)'}}).status_code==409
        assert len([e for e in c.get(url+'/learning').json()['items'] if e['kind']=='practice-first-answer'])==1


def test_non_python_and_empty_draft_do_not_assign_generic_practice():
    with TestClient(create_workbench()) as c:
        c.post('/api/session')
        url='/api/projects/'+c.post('/api/projects',json={'name':'new'}).json()['id']
        for path,code in [('a.md','notes'),('a.py','')]:
            assert c.post(url+'/practice',json={'files':{path:code}, 'path':path}).json()=={'available':False}

