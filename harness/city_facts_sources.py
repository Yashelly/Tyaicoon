# SPDX-License-Identifier: GPL-3.0-or-later
"""Second-pass inputs of the city facts build (docs/MUNICIPAL.md): twin aliases from the detail-seams ownership
receipts, OSM tags already in the cached extract, and Wikidata items linked by the OSM `wikidata` tag."""

import hashlib
import json
import re
import time
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import quote

WIKIDATA_ENDPOINT = "https://query.wikidata.org/sparql"
WIKIDATA_LICENCE = "CC0 1.0 (Wikidata structured data)"
# A generic client name: no person, project or contact detail is sent.
WIKIDATA_HEADERS = {
    "User-Agent": "city-facts-builder/1.0 (batched, cached, offline after first read)",
    "Accept": "application/sparql-results+json",
}
WIKIDATA_BATCH = 100
WIKIDATA_PAUSE_S = 2.0
QUERY_VERSION = 2
OLD_BUILDING_YEAR = 1800
PRECISION = {11: "day", 10: "month", 9: "year", 8: "decade", 7: "century", 6: "millennium"}
QID = re.compile(r"Q[1-9][0-9]*")

TAG_FACTS = {
    "religion": "religion",
    "denomination": "denomination",
    "operator": "operator",
    "artist_name": "artist",
    "inscription": "inscription",
    "subject": "subject",
    "start_date": "start_date",
    "wikidata": "wikidata",
    "ref:lt:kpd": "kpd_ref",
}
# What a point of interest inside a footprint may say about the building itself. A plaque, a shop or an office
# inside says nothing about the building's artist, inscription, date or operator.
CONTAINED_KEYS = ("religion", "denomination")


# ------------------------------------------------------------------------------------------------ aliases


def load_aliases(directory):
    """{removed id: surviving id} from `sources-*.json` receipts that carry `building_ownership` (cli/detail-seams).

    Only copies removed in favour of another id are aliases; a copy removed in favour of the same id keeps its key.
    Returns (aliases, info)."""
    aliases, receipts, reasons = {}, 0, Counter()
    for path in sorted(Path(directory).glob("sources-*.json")):
        ownership = json.loads(path.read_text()).get("building_ownership")
        if not ownership:
            continue
        receipts += 1
        for row in ownership.get("removed", []):
            if row.get("owner_id") and row["owner_id"] != row["id"]:
                aliases[row["id"]] = row["owner_id"]
                reasons[re.sub(r"\s*(of\s+)?building-.*$", "", row.get("reason", ""))] += 1
    table = json.dumps(sorted(aliases.items()), separators=(",", ":")).encode()
    return aliases, dict(
        receipts=receipts,
        aliases=len(aliases),
        reasons=dict(sorted(reasons.items())),
        sha256=hashlib.sha256(table).hexdigest(),
    )


def resolve_alias(thing_id, aliases, known, limit=5):
    """Follow removed → surviving ids until one is known; None when the chain ends without one."""
    seen = []
    while thing_id not in known and thing_id in aliases and len(seen) < limit:
        seen.append(thing_id)
        thing_id = aliases[thing_id]
    return thing_id if thing_id in known else None


# ------------------------------------------------------------------------------------------------ OSM tags


def tag_value_facts(tags, record, date, fact):
    out = {}
    for tag, key in TAG_FACTS.items():
        if tags.get(tag):
            value = tags[tag]
            if key == "wikidata":
                found = QID.findall(value)
                if not found:
                    continue
                value = found[0]
            out[key] = fact(value, "Observed", "osm", date, record=record)
    lifecycle = {k: v for k, v in sorted(tags.items()) if k.startswith(LIFECYCLE)}
    if lifecycle:
        out["lifecycle"] = fact(lifecycle, "Observed", "osm", date, record=record)
    return out


LIFECYCLE = (
    "disused:",
    "abandoned:",
    "was:",
    "demolished:",
    "razed:",
    "construction:",
    "proposed:",
    "ruins:",
)


