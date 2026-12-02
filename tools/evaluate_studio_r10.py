"""Run preregistered, synthetic teaching questions through the real project API.

Supply an official DeepSeek configuration *outside* the repository. Both arms
share a persisted fail-closed ledger. Raw content below is synthetic; HTTP
headers, authentication material and machine configuration are never recorded.
"""
import argparse
import base64
import asyncio
import json
import math
import os
import sys
from pathlib import Path
from time import perf_counter

import httpx
from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / 'evaluation/studio-r10/teaching-cases.json'
CAP_REQUESTS, CAP_CNY = 60, 15.0


def save(path, value):
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
    tmp.replace(path)


class RecordedStream(httpx.AsyncByteStream):
    """Yield decoded provider chunks immediately and retain a copy for the receipt."""

    def __init__(self, response, record, path, start):
        self.response = response
        self.record = record
        self.path = path
        self.start = start

    async def __aiter__(self):
        body = bytearray()
        count = 0
        try:
            async for chunk in self.response.aiter_bytes():
                if not count:
                    self.record['first_chunk_ms'] = round((perf_counter() - self.start) * 1000)
                count += 1
                body.extend(chunk)
                yield chunk
            if 'text/event-stream' in self.response.headers.get('content-type', ''):
                self.record['provider_sse'] = body.decode('utf-8')
            else:
                try:
                    data = json.loads(body)
                except ValueError:
                    self.record['parse_error'] = True
                else:
                    self.record.update(model=data.get('model'), choices=data.get('choices', []),
                                       usage=data.get('usage', {}))
            self.record['status'] = 'returned'
        except BaseException as error:
            self.record.update(status='failed', error_type=type(error).__name__)
            raise
        finally:
            self.record.update(received_chunks=count, elapsed_ms=round((perf_counter() - self.start) * 1000))
            save(self.path, self.record)

    async def aclose(self):
        await self.response.aclose()


