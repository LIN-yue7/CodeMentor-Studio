"""Local Python teaching-card retrieval. Source code is parsed but never executed."""
import ast
import json
import math
import os
import re
from collections import Counter, defaultdict
from functools import lru_cache
from importlib.resources import files


def tokens(text):
    terms = []
    for token in re.findall(r"[a-zA-Z_]\w*|[\u3400-\u9fff]+", text.lower(), re.ASCII):
        if "\u3400" <= token[0] <= "\u9fff":
            terms.extend(token[i:i+2] for i in range(max(1, len(token)-1)))
        else:
            terms.append(token)
    return terms


def ast_features(code):
    try:
        root = ast.parse(code)
    except (SyntaxError, RecursionError, ValueError):
        return set()
    tags = set()
    for node in ast.walk(root):
        if isinstance(node, ast.arguments):
            if any(isinstance(d, (ast.List, ast.Dict, ast.Set)) for d in [*node.defaults, *node.kw_defaults]):
                tags.add("mutable_default")
        elif isinstance(node, ast.BinOp) and isinstance(node.op, ast.Mult):
            for arg in (node.left, node.right):
                if isinstance(arg, (ast.List, ast.Tuple)) and any(isinstance(x, (ast.List, ast.Dict, ast.Set)) for x in arg.elts):
                    tags.add("repeated_container")
        elif isinstance(node, ast.Call):
            if isinstance(node.func, ast.Name) and node.func.id == "map":
                tags.add("map_iterator")
            elif isinstance(node.func, ast.Attribute) and node.func.attr == "split":
                if not node.args and not node.keywords:
                    tags.add("split_whitespace")
                elif node.args and isinstance(node.args[0], ast.Constant) and isinstance(node.args[0].value, str):
                    tags.add("split_literal")
        elif isinstance(node, ast.Compare) and any(isinstance(op, (ast.Is, ast.IsNot)) for op in node.ops):
            tags.add("identity")
    return tags


@lru_cache(maxsize=1)
def index():
    cards = json.loads(files("knowledge_base").joinpath("python_misconceptions.json").read_text("utf8"))
    documents = [Counter(tokens(" ".join([c["topic"], c["topic"], c["example"], c["note"]]))) for c in cards]
    lengths = [sum(d.values()) for d in documents]
    df = Counter(t for d in documents for t in d)
    idf = {t: math.log1p((len(cards)-freq+.5)/(freq+.5)) for t, freq in df.items()}
    return cards, documents, lengths, idf, sum(lengths)/len(cards)


def normalized(weights):
    norm = math.sqrt(sum(x*x for x in weights.values()))
    return {term: w/norm for term, w in weights.items()} if norm else {}


@lru_cache(maxsize=1)
def vector_index():
    # A local term embedding represents the cards in which the term occurs.
    # Centroids share dimensions even when two terms differ but co-occur.
    _, documents, _, idf, _ = index()
    contexts = defaultdict(dict)
    for i, doc in enumerate(documents):
        for term, freq in doc.items():
            contexts[term][i] = 1 + math.log(freq)
    terms = {term: normalized(row) for term, row in contexts.items()}
    return terms, [embed(doc, terms, idf) for doc in documents]


def embed(doc, terms, idf):
    weights = Counter()
    for term, count in doc.items():
        for i, component in terms.get(term, {}).items():
            weights[i] += component * idf[term] * (1+math.log(count))
    return normalized(weights)


def rank(scores):
    return sorted((i for i in range(len(scores)) if scores[i] > 0), key=lambda i: (-scores[i], i))


def retrieve(code, question, limit=3, *, use_ast=True, vectors=None):
    cards, documents, lengths, idf, average = index()
    query = Counter(tokens(question) * 2 + tokens(code[:16000]))
    tags = ast_features(code) if use_ast else set()
    lexical = []
    for card, doc, length in zip(cards, documents, lengths):
        norm = 1.2 * (.25 + .75*length/average)
        score = sum(idf[t]*(1+math.log(query[t]))*doc[t]*2.2/(doc[t]+norm) for t in doc.keys() & query.keys())
        lexical.append(score)
    rankings = [rank(lexical)[:30]]
    if vectors is None:
        vectors = os.getenv("STUDIO_KNOWLEDGE_VECTORS", "0") == "1"
    if vectors:
        terms, rows = vector_index()
        qvec = embed(query, terms, idf)
        rankings.append(rank([sum(v*qvec.get(k,0) for k,v in row.items()) for row in rows])[:30])
    scores = Counter()
    for ranking in rankings:
        for position, i in enumerate(ranking, 1):
            scores[i] += 1/(60+position)
    for i, card in enumerate(cards):
        if tags.intersection(card["tags"]):
            scores[i] += len(rankings)/60
    chosen = sorted(scores, key=lambda i: (-scores[i], i))[:limit]
    return [dict(cards[i]) for i in chosen]


def concept_notes(files, path, request, limit=3):
    return retrieve(files[path], request, limit) if path.endswith(".py") else []

