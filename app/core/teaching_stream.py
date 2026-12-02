"""Assemble provider SSE chunks while emitting only the learner-facing explanation."""
import json
import re


def visible_explanation(text):
    match = re.match(r'^\s*\{\s*"explanation"\s*:\s*"', text)
    if not match:
        return ''
    start = match.end()-1
    try:
        return json.JSONDecoder().raw_decode(text[start:])[0]
    except json.JSONDecodeError:
        # Decode complete JSON escapes only. An unfinished quote/escape belongs to the next chunk.
        part = re.match(r'"((?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*)', text[start:])
        if not part:
            return ''
        return json.loads('"'+part[1]+'"')


async def collect(stream, on_preview):
    content, reasoning, calls = '', '', {}
    usage, model, finish, visible = {}, '', None, ''
    async with stream:
        async for chunk in stream:
            model = chunk.model or model
            if chunk.usage:
                usage = chunk.usage.model_dump()
            if not chunk.choices:
                continue
            choice = chunk.choices[0]
            finish = choice.finish_reason or finish
            delta = choice.delta
            reasoning += getattr(delta,'reasoning_content','') or ''
            content += delta.content or ''
            if len(content)>20000:
                raise ValueError('模型回复超过允许长度。')
            new = visible_explanation(content)
            if new and new!=visible and (len(new)-len(visible)>=10 or finish):
                await on_preview(new)
                visible = new
            for call in delta.tool_calls or []:
                if not 0 <= call.index < 6:
                    raise ValueError('模型工具调用数超过单轮限制。')
                item=calls.setdefault(call.index,{'type':'function','id':'','function':{'name':'','arguments':''}})
                item['id'] += call.id or ''
                if call.function:
                    item['function']['name'] += call.function.name or ''
                    item['function']['arguments'] += call.function.arguments or ''
    if finish is None:
        raise ValueError('模型事件流中断，未收到结束标记。')
    message={'role':'assistant','content':content}
    if calls:
        message['tool_calls']=[calls[i] for i in sorted(calls)]
    if reasoning:
        message['reasoning_content']=reasoning
    return {'model':model,'usage':usage,'choices':[{'message':message,'finish_reason':finish}]}

