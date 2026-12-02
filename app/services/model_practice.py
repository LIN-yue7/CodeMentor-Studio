"""Generate an independent prediction question. The interpreter supplies the answer."""
import asyncio
import hashlib
from random import SystemRandom
from typing import Annotated

from fastapi import HTTPException
from pydantic import BaseModel, Field, ValidationError

from app.core.llm_client import LLMError, LLMMessage
from app.services.project_runs import execute_trial
from app.services.studio_models import request_model


class Proposal(BaseModel):
    code: str = Field(min_length=1, max_length=550)
    distractors: list[Annotated[str, Field(min_length=1, max_length=100)]] = Field(min_length=2, max_length=2)


def variant_key(local_id):
    return hashlib.sha256(('model-variant-v1/' + local_id).encode()).hexdigest()


async def generate(request, tutor, owner, local):
    if tutor.mode == 'local' and not request.headers.get('x-studio-model'):
        raise HTTPException(409, '请以 Live 模式配置对话模型后再生成。')
    if not tutor.reserve(owner):
        raise HTTPException(429, '当前模型请求已达到额度。')
    try:
        async with request_model(request, tutor.model) as model, asyncio.timeout(45):
            response = await model.chat_once([
                LLMMessage('system', '为 Python 初学者生成指定概念的新预测题。返回 JSON 对象，code 是独立可执行的 Python 程序，最后 print 一个简短值。只用基本控制流、列表、函数和算术，无导入和输入。distractors 是两个不等于实际输出的简短、互不相同的可能误答字符串。'),
                LLMMessage('user', local['label']),
            ], temperature=0.6, max_tokens=650)
        proposal = Proposal.model_validate_json(response.content)
    except (TimeoutError, ValidationError, LLMError) as exc:
        raise HTTPException(502, '模型未返回可核验的新题，本地练习仍可作答。') from exc
    finally:
        tutor.active -= 1
    trial = await asyncio.to_thread(execute_trial, {'exercise.py': proposal.code}, 'exercise.py')
    correct = trial['stdout'].rstrip('\n')
    choices = [correct, *(item.strip() for item in proposal.distractors)]
    if (trial['run_status'] != 'completed' or len(correct) > 100 or '\n' in correct
            or not all(choices) or len(set(choices)) != 3):
        raise HTTPException(422, '新题未通过执行或唯一答案检查，请重新生成。')
    SystemRandom().shuffle(choices)
    return {
        'question': dict(id=variant_key(local['id']), topic=local['topic'], label=local['label'],
                         prompt='预测这段程序的输出。', code=proposal.code, source='model-executed',
                         options=[dict(id=str(i), text=value) for i, value in enumerate(choices)]),
        'correct':str(choices.index(correct)), 'reason':f'在受限解释器中实际运行，标准输出为 {correct}。',
    }