def osm_tag_facts(tagged, scene, metric, osm_date, fact):
    """Facts from OSM tags for scene buildings (own element, plus religion and denomination of a single point of
    interest inside the footprint), monuments and platforms (own element). Returns (facts by id, counts)."""
    from shapely import STRtree, points
    from shapely.geometry import shape

    by_element = {
        (kind, element_id): (tags, lon, lat, stamp) for kind, element_id, tags, lon, lat, stamp in tagged
    }
    facts = defaultdict(dict)
    footprints = [shape(b["geometry"]) for b in scene.buildings]
    tree = STRtree(footprints) if footprints else None
    contained = defaultdict(list)
    nodes = [
        (element_id, tags, lon, lat, stamp)
        for (kind, element_id), (tags, lon, lat, stamp) in by_element.items()
        if kind == "node" and any(k in tags for k in CONTAINED_KEYS)
    ]
    if tree is not None and nodes:
        hits = tree.query(points([(n[2], n[3]) for n in nodes]), predicate="within")
        owners = defaultdict(list)
        for i, j in zip(hits[0].tolist(), hits[1].tolist()):
            owners[i].append(j)
        for i, js in owners.items():
            if len(js) == 1:
                contained[js[0]].append(nodes[i])
    ambiguous = 0
    for index, building in enumerate(scene.buildings):
        match = re.fullmatch(r"building-osm-(way|relation)-(\d+)", building["id"])
        own = by_element.get((match.group(1), int(match.group(2)))) if match else None
        if own:
            tags, _, _, stamp = own
            facts[building["id"]].update(
                tag_value_facts(tags, f"{match.group(1)}/{match.group(2)}", stamp or osm_date, fact)
            )
        for key in CONTAINED_KEYS:
            if key in facts[building["id"]]:
                continue
            values = {n[1][key] for n in contained.get(index, []) if n[1].get(key)}
            if len(values) == 1:
                node = next(n for n in sorted(contained[index]) if n[1].get(key))
                facts[building["id"]][key] = fact(
                    values.pop(),
                    "Observed",
                    "osm",
                    node[4] or osm_date,
                    "tag of the only point of interest inside the footprint",
                    record=f"node/{node[0]}",
                )
            elif len(values) > 1:
                ambiguous += 1
    for thing in list(scene.monuments) + list(scene.platforms):
        props = thing["properties"]
        kind = props.get("osmType") or (re.match(r"osm-(node|way)-", thing["id"]) or [None, None])[1]
        if kind and props.get("osmId"):
            own = by_element.get((kind, int(props["osmId"])))
            if own:
                facts[thing["id"]].update(
                    tag_value_facts(own[0], f"{kind}/{props['osmId']}", own[3] or osm_date, fact)
                )
    facts = {k: v for k, v in facts.items() if v}
    return facts, dict(contained_ambiguous=ambiguous)


# ------------------------------------------------------------------------------------------------ Wikidata


def sparql(ids):
    values = " ".join(f"wd:{q}" for q in ids)
    return f"""SELECT ?item ?itemLabel ?org ?inception ?prec ?architect ?architectLabel ?style ?styleLabel ?named ?namedLabel ?lt ?en WHERE {{
  VALUES ?item {{ {values} }}
  OPTIONAL {{ ?item p:P571 ?st . ?st psv:P571 ?v . ?v wikibase:timeValue ?inception ; wikibase:timePrecision ?prec .
             FILTER NOT EXISTS {{ ?st wikibase:rank wikibase:DeprecatedRank }} }}
  OPTIONAL {{ ?item wdt:P84 ?architect }}
  OPTIONAL {{ ?item wdt:P149 ?style }}
  OPTIONAL {{ ?item p:P138 ?nst . ?nst ps:P138 ?named .
             FILTER NOT EXISTS {{ ?nst pq:P582 ?ended }} FILTER NOT EXISTS {{ ?nst wikibase:rank wikibase:DeprecatedRank }} }}
  BIND(EXISTS {{ ?item wdt:P31/wdt:P279* wd:Q43229 }} AS ?org)
  OPTIONAL {{ ?lt schema:about ?item ; schema:isPartOf <https://lt.wikipedia.org/> }}
  OPTIONAL {{ ?en schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> }}
  SERVICE wikibase:label {{ bd:serviceParam wikibase:language "en,lt". }}
}}"""


def entity_links(entity, qid):
    """Read only article links. An institution's founding date need not date its building."""
    if entity.get("id") != qid:
        raise ValueError(f"Wikidata entity does not match {qid}")
    labels = entity.get("labels", {})
    label = (labels.get("en") or labels.get("lt") or {}).get("value")
    links = {}
    for lang in ("en", "lt"):
        url = entity.get("sitelinks", {}).get(lang + "wiki", {}).get("url", "")
        if url.startswith(f"https://{lang}.wikipedia.org/wiki/"):
            links[lang] = url
    return dict(label=label, inception=set(), architect={}, style={}, named_after={}, wikipedia=links)


def wikidata_batches(ids, supplemental=()):
    """Keep new links from shifting every existing sorted request in a city update."""
    wanted = set(ids)
    extra = set(supplemental)
    if not all(isinstance(q, str) and QID.fullmatch(q) for q in wanted | extra):
        raise ValueError("Invalid Wikidata identifier")
    for group in (wanted - extra, wanted & extra):
        ordered = sorted(group, key=lambda q: int(q[1:]))
        for start in range(0, len(ordered), WIKIDATA_BATCH):
            yield ordered[start : start + WIKIDATA_BATCH]


