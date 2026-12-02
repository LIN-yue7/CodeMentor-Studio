"""Retrieval-only ablation; gold IDs and answer rubrics never enter the retriever."""
import json
from pathlib import Path

from app.services.knowledge_rag import retrieve


def evaluate(root, folder):
    cases = root / "evaluation/studio-r10"
    originals = {case["id"]: case for case in json.loads((cases / "teaching-knowledge-pairs.json").read_text("utf8"))["cases"]}
    probes = json.loads((cases / "knowledge-retrieval-probes.json").read_text("utf8"))
    rows = []
    arms = {"off": None, "bm25": (False, False), "bm25_ast": (True, False), "bm25_ast_vector_rrf": (True, True)}
    for name, target, *extra in probes:
        if extra:
            code, question = extra
        else:
            case = originals[name]
            code, question = case["files"][case["entry"]], case["task"]
        ranking = {}
        for arm, config in arms.items():
            found = retrieve(code, question, use_ast=config[0], vectors=config[1]) if config else []
            ranking[arm] = [c["id"] for c in found]
        rows.append({"case": name, "gold": target, "top3": ranking})
    def metrics(subset, arm):
        hits, recall, rr = [], [], []
        for row in subset:
            targets = set(row["gold"])
            ranks = [i for i, doc in enumerate(row["top3"][arm], 1) if doc in targets]
            hits.append(bool(ranks))
            recall.append(len(ranks)/len(targets))
            rr.append(1/min(ranks) if ranks else 0)
        return dict(n=len(subset), hits_at_3=sum(hits), mean_recall_at_3=round(sum(recall)/len(subset),4),
                    mrr_at_3=round(sum(rr)/len(subset),4))
    summary = {group: {arm:metrics(subset, arm) for arm in arms} for group, subset in
               [("all",rows),("original_four",rows[:4]),("extra_twelve",rows[4:])]}
    result = {"scope":"检索消融，按人工指定相关卡片 ID 计算；同域开发样本，未测真实模型答复质量或学生学习效果。",
              "metrics":summary, "cases":rows}
    folder.mkdir(parents=True, exist_ok=True)
    (folder/"knowledge-offline-ablation.json").write_text(json.dumps(result, ensure_ascii=False, indent=2)+"\n","utf8")
    print(json.dumps(summary, indent=2))

