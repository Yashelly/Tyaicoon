# SPDX-License-Identifier: GPL-3.0-or-later
"""Check primary source leads for an outdoor creative catalogue using the source cache."""

import json
import re
import subprocess
from hashlib import sha256
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urldefrag, urljoin, urlsplit

from .context import ROOT, BuildContext, write_json


class PageText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.hidden = False
        self.links = []
        self.anchor = None

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style"}:
            self.hidden = True
        if tag == "a" and (href := dict(attrs).get("href")):
            self.anchor = (href, [])

    def handle_endtag(self, tag):
        if tag in {"script", "style"}:
            self.hidden = False
        if tag == "a" and self.anchor:
            href, parts = self.anchor
            self.links.append((href, normalise(" ".join(parts), fold=False)))
            self.anchor = None

    def handle_data(self, text):
        if not self.hidden:
            self.parts.append(text)
            if self.anchor:
                self.anchor[1].append(text)

    def searchable(self):
        return normalise(" ".join(self.parts))


def normalise(value, *, fold=True):
    return " ".join((value.casefold() if fold else value).split())


def fetch_page(context, url):
    if urlsplit(url).scheme != "https":
        raise ValueError(f"Use an HTTPS primary source: {url}")
    cache_key = f"ad-creatives/{sha256(url.encode()).hexdigest()[:20]}.html"
    path = context.fetch(cache_key, url)
    body = PageText()
    body.feed(path.read_text(encoding="utf-8", errors="replace"))
    return body, context.records[cache_key]


def candidate_links(body, rule):
    """Find relevant article links within a publisher's configured first-party index."""
    origin = urlsplit(rule["url"]).netloc
    seen = set()
    for href, title in body.links:
        url, _ = urldefrag(urljoin(rule["url"], href))
        target = urlsplit(url)
        if not title or target.netloc != origin or target.scheme != "https":
            continue
        if not target.path.startswith(rule["article_path_prefix"]) or url in seen:
            continue
        words = normalise(title + " " + target.path.replace("-", " "))
        if not any(normalise(term) in words for term in rule["place_terms"]):
            continue
        themes = [
            theme
            for theme, terms in rule["themes"].items()
            if any(normalise(term) in words for term in terms)
        ]
        if themes:
            seen.add(url)
            yield {"title": title, "url": url, "themes": themes}


def discover(config, cache, offline=False):
    """Report textual evidence availability. Editorial observations remain human reviewed."""
    catalogue = json.loads(Path(config).read_text(encoding="utf-8"))
    if catalogue["version"] != 1:
        raise ValueError("Unsupported creative catalogue version")
    context = BuildContext({"bbox": ()}, cache, offline)
    records, ids = [], set()
    for item in catalogue["creatives"]:
        key, source = item["id"], item["source"]
        if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", key) or key in ids:
            raise ValueError(f"Invalid or duplicate creative id: {key}")
        ids.add(key)
        url = source["url"]
        result = {
            "id": key,
            "publisher": source["publisher"],
            "url": url,
            "terms": source["terms"],
            "observation": source["observation"],
        }
        try:
            body, receipt = fetch_page(context, url)
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            result.update(status="source_unavailable", error=str(error))
        else:
            needle = normalise(source["terms"])
            result.update(
                status="term_present" if needle in body.searchable() else "review_required", receipt=receipt
            )
        records.append(result)
    indices = []
    for rule in catalogue.get("discovery", []):
        lead = {key: rule[key] for key in ("publisher", "url")}
        try:
            body, receipt = fetch_page(context, rule["url"])
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            lead.update(status="source_unavailable", error=str(error))
        else:
            matches = list(candidate_links(body, rule))
            lead.update(status="checked", receipt=receipt, candidates=matches)
        indices.append(lead)
    return {
        "version": 1,
        "locale": catalogue["locale"],
        "catalogue_reviewed_on": catalogue["reviewed_on"],
        "records": records,
        "indices": indices,
    }


def command(args):
    config = Path(args.config)
    if not config.is_file():
        if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", args.config):
            raise ValueError(f"Creative catalogue not found: {args.config}")
        config = ROOT / "configs" / f"{args.config}-ad-creatives.json"
    result = discover(config, args.cache, args.offline)
    if args.output:
        write_json(Path(args.output), result)
    print(
        json.dumps(
            {
                "evidence": {row["id"]: row["status"] for row in result["records"]},
                "candidates": [item for index in result["indices"] for item in index.get("candidates", [])],
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    complete = all(row["status"] == "term_present" for row in result["records"])
    return 0 if complete and all(index["status"] == "checked" for index in result["indices"]) else 1