def fetch_wikidata(ids, cache, *, allow_network, log=print, supplemental=()):
    """Read Wikidata items in batches through the content-checked cache. Without allow_network a missing batch is an
    error. Returns (items {qid: {...}}, batches [{key, sha256, retrieved, items}])."""
    from .context import BuildContext

    context = BuildContext({"bbox": [-180, -90, 180, 90]}, cache, offline=not allow_network)
    ids = list(ids)
    items, batches = {}, []
    for batch in wikidata_batches(ids, supplemental):
        if batch[0] in supplemental:
            for qid in batch:
                key = f"wikidata/entity-{qid}.json"
                url = f"https://www.wikidata.org/wiki/Special:EntityData/{qid}.json"
                path = context.fetch(key, url, headers={**WIKIDATA_HEADERS, "Accept": "application/json"})
                receipt = context.records[key]
                date = receipt["cached_at_utc"][:10]
                items[qid] = entity_links(json.loads(path.read_bytes())["entities"][qid], qid)
                items[qid]["retrieved"] = date
                batches.append(
                    dict(
                        key=key,
                        sha256=receipt["sha256"],
                        retrieved=date,
                        items=1,
                        url=url,
                        fields=["wikipedia"],
                    )
                )
            continue
        digest = hashlib.sha256(" ".join(batch).encode()).hexdigest()[:16]
        key = f"wikidata/facts-v{QUERY_VERSION}-{digest}.json"
        url = f"{WIKIDATA_ENDPOINT}?format=json&query={quote(sparql(batch))}"
        fresh = not (context.cache / key).is_file()
        if fresh and not allow_network:
            raise FileNotFoundError(f"Wikidata batch {key} is not cached; run with --fetch wikidata once.")
        path = context.fetch(key, url, headers=WIKIDATA_HEADERS)
        if fresh:
            log(f"wikidata: fetched {len(batch)} items into {key}")
            time.sleep(WIKIDATA_PAUSE_S)
        receipt = context.records[key]
        batches.append(
            dict(key=key, sha256=receipt["sha256"], retrieved=receipt["cached_at_utc"][:10], items=len(batch))
        )
        parse_rows(json.loads(path.read_text())["results"]["bindings"], items)
        if supplemental:
            for qid in batch:
                if qid in items:
                    items[qid]["retrieved"] = batches[-1]["retrieved"]
    for qid in ids:
        items.setdefault(
            qid, dict(label=None, inception=set(), architect={}, style={}, named_after={}, wikipedia={})
        )
    return items, batches


def parse_rows(rows, items):
    def qid(binding):
        return binding["value"].rsplit("/", 1)[-1]

    for row in rows:
        item = items.setdefault(
            qid(row["item"]),
            dict(label=None, inception=set(), architect={}, style={}, named_after={}, wikipedia={}),
        )
        if row.get("org", {}).get("value") == "true":
            item["organisation"] = True
        if row.get("itemLabel") and not QID.fullmatch(row["itemLabel"]["value"]):
            item["label"] = row["itemLabel"]["value"]
        if row.get("inception") and row["inception"].get("type") == "literal":
            item["inception"].add((row["inception"]["value"], int(row.get("prec", {}).get("value", 9))))
        for field, var in (("architect", "architect"), ("style", "style"), ("named_after", "named")):
            if row.get(var) and row[var]["value"].startswith("http://www.wikidata.org/entity/Q"):
                label = row.get(var + "Label", {}).get("value")
                item[field][qid(row[var])] = label if label and not QID.fullmatch(label) else None
        for lang in ("lt", "en"):
            if row.get(lang):
                item["wikipedia"][lang] = row[lang]["value"]


def inception_value(values):
    """The earliest dated inception: {"year", "precision"} (precision as Wikidata states it)."""

    def year(text):
        match = re.match(r"([+-]?\d+)-", text)
        return int(match.group(1)) if match else None

    dated = sorted((year(t), p) for t, p in values if year(t) is not None)
    if not dated:
        return None
    y, p = dated[0]
    return (
        dict(year=y, precision=PRECISION.get(p, str(p)), values=len(dated))
        if len(dated) > 1
        else dict(year=y, precision=PRECISION.get(p, str(p)))
    )


def wikidata_facts(qid, item, date, fact, *, kind):
    """Facts for one linked item; returns (facts, held) where held is an inception kept back for review."""
    out, held = {}, None
    record = qid
    inception = inception_value(item["inception"])
    if inception:
        if kind == "building" and inception["year"] < OLD_BUILDING_YEAR:
            held = dict(
                qid=qid, label=item["label"], inception=inception, reason=f"older than {OLD_BUILDING_YEAR}"
            )
        elif kind == "building" and item.get("organisation"):
            held = dict(
                qid=qid,
                label=item["label"],
                inception=inception,
                reason="the item is an organisation: the date is the institution's, not the building's",
            )
        else:
            out["inception"] = fact(inception, "Observed", "wikidata", date, record=record)
    for field in ("architect", "style", "named_after"):
        values = item[field]
        if values and not (field == "style" and kind not in {"building", "monument"}):
            labelled = [
                dict(id=q, label=values[q]) for q in sorted(values, key=lambda q: int(q[1:])) if values[q]
            ]
            if labelled:
                out[field] = fact(labelled, "Observed", "wikidata", date, record=record)
    if item["wikipedia"]:
        out["wikipedia"] = fact(
            dict(sorted(item["wikipedia"].items())),
            "Observed",
            "wikidata",
            date,
            "sitelinks; links only, no article text",
            record=record,
        )
    return out, held
