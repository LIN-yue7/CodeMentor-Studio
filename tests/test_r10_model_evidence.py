import asyncio
import json
from types import SimpleNamespace
from fastapi.testclient import TestClient
from app.core.teaching_stream import collect, visible_explanation
from app.services.project_review_quality import check_confirmed_cases
from app.services.project_runs import compact_evidence,run_project
from app.workbench import create_workbench


def test_invalid_teaching_output_explains_field_without_echoing_model_text():
    from app.services.project_review import review
    from app.services.workbench_tutor import Tutor

    class BadReply:
        async def chat(self, messages, **kwargs):
            return SimpleNamespace(content='{"explanation":[],"hints":["private sample"]}',
                truncated=False, model='fixture', usage=SimpleNamespace(prompt_tokens=1, completion_tokens=1, total_tokens=2))

    outcome = asyncio.run(review(Tutor(BadReply()), 'test', {'coach_version':'r10','snippets':[]}, 'collaborate'))
    assert outcome['failure_kind'] == 'invalid-output'
    assert 'explanation' in outcome['reason'] and 'private sample' not in outcome['reason']


def test_single_turn_sends_no_tool_schema_and_receives_real_partial_explanation():
    import httpx
    from app.core.llm_client import GenericLLMClient, LLMClientConfig
    from app.services.workbench_tutor import Tutor
    from app.services.project_review import review

    card = {'explanation':'这是可直接显示的完整教学说明。','hints':['检查边界。'],
            'citations':[{'path':'main.py','line':1,'quote':'print(3)'}]}
    chunk = {'id':'demo','object':'chat.completion.chunk','created':0,'model':'deepseek-flash',
             'choices':[{'index':0,'delta':{'content':json.dumps(card,ensure_ascii=False)},'finish_reason':'stop'}]}
    def serve(req):
        body = json.loads(req.content)
        assert body['stream'] and body['response_format']['type'] == 'json_object'
        assert 'tools' not in body and 'tool_choice' not in body
        return httpx.Response(200,headers={'content-type':'text/event-stream'},
                              text='data: '+json.dumps(chunk)+'\n\ndata: [DONE]\n\n')
    async def check():
        model = GenericLLMClient(LLMClientConfig(model_name='deepseek-flash',base_url='https://example.invalid/v1',
                                                 api_key='test'),transport=httpx.MockTransport(serve))
        events = []
        async def log(name, data):
            events.append((name,data))
        try:
            outcome = await review(Tutor(model),'test',{'coach_version':'r10','buffer_hash':'case',
                                   'snippets':card['citations']},'collaborate',on_event=log)
        finally:
            await model.aclose()
        assert outcome['status'] == 'accepted'
        assert ('teaching-preview', {'text':card['explanation']}) in events
    asyncio.run(check())


def test_explanation_stream_preserves_json_escapes_and_hides_other_fields():
    value = {'explanation':'比较 "0" 和 0。\n读出下一行。','teaching':{'mechanism':'原理'}}
    raw = json.dumps(value, ensure_ascii=False)
    partials = [visible_explanation(raw[:end]) for end in range(1,len(raw)+1)]
    assert all(value['explanation'].startswith(s) for s in partials)
    assert partials[-1] == value['explanation']
    assert visible_explanation('{"reasoning_content":"内部值"}') == ''


def test_patch_rechecks_previously_passing_and_failing_cases():
    before={'score.py':'v = int(input())\nif v:\n    print(v)\nelse:\n    print(8)'}
    cases=[{'name':'零','stdin':['0'],'expected_stdout':'0'},{'name':'七','stdin':['7'],'expected_stdout':'7'}]
    evidence=compact_evidence(run_project(before,'score.py',[],cases))
    snap={'entry':'score.py','execution_result':evidence}
    assert check_confirmed_cases(snap,{'score.py':'print(int(input()))'})['totals']['passed']==2
    assert check_confirmed_cases(snap,{'score.py':'print(0)'})['status']=='withheld'


def test_practice_sse_request_finishes_with_visible_permission_error():
    with TestClient(create_workbench()) as client:
        client.post('/api/session')
        url='/api/projects/'+client.post('/api/projects',json={'name':'local'}).json()['id']
        body={'files':{'main.py':'print(1)'},'path':'main.py','revision':0,'coach_version':'r10','use_tools':True}
        assert client.post(url+'/review-stream',json=body).status_code==403
        client.post(url+'/privacy',json={'allow_external':True})
        r=client.post(url+'/review-stream',json=body,headers={'Accept':'text/event-stream'})
        assert 'text/event-stream' in r.headers['content-type']
        messages=[json.loads(line[6:]) for line in r.text.splitlines() if line.startswith('data: ')]
        assert messages[-1]['event']=='completed' and messages[-1]['data']['status']=='disabled'

