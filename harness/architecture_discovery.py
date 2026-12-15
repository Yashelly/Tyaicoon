# SPDX-License-Identifier: GPL-3.0-or-later
"""Read the Open House the city architectural atlas and reconcile its factual index."""

import json
from collections import defaultdict
from html.parser import HTMLParser
from urllib.parse import urljoin

from .inventory_osm import normalized


class AtlasIndex(HTMLParser):
    def __init__(self, base_url):
        super().__init__()
        self.base_url = base_url
        self.entries = {}
        self.entry = None
        self.depth = 0
        self.field = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = attrs.get("class", "").split()
        if tag == "div" and "atlas-list-item" in classes:
            self.entry = dict(name="", address="", editions=attrs.get("data-date", "").split(","))
            self.depth = 0
        if self.entry is None:
            return
        if tag == "div":
            self.depth += 1
        if tag == "a" and attrs.get("href"):
            self.entry["url"] = urljoin(self.base_url, attrs["href"])
        if tag == "h2":
            self.field = "name"
        if "atlas-list-item-text" in classes:
            self.field = "address"
        if tag == "span" and self.field == "address":
            self.field = None

    def handle_data(self, data):
        if self.entry is not None and self.field:
            self.entry[self.field] += data

    def handle_endtag(self, tag):
        if self.entry is None:
            return
        if tag in {"div", "h2"}:
            self.field = None
        if tag == "div":
            self.depth -= 1
            if self.depth == 0:
                row = self.entry
                self.entry = None
                for key in ("name", "address"):
                    row[key] = " ".join(row[key].split())
                if not row.get("url") or not row["name"]:
                    raise ValueError("Incomplete building card in the Open House atlas.")
                self.entries[row["url"]] = row


def read_atlas(path, url):
    parser = AtlasIndex(url)
    parser.feed(path.read_text(encoding="utf-8-sig"))
    parser.close()
    if not parser.entries or parser.entry is not None:
        raise ValueError("Could not read the Open House building index.")
    return [parser.entries[key] for key in sorted(parser.entries)]


def address_key(value):
    words = normalized(value).split()
    abbreviations = {"gatvė": "g", "prospektas": "pr", "aikštė": "a", "alėja": "al"}
    return " ".join(abbreviations.get(word, word) for word in words)


def reconcile_atlas(entries, candidates, links=None):
    links = links or {}
    by_feature = {key: r for r in candidates for key in r.get("feature_ids", [])}
    by_name = defaultdict(list)
    for row in candidates:
        for name in {normalized(s) for s in [row["name"], *row["aliases"]]}:
            by_name[name].append(row)
    report = []
    for entry in entries:
        # Keep unresolved or ambiguous entries searchable by their source address.
        matches = by_name.get(normalized(entry["name"]), [])
        address = address_key(entry["address"])
        compatible = [
            r
            for r in matches
            if not r.get("mapped_addresses") or address in {address_key(a) for a in r["mapped_addresses"]}
        ]
        link = links.get(entry["url"])
        if link:
            row = by_feature.get(link["feature_id"])
            if row is None:
                report.append(dict(entry, status="missing_reviewed_feature", feature_id=link["feature_id"]))
                continue
            entry = dict(entry, evidence=link["evidence"])
            row.setdefault("architecture_review_note", link["evidence"])
            status = "reviewed_feature"
        elif len(compatible) == 1 and compatible[0].get("mapped_addresses"):
            row = compatible[0]
            status = "exact_name_and_address"
        else:
            lead = dict(possible_candidate_id=compatible[0]["id"]) if len(compatible) == 1 else {}
            report.append(dict(entry, status="needs_location_review", **lead))
            continue
        row.setdefault("discovery_sources", []).append(entry["url"])
        row["discovery_channels"] = sorted({*row.get("discovery_channels", []), "architecture_atlas"})
        report.append(dict(entry, candidate_id=row["id"], status=status))
    return report


def mapped_channels(tags):
    channels = set()
    if tags.get("building") in {"church", "cathedral", "chapel"} or (
        tags.get("amenity") == "place_of_worship" and tags.get("religion") == "christian"
    ):
        channels.add("church")
    if tags.get("shop") == "mall":
        channels.add("shopping_centre")
    return channels


def search_discovery(directory, channel, query):
    """Search the generated inventory, including atlas entries still awaiting a map match."""
    index = json.loads((directory / "inventory-discovery.json").read_text())
    inventory = json.loads((directory / "inventory.json").read_text())
    atlas_by_id = defaultdict(list)
    results = []
    for entry in index["atlas"]:
        if "candidate_id" in entry:
            atlas_by_id[entry["candidate_id"]].append(entry)
        elif channel in {None, "architecture_atlas"}:
            results.append(dict(entry, channels=["architecture_atlas"]))
    for row in inventory["candidates"]:
        channels = row.get("discovery_channels", [])
        if not channels or channel and channel not in channels:
            continue
        results.append(
            dict(
                id=row["id"],
                name=row["name"],
                aliases=row["aliases"],
                district=row["district"],
                location=row["location"],
                channels=channels,
                status=row["work_status"],
                addresses=row.get("mapped_addresses", []),
                map_urls=[]
                if row.get("synthetic")
                else ["https://www.openstreetmap.org/" + key for key in row["feature_ids"]],
                atlas=atlas_by_id[row["id"]],
                evidence=row.get("architecture_review_note", ""),
            )
        )
    words = normalized(query).split()
    matches = []
    for row in results:
        labels = [
            row["name"],
            row.get("address", ""),
            row.get("district", ""),
            row.get("evidence", ""),
            *row.get("aliases", []),
            *row.get("addresses", []),
        ]
        for entry in row.get("atlas", []):
            labels.extend([entry["name"], entry["address"], entry.get("evidence", "")])
        haystack = normalized(" ".join(labels))
        if all(word in haystack for word in words):
            matches.append(row)
    return sorted(matches, key=lambda r: (normalized(r["name"]), r.get("id", "")))
