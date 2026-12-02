"""Exercise the product routes on fresh, owner-scoped project snapshots."""
from fastapi.testclient import TestClient

from app.workbench import create_workbench


def project(client):
    client.post("/api/session").raise_for_status()
    row = client.post("/api/projects", json={"name": "teaching"}).json()
    return "/api/projects/" + row["id"]


def test_coach_links_index_and_length_without_claiming_an_execution():
    files = {"main.py": "values = [4, 6]\nfor i in range(len(values) + 1):\n    print(values[i])"}
    with TestClient(create_workbench()) as client:
        url = project(client)
        response = client.post(url + "/coach/local", json={"path": "main.py", "files": files})
        assert response.status_code == 200
        issue, = response.json()["issues"]
        assert issue["location"] == {"path": "main.py", "line": 3}
        assert issue["source"] == "static" and "len(values)" in issue["principle"]
        assert "values[i]" in issue["summary"] and "range" in issue["hint"]


def test_unrelated_index_and_correct_iteration_do_not_raise_index_finding():
    with TestClient(create_workbench()) as client:
        url = project(client)
        for code in ("for i in range(len(a) + 1):\n    print(b[i])",
                     "for i in range(len(a)):\n    print(a[i])",
                     "for i in range(len(a) + 1):\n    if i < len(a):\n        print(a[i])"):
            result = client.post(url + "/coach/local", json={"files": {"a.py": code}, "path": "a.py"})
            assert result.status_code == 200 and result.json()["issues"] == []


def test_syntax_and_mismatching_selection_and_owner():
    with TestClient(create_workbench()) as client, TestClient(create_workbench()) as other:
        url = project(client)
        other.post("/api/session")
        body = {"files": {"work.py": "if True\n    print(4)"}, "path": "work.py"}
        assert other.post(url + "/coach/local", json=body).status_code == 404
        result = client.post(url + "/coach/local", json=body)
        assert result.status_code == 200 and result.json()["issues"][0]["source"] == "parser"
        assert client.post(url + "/coach/local", json={**body, "selection": "unrelated private text"}).status_code == 422


def test_two_hop_alias_retrieval_is_bound_to_called_symbol():
    from app.services.project_retrieval import retrieve_project
    files = {"ui.py": "from totals import view as v\nprint(v(2))",
             "totals.py": "from price import cost as rate\nfrom unrelated import ignore\ndef view(x):\n    return rate(x)\ndef other(x):\n    return ignore(x)",
             "price.py": "def cost(x):\n    return x + 1",
             "unrelated.py": "def ignore(x):\n    return 42"}
    result = retrieve_project(files, "ui.py", 2)
    assert {s["path"] for s in result["snippets"]} == {"ui.py", "totals.py", "price.py"}
    assert any(c["path"] == "price.py" and "二跳" in c["reasons"][0] for c in result["candidates"])


def test_r10_preview_discloses_actual_tool_scope_and_excludes_unrelated_selected_text():
    with TestClient(create_workbench()) as client:
        url = project(client)
        body = {"files": {"a.py": "print(4)", "notes.txt": "notes"}, "path": "a.py",
                "entry": "a.py", "selection": "print(4)", "revision": 0, "coach_version": "r10", "use_tools": True}
        result = client.post(url + "/review-preview", json=body)
        assert result.status_code == 200
        assert result.json()["focus"]["selection"] == "print(4)"
        assert set(result.json()["tool_scope"]["project_files"]) == {"a.py", "notes.txt"}
        assert client.post(url + "/review-preview", json={**body, "selection": "missing"}).status_code == 422


def test_client_project_id_retries_preserve_existing_files_across_sessions():
    import uuid
    key = str(uuid.uuid4())
    with TestClient(create_workbench()) as client, TestClient(create_workbench()) as other:
        for instance in (client, other):
            instance.post('/api/session')
        draft = {'name':'草稿','client_id':key}
        assert client.post('/api/projects',json=draft).json()['id'] == key
        saved = {'files':{'main.py':'print(42)'},'revision':0}
        client.post('/api/projects/'+key,json=saved).raise_for_status()
        assert client.post('/api/projects',json=draft).json()['files'] == saved['files']
        assert other.post('/api/projects',json=draft).json()['files'] == {'main.py':''}


def test_model_trial_is_optional_snapshot_bound_and_never_proves_expected_output():
    from app.services.project_agent import _dispatch
    from app.services.workspace_coach import snapshot_id
    files = {'main.py':'n = int(input())\nprint(n + 2)'}
    snapshot = {'path':'main.py','files':files,'buffer_hash':snapshot_id(files)}
    assert _dispatch(snapshot,'try_input',{'stdin':['4']})['status']=='rejected'
    result = _dispatch({**snapshot,'coach_version':'r10'},'try_input',{'stdin':['4']})
    assert result['stdout']=='6\n' and result['assertions']=='not-checked'
    assert result['run_status']=='completed' and result['last_events']
