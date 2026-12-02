"""Check that each official reference exists at the cited Python version and fragment."""
import json
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]


class Anchors(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids = set()

    def handle_starttag(self, tag, attrs):
        self.ids.add(dict(attrs).get("id"))


def check(page_item):
    page, fragments = page_item
    assert page.startswith("https://docs.python.org/3.13/")
    parser = Anchors()
    with urlopen(page, timeout=40) as response:
        parser.feed(response.read().decode("utf8"))
    return sorted(f"{page}#{fragment}" for fragment in fragments - parser.ids)


if __name__ == "__main__":
    pages = defaultdict(set)
    cards = json.loads((ROOT / "knowledge_base/python_misconceptions.json").read_text("utf8"))
    for card in cards:
        page, fragment = card["source"].split("#")
        pages[page].add(fragment)
    with ThreadPoolExecutor(max_workers=8) as pool:
        missing = [url for result in pool.map(check, pages.items()) for url in result]
    print(json.dumps({"cards": len(cards), "pages": len(pages), "anchors": sum(map(len, pages.values())), "missing": missing}, indent=2))
    raise SystemExit(bool(missing))

