"""Paired ablation on four fixed original questions. No student files or tool calls."""
import argparse
import asyncio
import json
import os
import secrets
import sys
from pathlib import Path
from time import perf_counter

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


async def compare(cases, previews, folder, secret, only_pairs=None):
    from app.core.llm_client import GenericLLMClient, LLMClientConfig
    from app.services.project_review import review
    from app.services.workbench_tutor import Tutor
    from evaluate_studio_r10 import MeteredTransport, save
    transport = MeteredTransport(folder)
    model = GenericLLMClient(LLMClientConfig(model_name='deepseek-flash', base_url='https://api.deepseek.com/v1',
        api_key=secret, thinking_mode='disabled', max_tokens=2400, temperature=0, timeout_seconds=55,
        max_retries=0), transport=transport)
    tutor = Tutor(model)
    tutor.mode = 'live'
    try:
        for i, (case, preview) in enumerate(zip(cases, previews)):
            for arm in (['off','on'] if i in (0,3) else ['on','off']):
                if only_pairs is not None and (case['id'], arm) not in only_pairs:
                    continue
                transport.job = 'knowledge-' + case['id'] + '-' + arm
                path = folder / (transport.job + '.json')
                if path.exists():
                    continue
                context = dict(preview, knowledge=preview['knowledge'] if arm=='on' else [])
                events = []
                start = perf_counter()
                async def emit(event, data):
                    events.append({'event':event,'ms':round((perf_counter()-start)*1000)})
                result = await review(tutor,'synthetic-evaluation',context,'collaborate',on_event=emit)
                save(path, {'question':case['id'],'arm':arm,'data':result,'events':events,
                            'knowledge_topics':[n['topic'] for n in context['knowledge']]})
    finally:
        await model.aclose()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--env-file',type=Path)
    parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--allow-paid',action='store_true')
    parser.add_argument('--offline',action='store_true',help='Score retrieval without credentials or model calls.')
    args = parser.parse_args()
    folder = args.output.resolve()
    if args.offline:
        from offline_knowledge_eval import evaluate
        return evaluate(ROOT, folder)
    if not args.allow_paid or not args.env_file:
        parser.error('Live evaluation requires --allow-paid and --env-file; use --offline for retrieval.')
    folder.mkdir(parents=True, exist_ok=True)
    from dotenv import dotenv_values
    from fastapi.testclient import TestClient
    from app.workbench import create_workbench
    from evaluate_studio_r10 import save
    os.environ['DATABASE__SQLITE_PATH'] = str(folder/'knowledge-synthetic.sqlite3')
    values = dotenv_values(args.env_file)
    if values.get('LLM__PROVIDER') != 'deepseek' or not values.get('LLM__API_KEY'):
        raise ValueError('请提供本机官方 DeepSeek 配置。')
    with (folder/'active.lock').open('x') as lock:
        lock.write(str(os.getpid()))
    try:
        cases = json.loads((ROOT/'evaluation/studio-r10/teaching-knowledge-pairs.json').read_text(encoding='utf8'))['cases']
        with TestClient(create_workbench()) as client:
            client.post('/api/session').raise_for_status()
            previews = []
            for case in cases:
                project = client.post('/api/projects',json={'name':case['id']}).json()['id']
                response = client.post(f'/api/projects/{project}/review-preview',json={'files':case['files'],
                    'path':case['entry'],'entry':case['entry'],'request':case['task'],'revision':0,'use_tools':False,
                    'cursor_line':case['cursor_line'],'coach_version':'r10'})
                response.raise_for_status()
                previews.append(response.json())
        asyncio.run(compare(cases, previews, folder, values['LLM__API_KEY']))
        blind, key = [], {}
        for case in cases:
            identifier = case['id']
            arms = ['on','off'] if secrets.randbelow(2) else ['off','on']
            candidates = {}
            for letter, arm in zip('AB',arms):
                trial = json.loads((folder/f'knowledge-{identifier}-{arm}.json').read_text(encoding='utf8'))['data']
                candidates[letter] = {'status':trial['status'],'review':trial['review']}
            key[identifier] = dict(zip('AB',arms))
            blind.append(dict(case,candidates=candidates))
        if not (folder/'knowledge-blind.json').exists():
            save(folder/'knowledge-key.json',key)
            save(folder/'knowledge-blind.json',blind)
    finally:
        (folder/'active.lock').unlink()


if __name__ == '__main__':
    main()
