import base64
from io import BytesIO
from types import SimpleNamespace
from zipfile import ZipFile

from fastapi.testclient import TestClient
from PIL import Image
import pytest

from app.workbench import create_workbench


@pytest.mark.parametrize("fmt", ["PNG","JPEG","WEBP"])
def test_vision_accepts_real_image_over_default_body_limit(sqlite_path, fmt):
    image = Image.effect_noise((800, 400), 100).convert("RGB")
    raw = BytesIO()
    image.save(raw, format=fmt, quality=92)
    encoded = base64.b64encode(raw.getvalue()).decode()
    assert 80_000 < len(encoded) < 2_000_000
    class Vision:
        async def chat_once(self, messages, **kwargs):
            assert messages[-1].content[0]["image_url"]["url"].startswith("data:image/"+fmt.lower()+";base64,")
            return SimpleNamespace(model="local-test-double",content='{"task":"square","uncertain":[],"samples":[]}')
    with TestClient(create_workbench(model=Vision())) as c:
        c.post("/api/session")
        pid = c.post("/api/projects",json={"name":"vision"}).json()["id"]
        url = "/api/projects/"+pid+"/vision"
        assert c.post(url,json={"png":encoded,"consent":True}).json()["task"]=="square"
        assert c.post("/api/projects",json={"name":encoded}).status_code == 413
        assert c.post(url,json={"png":"A"*(2*1024*1024),"consent":True}).status_code == 413


def test_evidence_drives_practice_and_report(sqlite_path):
    with TestClient(create_workbench()) as c:
        c.post("/api/session")
        pid=c.post("/api/projects",json={"name":"诊断记录"}).json()["id"]
        url="/api/projects/"+pid
        files={"main.py":"xs=[2]\nprint(xs[0] / 0)"}
        run=c.post(url+"/runs",json={"entry":"main.py","files":files}).json()
        assert run["error"]["type"]=="ZeroDivisionError"
        data={"files":files,"entry":"main.py","path":"main.py"}
        q=c.post(url+"/practice",json=data).json()
        assert q["topic"]=="division"
        correct=next(o["id"] for o in q["options"] if o["text"]=="count 等于 0")
        assert c.post(url+"/practice/answer",json={**data,"question_id":q["id"],"choice":correct}).json()["correct"]
        report=c.get(url+"/insights").json()
        assert report["axes"][1]["total"]==1 and report["axes"][3]["positive"]==1
        doc=c.get(url+"/insights?word=true")
        with ZipFile(BytesIO(doc.content)) as z:
            assert "诊断记录" in z.read("word/document.xml").decode()

def test_model_variant_scores_executed_output_and_keeps_first_attempt(sqlite_path):
    calls = []
    class Model:
        async def chat_once(self, messages, **kwargs):
            calls.append(messages[-1].content)
            return SimpleNamespace(content='{"code":"xs=[4,7]\\nprint(xs[1])","distractors":["4","1"]}')
    with TestClient(create_workbench(model=Model())) as c:
        c.post('/api/session')
        pid = c.post('/api/projects', json={'name':'practice'}).json()['id']
        url = '/api/projects/'+pid
        data = {'files':{'main.py':'xs=[41]\nprint(xs[0])'}, 'path':'main.py', 'entry':'main.py'}
        assert c.post(url+'/practice/variant', json=data).status_code == 403
        c.post(url+'/privacy', json={'allow_external':True})
        q = c.post(url+'/practice/variant', json=data).json()
        assert q['code'] == 'xs=[4,7]\nprint(xs[1])'
        choice = next(x['id'] for x in q['options'] if x['text']=='7')
        first = c.post(url+'/practice/answer', json=dict(data,choice=choice,question_id=q['id'])).json()
        assert first['correct']
        other = str((int(choice)+1)%3)
        assert c.post(url+'/practice/answer',json=dict(data,choice=other,question_id=q['id'])).json() == first
        assert c.post(url+'/practice/variant',json=data).json()['first_attempt']==first
        assert calls == ['序列下标']
