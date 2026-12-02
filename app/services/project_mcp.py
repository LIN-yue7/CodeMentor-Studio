"""MCP tools scoped to one virtual project. Use stdio with an explicit R10 JSON export."""
import argparse
import asyncio
import hashlib
import json
from pathlib import Path

from mcp import Client, stdio_server, types
from mcp.server.lowlevel import Server

from app.services.project_agent import (StrictArgs, SearchArgs, TOOLS, TRIAL_TOOL,
    _dispatch, _fit, _json, _safe_path, _sensitive)
from app.services.project_structure import project_structure

GRAPH_NAME = 'get_call_graph'
NOTES_NAME = 'search_teaching_notes'


def project_server(snapshot, initial_snippets=()):
    """Bind each server to a private copy prepared by its caller for this request."""
    descriptions = [s['function'] for s in [*TOOLS, TRIAL_TOOL]] + [
        {'name': GRAPH_NAME, 'description': 'Inspect explicit static Python call sites, definitions and branches. No execution.',
         'parameters': StrictArgs.model_json_schema()},
        {'name': NOTES_NAME, 'description': 'Retrieve local Python teaching notes for a question about the current file. These are language references.',
         'parameters': SearchArgs.model_json_schema()},
    ]
    registry = [types.Tool(name=t['name'], description=t['description'], inputSchema=t['parameters'])
                for t in descriptions]
    seen = list(initial_snippets)

    async def list_tools(ctx, params):
        return types.ListToolsResult(tools=registry)

    async def call_tool(ctx, params):
        args = params.arguments or {}
        if _sensitive(args):
            output = {'status': 'rejected', 'reason': 'sensitive-arguments'}
        elif params.name == GRAPH_NAME:
            StrictArgs.model_validate(args)
            output = _fit({'status': 'ok', **project_structure(snapshot['files'])})
        elif params.name == NOTES_NAME:
            from app.services.knowledge_rag import concept_notes
            search = SearchArgs.model_validate(args)
            output = {'status':'ok', 'notes':concept_notes(snapshot['files'],snapshot['path'],search.query,search.limit)}
        else:
            output = _dispatch(snapshot, params.name, args, seen)
        if _sensitive(output):
            output = {'status':'rejected','reason':'sensitive-content'}
        seen.extend(output.get('snippets', []))
        return types.CallToolResult(content=[types.TextContent(type='text', text=_json(output))],
            structuredContent=output, isError=output['status']=='rejected')

    return Server('codementor-project', version='10.0', on_list_tools=list_tools, on_call_tool=call_tool)


async def inspect_registry():
    async with Client(project_server({})) as client:
        tools = (await client.list_tools()).tools
    return {'protocol':'MCP', 'server':'codementor-project',
            'tools':[{'name':t.name, 'description':t.description, 'schema':t.input_schema} for t in tools]}


async def stdio(path):
    from app.api.workbench_projects import SaveProject
    with path.open('rb') as stream:
        raw = stream.read(400001)
    if len(raw) > 400000:
        raise ValueError('项目导出文件超过 400 KB。')
    project = json.loads(raw.decode('utf-8-sig'))
    files = SaveProject.bounded_files(project['files'])
    entry = project['entry']
    active = project.get('active') or entry
    if entry not in files or active not in files:
        raise ValueError('请提供含有效入口和当前文件的项目导出。')
    if _sensitive(files) or not all(_safe_path(p) for p in files):
        raise ValueError('导出中包含受限文件路径或疑似凭据。')
    snapshot = {'files':files, 'entry':entry, 'path':active, 'coach_version':'r10',
                'buffer_hash':hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()}
    server = project_server(snapshot)
    async with stdio_server() as (reader, writer):
        await server.run(reader, writer, server.create_initialization_options())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('project', type=Path)
    asyncio.run(stdio(parser.parse_args().project))
