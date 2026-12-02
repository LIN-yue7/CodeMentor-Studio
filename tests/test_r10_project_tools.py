import asyncio
import json
import sys

from fastapi.testclient import TestClient


def test_project_map_resolves_alias_and_shows_control_flow_without_executing():
    from app.services.project_structure import project_structure
    files = {'main.py':'from inventory import price as cost\nprint(cost(0))\n',
             'inventory.py':'def price(n):\n    if n is None:\n        return 8\n    return n\n',
             'unused.py':'def price(n):\n    return 99'}
    graph = project_structure(files)
    edge, = graph['calls']
    assert (edge['source']['path'], edge['source']['line'], edge['target']['path'], edge['target']['line']) == ('main.py',2,'inventory.py',1)
    branch, = graph['branches']
    assert branch['condition'] == 'n is None' and branch['body_line'] == 3
    assert branch['else_line'] is None and branch['following_line'] == 4
    shadow = dict(files, **{'main.py':'from inventory import price as cost\ndef other(cost):\n    return cost(2)'})
    assert project_structure(shadow)['calls'] == []


def test_mcp_standard_stdio_discovery_and_restricted_trial(tmp_path):
    from mcp import Client, StdioServerParameters
    fixture = tmp_path / 'workspace.json'
    fixture.write_text(json.dumps({'name':'reader','entry':'main.py','active':'main.py',
                                   'files':{'main.py':'x = int(input())\nprint(x * x)'}}), encoding='utf-8')
    async def use():
        async with Client(StdioServerParameters(command=sys.executable,
                      args=['-m','app.services.project_mcp',str(fixture)])) as client:
            tools = (await client.list_tools()).tools
            assert {'get_current_file','try_input','get_call_graph'} <= {tool.name for tool in tools}
            result = await client.call_tool('try_input', {'stdin':['4']})
            assert result.structured_content['stdout'] == '16\n'
            assert result.structured_content['assertions'] == 'not-checked'
            invalid = await client.call_tool('get_current_file', {'path':'missing.py'})
            assert invalid.is_error
    asyncio.run(use())


def test_project_graph_and_mcp_discovery_through_learner_routes():
    from app.workbench import create_workbench
    with TestClient(create_workbench()) as client:
        client.post('/api/session')
        project = '/api/projects/' + client.post('/api/projects',json={'name':'demo'}).json()['id']
        graph = client.post(project+'/structure',json={'files':{'a.py':'if bad:\n'}, 'path':'a.py'})
        assert graph.status_code == 200 and graph.json()['parse_errors'][0]['path'] == 'a.py'
        schema = client.get(project+'/tools')
        assert schema.status_code == 200 and schema.json()['protocol'] == 'MCP'
        assert any(t['name']=='try_input' and 'stdin' in t['schema']['properties'] for t in schema.json()['tools'])