class MeteredTransport(httpx.AsyncBaseTransport):
    def __init__(self, folder):
        self.folder = folder
        self.transport = httpx.AsyncHTTPTransport(retries=0)
        self.job = 'unknown'

    async def handle_async_request(self, request):
        if request.url.scheme != 'https' or request.url.host != 'api.deepseek.com' or request.url.path != '/v1/chat/completions':
            raise RuntimeError('Only the official chat-completions endpoint is authorized.')
        body = await request.aread()
        payload = json.loads(body)
        if payload.get('model') != 'deepseek-flash' or not 1 <= payload.get('max_tokens', 0) <= 2400:
            raise RuntimeError('Unapproved model or token limit.')
        ledger_path = self.folder / 'budget.json'
        ledger = json.loads(ledger_path.read_text(encoding='utf-8')) if ledger_path.exists() else {'http_attempts':0,'reserved_cny':0}
        attempts, prior = ledger['http_attempts'], ledger['reserved_cny']
        if type(attempts) is not int or not 0 <= attempts < CAP_REQUESTS or not math.isfinite(prior) or not 0 <= prior < CAP_CNY:
            raise RuntimeError('Experiment request or reservation cap reached.')
        reserve = ((len(body) + 2048) * 0.30 + payload['max_tokens'] * 1.20) * 10 / 1_000_000
        if prior + reserve > CAP_CNY:
            raise RuntimeError('Experiment cost cap reached.')
        number = attempts + 1
        save(ledger_path, {'http_attempts':number,'reserved_cny':round(prior + reserve, 9),
                           'caps':{'requests':CAP_REQUESTS,'cny':CAP_CNY},
                           'method':'每次发出前按 UTF-8 字节上界+2048 输入、输出上限、峰价、10 CNY/USD 预留；失败保留预留额。'})
        target = self.folder / f'http-{number:03}.json'
        evidence = {'job':self.job,'model_request':payload, 'status':'started', 'reserved_cny':reserve}
        save(target, evidence)
        start = perf_counter()
        try:
            response = await self.transport.handle_async_request(request)
        except BaseException as error:
            evidence.update(status='failed', error_type=type(error).__name__,
                            elapsed_ms=round((perf_counter() - start) * 1000))
            save(target, evidence)
            raise
        evidence['http_status'] = response.status_code
        headers = [(k, v) for k, v in response.headers.multi_items()
                   if k not in ('content-length', 'content-encoding')]
        return httpx.Response(response.status_code, headers=headers, extensions=response.extensions,
                              stream=RecordedStream(response, evidence, target, start))

    async def aclose(self):
        await self.transport.aclose()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--arm', choices=('r9','r10'), required=True)
    parser.add_argument('--checkout', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--env-file', type=Path, required=True)
    parser.add_argument('--run-label', choices=('primary','latency-recheck','protocol-recheck','stream-check'), default='primary')
    parser.add_argument('--case', action='append', default=[])
    parser.add_argument('--vision-only', action='store_true')
    parser.add_argument('--allow-paid', action='store_true', required=True)
    args = parser.parse_args()
    args.output.mkdir(exist_ok=True, parents=True)
    folder = args.output.resolve()
    checkout = args.checkout.resolve()
    sys.path.insert(0, str(checkout))
    os.environ['DATABASE__SQLITE_PATH'] = str(folder / (args.arm+'-local.sqlite3'))
    os.environ['CODEMENTOR_AI_MODE'] = 'live'
    from fastapi.testclient import TestClient
    from app.core.llm_client import GenericLLMClient, LLMClientConfig
    from app.workbench import create_workbench

    if not Path(sys.modules['app.workbench'].__file__).resolve().is_relative_to(checkout):
        raise RuntimeError('Wrong implementation loaded.')
    values = dotenv_values(args.env_file)
    from urllib.parse import urlsplit
    base = values.get('LLM__MODELS__DEEPSEEK__BASE_URL') or values.get('LLM__BASE_URL') or 'https://api.deepseek.com'
    explicit = values.get('LLM__MODELS__DEEPSEEK__API_KEY')
    if urlsplit(base).hostname != 'api.deepseek.com' or (not explicit and values.get('LLM__PROVIDER') != 'deepseek'):
        raise SystemExit('Configured credential does not belong to the official DeepSeek provider.')
    key = explicit or values.get('LLM__API_KEY')
    if not key:
        raise SystemExit('Official DeepSeek key unavailable.')
    manifest = json.loads(FIXTURES.read_text(encoding='utf-8'))
    cases = manifest['cases'][:manifest['paired']] if args.arm == 'r9' else manifest['cases']
    if args.case:
        cases = [c for c in cases if c['id'] in args.case]
    transport = MeteredTransport(folder)
    model = GenericLLMClient(LLMClientConfig(model_name='deepseek-flash',base_url='https://api.deepseek.com/v1',
        api_key=key,thinking_mode='disabled',max_retries=0,max_tokens=2400,temperature=0,
        timeout_seconds=23 if args.run_label=='primary' else 55), transport=transport)
    app = create_workbench(model=model)
    # Inject the metered *real* transport for safety. The product's default
    # "simulated" injection label is reserved for test doubles.
    app.state.tutor.mode = 'live'
    with (folder / 'active.lock').open('x') as lock:
        lock.write(str(os.getpid()))
    try:
        with TestClient(app) as browser:
            browser.post('/api/session').raise_for_status()
            if args.vision_only:
                transport.job = 'r10-vision-square' + ('-protocol-recheck' if args.run_label=='protocol-recheck' else '')
                dest = folder / (transport.job+'.json')
                if dest.exists():
                    raise RuntimeError('This image trial already has a recorded outcome.')
                project = browser.post('/api/projects',json={'name':'synthetic-image'}).json()['id']
                encoded = base64.b64encode((FIXTURES.parent/'square-task.png').read_bytes()).decode()
                result = browser.post('/api/projects/'+project+'/vision',json={'consent':True,'png':encoded})
                save(dest,{'synthetic_image':'square-task.png','http_status':result.status_code,'result':result.json()})
                print(result.status_code, flush=True)
                browser.portal.call(model.aclose)
                return
            for case in cases:
                job = args.arm + '-' + case['id']
                if args.run_label != 'primary':
                    job += '-' + args.run_label
                dest = folder / (job + '.json')
                if dest.exists():
                    continue
                transport.job = job
                url = '/api/projects/' + browser.post('/api/projects',json={'name':job}).json()['id']
                body = {'files':case['files'], 'path':case['entry'], 'revision':0, 'request':case['task'], 'use_tools':True}
                if args.arm == 'r10':
                    body.update(entry=case['entry'],coach_version='r10')
                preview = browser.post(url+'/review-preview',json=body)
                preview.raise_for_status()
                browser.post(url+'/privacy',json={'allow_external':True}).raise_for_status()
                start=perf_counter()
                response=browser.post(url+'/review-stream',json=body)
                response.raise_for_status()
                events=[json.loads(line) for line in response.text.splitlines()]
                record={'case':case['id'],'arm':args.arm,'events':events,'elapsed_ms':round((perf_counter()-start)*1000)}
                save(dest, record)
                final=events[-1]['data']
                print(job, final.get('status'), final.get('failure_kind',''), len(final.get('tool_trace',[])), flush=True)
                if final.get('failure_kind') in {'provider-auth','provider-connection','provider-rate-limit'}:
                    print('Provider unavailable; preserving this failure.',flush=True)
                    break
            browser.portal.call(model.aclose)
    finally:
        (folder / 'active.lock').unlink(missing_ok=True)


if __name__ == '__main__':
    main()

