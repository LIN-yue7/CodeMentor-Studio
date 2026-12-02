"""Per-request provider selection. Credentials never enter the database or review cache."""
from contextlib import asynccontextmanager
from fastapi import HTTPException
from app.core.config import get_settings
from app.core.llm_client import LLMClientConfig, dynamic_llm_client, get_llm_client

PRESETS = {
    'glm-4v-flash': 'https://open.bigmodel.cn/api/paas/v4',
    'qwen-vl-plus': 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    'gpt-4o-mini': 'https://api.openai.com/v1',
    'deepseek-flash': 'https://api.deepseek.com/v1',
    'qwen3-vl-plus': 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    'qwen-plus': 'https://dashscope.aliyuncs.com/compatible-mode/v1',
}

@asynccontextmanager
async def request_model(request, fallback=None, *, vision=False):
    name = request.headers.get('x-studio-model')
    if not name and vision and not fallback:
        settings = get_settings().vision_llm
        if not settings.model or not settings.base_url or not settings.api_key.get_secret_value():
            raise HTTPException(409, '请在页面选择视觉模型，或在服务器配置 VISION_LLM__MODEL、BASE_URL 和 API_KEY。')
        config = LLMClientConfig(model_name=settings.model, base_url=settings.base_url,
                                 api_key=settings.api_key, max_retries=0)
        async with dynamic_llm_client(config) as model:
            yield model
        return
    if not name:
        yield fallback or get_llm_client()
        return
    if name not in PRESETS or (vision and name in ('qwen-plus', 'deepseek-flash')):
        raise HTTPException(422, '所选模型不支持此请求。')
    key = request.headers.get('x-studio-key', '').strip()
    if not key or len(key) > 500:
        raise HTTPException(422, '请填写所选服务商的 API Key。')
    config = LLMClientConfig(model_name=name, base_url=PRESETS[name], api_key=key, max_retries=0)
    async with dynamic_llm_client(config) as model:
        yield model
