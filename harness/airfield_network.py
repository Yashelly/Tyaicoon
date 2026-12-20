# SPDX-License-Identifier: GPL-3.0-or-later
"""The airfield network: the taxi graph, runway ends, stands, holding positions and runway exits of an airport, as data.

`airfield_network(features, holds, config)` is a pure function of the mapped features ([Feature] of airfield_features.py,
in metres, x east and y north) and the `aeroway=holding_position` nodes. It returns one record per airfield in the frame
of the scene (x east, z south, the same as the light rows, headings degrees clockwise from north) and a summary. The
record is the contract of docs/SCENES.md "Airfield network"; `Network.route` (below) and `game/src/airfield-network.js`
read it with the same semantics.

How the graph is made. The centre lines are the mapped `aeroway=taxiway`, `taxilane` and `runway` ways and the stand
lead-in lines of airfield_stands.py. Junctions are found by `airfield._junctions`, the function the paint stage uses for
its fillets and its yellow turn arcs, on the same lines; a way that ends on or just short of another's pavement is joined
to it (the paint rule). Where the paint stage draws a turn arc or a lead-on or lead-off arc between two ways
(`airfield._turn_arcs`), the graph has an edge with that arc's points between nodes at the tangent points: one source of
geometry for paint and motion, so an aircraft that follows the graph stays on the yellow line. Where paint draws no arc
the graph has the corner the paint has, and the game turns the heading smoothly (`poseAt`).

Nothing is invented from the map except holding positions: a runway holding position is mapped (`Observed`), or a taxiway
that meets a runway gets one at the Annex 14 distance (`Synthetic`, `HOLD_DISTANCE_TABLE`). The paint stage paints mapped
holding positions only, so the synthetic ones are network-only (the summary counts them).

Statuses are the four words of the other airfield layers (`Observed`, `Derived`, `Estimated`, `Synthetic`).
"""

import heapq
import json
import math
import re
from collections import Counter, defaultdict

from shapely import STRtree
from shapely.geometry import LineString, Point

from .airfield import (EXIT_ANGLE_DEG, HOLD_RUNWAY_RANGE_M, MIN_PIECE_M, TAXILANE_WIDTH_M, TURN_MAX_DEFLECTION_DEG, _displacements,
                       _facing, _junctions, _turn_arcs, designators)
from .airfield_lights import runway_from_way
from .airfield_objects import JET_REACH_M, Layer, _jet_bridges
from .airfield_stands import derive_stands
from .geo import METRES_PER_DEGREE_LAT, metres_per_degree_lon
from .osm_values import length_m

VERSION = 1
KINDS = ("taxiway", "taxilane", "lead_in", "runway")
STATUSES = ("Observed", "Derived", "Estimated", "Synthetic")

SNAP_M = 2.0                  # a way's end within this of a junction event is that junction (near-coincident ends are joined)
NODE_EPS_M = 0.05             # nodes closer than this are one node
CLUSTER_M = 1500.0            # ways within this chain of one another are one airfield
STAND_REACH_M = 1500.0        # a stand further than this from every airfield is not listed
APRON_REACH_M = 40.0          # a stand outside every apron polygon belongs to one within this
AERODROME_REACH_M = 800.0     # an aerodrome feature names the airfield whose pavement is within this of it
SIMPLIFY_M = 0.1              # Douglas-Peucker tolerance of an edge's shape
DIGITS = 2                    # positions are rounded to 0.01 m
OBLIQUE_DEG = 45.0            # a taxiway meeting a runway at less than this gets no synthetic holding position (it is an exit)
EXIT_USABLE_MAX_DEG = TURN_MAX_DEFLECTION_DEG    # a turn off the runway of more than this is a turn-back: not usable as an exit
# Distance of a runway holding position from the runway centre line, Annex 14 Table 3-2 read by the runway length as a
# stand-in for the code number (code 3 and 4: 75 m, code 2: 40 m, code 1: 30 m). Synthetic; `airfield.hold_distance_m`
# replaces it.
HOLD_DISTANCE_TABLE = ((1800.0, 75.0), (1200.0, 60.0), (800.0, 40.0), (0.0, 30.0))
HOLD_STEP_M = 0.5
DEAD_END_SAMPLE = 8
MERGE_M = 0.5                 # nodes of two windows closer than this are one node
ID_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,31}")
_ONEWAY = {"yes": 1, "true": 1, "1": 1, "-1": -1, "reverse": -1}

# Routing (shared with game/src/airfield-network.js; the shared vectors in tests/fixtures keep the two equal).
RUNWAY_PENALTY_M = 100000.0   # using a runway as a taxi route costs this much per edge: only when nothing else connects
LEAD_STOP_GAP_M = 10.0         # a lead-in that stops this near the stand's stop point is run on to it
LEAD_IN_PENALTY_M = 10000.0   # passing through another stand's lead-in
MAX_TURN_DEG = 135.0          # a sharper turn at a node is not driven (a turn-back at a Y junction)
TURN_CHORD_M = 3.0            # the heading of an edge at a node is read over this length
HEADING_WINDOW_M = 10.0       # the heading of a pose is the chord from this far behind to this far ahead
PUSHBACK_EXTRA_M = 0.0


# ------------------------------------------------------------------------------------------------------------ config


def network_enabled(config):
    """Whether `airfield.network` leaves the network on: absent or true, 1; false and 0 turn it off."""
    value = config.get("network", True)
    if isinstance(value, bool) or value in (0, 1):
        return bool(value)
    raise ValueError(f"airfield.network must be true or false (or 1 or 0), not {value!r}")


def validate_config(config):
    """The airfield config, or a ValueError naming the first bad key (`network`, `id`, `hold_distance_m`, `synthetic_holds`)."""
    network_enabled(config)
    if "id" in config and not (isinstance(config["id"], str) and ID_PATTERN.fullmatch(config["id"])):
        raise ValueError(f"airfield.id must be an ICAO code or a short identifier of letters, digits, '.', '_' and '-', not {config['id']!r}")
    if "hold_distance_m" in config:
        value = config["hold_distance_m"]
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not 10.0 <= value <= 200.0:
            raise ValueError(f"airfield.hold_distance_m must be a number from 10 to 200, not {value!r}")
    if "synthetic_holds" in config and not isinstance(config["synthetic_holds"], bool):
        raise ValueError(f"airfield.synthetic_holds must be true or false, not {config['synthetic_holds']!r}")
    return config


# --------------------------------------------------------------------------------------------------------- segments


def _raw_key(identifier):
    """The OSM number of a feature id (`w123` gives `123`), the key the paint stage and `displaced_thresholds_m` use."""
    return identifier[1:] if identifier[:1] in ("n", "w", "r") else identifier


def _lines(geometry):
    if geometry.geom_type == "LineString":
        return [geometry]
    if geometry.geom_type == "MultiLineString":
        return list(geometry.geoms)
    return []


def _clean(line):
    """The line without repeated vertices, or None when fewer than two distinct points (a zero-length way) remain."""
    coords = []
    for c in line.coords:
        xy = (float(c[0]), float(c[1]))
        if not (math.isfinite(xy[0]) and math.isfinite(xy[1])):
            return None
        if not coords or math.hypot(xy[0] - coords[-1][0], xy[1] - coords[-1][1]) > 1e-9:
            coords.append(xy)
    if len(coords) < 2:
        return None
    line = LineString(coords)
    return line if line.length >= MIN_PIECE_M else None


def _segments(features, config, skipped):
    """([taxiway, taxilane and runway segments], [displaced-threshold ways]) of the features. A segment is a dict: id,
    key (the OSM number), kind, name, width, line, tags, oneway (1: the line runs the way it may be driven), stand (None).
    What is skipped is counted in `skipped`: areas, points, zero-length ways, closed runways."""
    taxi_w, lane_w, runway_w = (float(config.get("taxiway_width_m", 18)), float(config.get("taxilane_width_m", TAXILANE_WIDTH_M)),
                                float(config.get("runway_width_m", 45)))
    out, displaced = [], []
    for feature in sorted(features, key=lambda f: f.id):
        if feature.role not in ("taxiway", "taxilane", "runway"):
            continue
        parts = _lines(feature.geometry)
        if not parts:
            what = "an area" if feature.geometry.geom_type in ("Polygon", "MultiPolygon") else "a point"
            skipped[f"{feature.role} mapped as {what}"] += 1
            continue
        for n, part in enumerate(parts):
            line = _clean(part)
            tags = feature.tags
            kind = feature.role
            if line is None:
                skipped[f"{kind} of zero length"] += 1
                continue
            if kind == "runway" and tags.get("runway") == "displaced_threshold":
                displaced.append(dict(id=feature.id, key=_raw_key(feature.id), kind=kind, width=length_m(tags.get("width")) or runway_w,
                                      line=line, tags=tags))
                continue
            if kind == "runway" and line.is_closed and len(line.coords) >= 4:
                skipped["runway mapped as an area"] += 1
                continue
            width = length_m(tags.get("width")) or (taxi_w if kind == "taxiway" else lane_w if kind == "taxilane" else runway_w)
            oneway = _ONEWAY.get(str(tags.get("oneway", "")).lower(), 0) if kind != "runway" else 0
            if oneway == -1:
                line, oneway = LineString(list(line.coords)[::-1]), 1
            out.append(dict(id=feature.id if len(parts) == 1 else f"{feature.id}#{n}", key=_raw_key(feature.id), kind=kind,
                            name=str(tags.get("ref") or tags.get("name") or ""), width=float(width), line=line, tags=tags,
                            oneway=oneway, stand=None))
            if not line.is_simple:
                skipped["self-crossing way (kept, not split at its own crossing)"] += 1
    return out, displaced


# --------------------------------------------------------------------------------------------------------- runways


def _runways(segs, displaced, aerodromes, config):
    """[runway record] from the runway segments: the physical centre line (a displaced way that continues the runway
    included), thresholds, true headings and designators, in metres (x east, y north)."""
    shapes = [(s["key"], s["line"], s["width"], s["tags"]) for s in segs if s["kind"] == "runway"]
    shapes += [(d["key"], d["line"], d["width"], d["tags"]) for d in displaced]
    ends, consumed = _displacements(shapes, config)
    by_key = {s["key"]: s for s in segs if s["kind"] == "runway"}
    airport_ele = next((length_m(a.tags.get("ele")) for a in aerodromes if length_m(a.tags.get("ele")) is not None), None)
    out = []
    for key, line, width, tags in shapes:
        if key not in by_key or tags.get("runway") == "displaced_threshold" or key in consumed:
            continue
        runway = runway_from_way(key, line, width, tags, ends[key])
        physical = runway.line
        facing = [_facing(physical, True), _facing(physical, False)]
        headings = [math.degrees(math.atan2(d[0], d[1])) % 360.0 for d in facing]
        names = designators(tags.get("ref"), *headings)
        records = []
        for end in (0, 1):
            if names:
                designator, status = names[end], "Observed"
            else:
                designator, status = f"{int(round(headings[end] / 10.0)) % 36 or 36:02d}", "Estimated"
            at = physical.interpolate(runway.threshold(end))
            far = physical.interpolate(0.0 if end == 0 else physical.length)
            records.append(dict(designator=designator, designator_status=status, threshold=(at.x, at.y), end=(far.x, far.y),
                                heading=headings[end], displaced=round(runway.shifts[end], 1), elevation=airport_ele))
        out.append(dict(id=by_key[key]["id"], ref=str(tags.get("ref") or ""), line=physical, width=float(width), length=physical.length,
                        shifts=list(runway.shifts), ends=records))
    return sorted(out, key=lambda r: r["id"])


# ----------------------------------------------------------------------------------------------------- the topology


class _Nodes:
    """Node positions, merged within NODE_EPS_M by a grid hash."""

    def __init__(self):
        self.xy, self.grid = [], defaultdict(list)

    def get(self, x, y):
        cx, cy = math.floor(x), math.floor(y)
        for i in (-1, 0, 1):
            for j in (-1, 0, 1):
                for index in self.grid.get((cx + i, cy + j), ()):
                    if math.hypot(self.xy[index][0] - x, self.xy[index][1] - y) <= NODE_EPS_M:
                        return index
        self.xy.append((x, y))
        self.grid[(cx, cy)].append(len(self.xy) - 1)
        return len(self.xy) - 1


def _dot(a, b):
    return a[0] * b[0] + a[1] * b[1]


def _bearing(dx, dy):
    return math.degrees(math.atan2(dx, dy)) % 360.0


def _angle(a, b):
    return abs((a - b + 180.0) % 360.0 - 180.0)


def _clip_polyline(coords, s0, s1):
    """The vertices of the polyline between arc lengths s0 and s1, the ends interpolated."""
    line = LineString(coords)
    s0, s1 = max(0.0, s0), min(line.length, s1)
    p0 = line.interpolate(s0)
    out = [(p0.x, p0.y)]
    run = 0.0
    for a, b in zip(coords, coords[1:]):
        run += math.hypot(b[0] - a[0], b[1] - a[1])
        if s0 + 1e-9 < run < s1 - 1e-9:
            out.append((b[0], b[1]))
    p1 = line.interpolate(s1)
    out.append((p1.x, p1.y))
    return out


def _simplify(points):
    if len(points) <= 2:
        return list(points)
    out = list(LineString(points).simplify(SIMPLIFY_M, preserve_topology=False).coords)
    return out if len(out) >= 2 else [points[0], points[-1]]


def _topology(segs, runways, config, summary):
    """Junctions, arcs and the extended lines of one airfield (see the module docstring). Returns a dict: junctions
    ([(point, branches)]), arcs_at ({junction index: [(branch a, branch b, arc points, deflection, tangent m)]}), ext
    ({segment id: coords, line, offset}), events ({segment id: [(arc length on ext, position, tag)]})."""
    lines_all = [dict(line=s["line"], key=s["id"], width=s["width"], kind=s["kind"], cover="asphalt") for s in segs]
    stop_ends = {s["id"] for s in segs if s["kind"] == "lead_in"}
    junctions = []
    for point, branches in _junctions(lines_all):
        # A lead-in line joins the taxi network by its start; the stand end of it never joins anything (a stand near a taxi
        # line would otherwise be joined to it at its nose).
        kept = [b for b in branches if not (b["key"] in stop_ends and (b["sign"] == -1 or b["s"] > b["line"].length - 1.0)
                                            and not (b["sign"] == 1 and b["s"] < 1.0))]
        if len(kept) >= 2 and len({b["key"] for b in kept}) >= 2:
            junctions.append((point, kept))
    # The arcs of the paint stage, from its own inputs: the taxiway and runway centre lines as it makes them (a runway's
    # mapped way, without the displaced way that continues it).
    paint_lines = [dict(line=s["line"], key=s["id"], width=s["width"], kind=s["kind"], cover="asphalt") for s in segs
                   if s["kind"] in ("taxiway", "runway")]
    paint_junctions = _junctions(paint_lines) if any(l["kind"] == "taxiway" for l in paint_lines) else []
    arcs = _turn_arcs(paint_junctions, config)
    arcs_at = defaultdict(list)
    summary["arcs"] = dict(paint=len(arcs), matched=0)
    for arc, (bi, bj), point, deflection, tangent in arcs:
        for ji, (jp, branches) in enumerate(junctions):
            if math.hypot(jp[0] - point[0], jp[1] - point[1]) > 4.0:
                continue
            ia = next((k for k, b in enumerate(branches) if b["key"] == bi["key"] and _dot(b["d"], bi["d"]) > 0.995), None)
            ib = next((k for k, b in enumerate(branches) if b["key"] == bj["key"] and _dot(b["d"], bj["d"]) > 0.995 and k != ia), None)
            if ia is not None and ib is not None:
                arcs_at[ji].append((ia, ib, list(arc.coords), deflection, tangent))
                summary["arcs"]["matched"] += 1
                break
    connectors = {}
    for point, branches in junctions:
        for b in branches:
            if b["gap"] > 1e-6:
                connectors.setdefault((b["key"], "start" if b["sign"] == 1 else "end"), point)
    ext = {}
    for s in segs:
        coords = list(s["line"].coords)
        offset = 0.0
        if (s["id"], "start") in connectors:
            start = connectors[(s["id"], "start")]
            offset = math.hypot(coords[0][0] - start[0], coords[0][1] - start[1])
            coords = [start] + coords
        if (s["id"], "end") in connectors:
            coords = coords + [connectors[(s["id"], "end")]]
        ext[s["id"]] = dict(coords=coords, line=LineString(coords), offset=offset)

    def junction_s(branch):
        info = ext[branch["key"]]
        if branch["gap"] > 1e-6:
            return 0.0 if branch["sign"] == 1 else info["line"].length
        return branch["s"] + info["offset"]

    events = defaultdict(list)
    for ji, (point, branches) in enumerate(junctions):
        for b in branches:
            events[b["key"]].append((junction_s(b), point, "junction"))
        for ia, ib, pts, _, tangent in arcs_at.get(ji, ()):
            for b, p in ((branches[ia], pts[0]), (branches[ib], pts[-1])):
                total = ext[b["key"]]["line"].length
                events[b["key"]].append((min(max(junction_s(b) + b["sign"] * tangent, 0.0), total), p, "tangent"))
    return dict(junctions=junctions, arcs_at=arcs_at, ext=ext, events=events, junction_s=junction_s)


def _hold_distance(config, length):
    if "hold_distance_m" in config:
        return float(config["hold_distance_m"])
    return next(d for floor, d in HOLD_DISTANCE_TABLE if length >= floor)


def _plan_holds(topo, runways, segs, mapped_holds, config, synthetic, summary):
    """The runway holding positions of the airfield: mapped ones snapped to a taxi line, then synthetic ones where a taxiway
    meets a runway and no mapped hold is on that taxiway. Adds a `hold` event to the topology and returns
    [dict(id, pos, seg, status, runway, rule)]."""
    ext, events, junctions = topo["ext"], topo["events"], topo["junctions"]
    seg_by_id = {s["id"]: s for s in segs}
    runway_by_id = {r["id"]: r for r in runways}
    taxi = [s for s in segs if s["kind"] in ("taxiway", "taxilane")]
    holds, counts, covered = [], Counter(), set()
    for hold_id, xy, tags in sorted(mapped_holds, key=lambda h: str(h[0])):
        if tags.get("holding_position:type", "runway") != "runway":
            counts["not a runway holding position"] += 1
            continue
        point = Point(xy)
        near = min(((r["line"].distance(point), r["id"]) for r in runways), default=None)
        if near is None or near[0] > HOLD_RUNWAY_RANGE_M:
            counts["no runway within 400 m"] += 1
            continue
        best = min(((ext[s["id"]]["line"].distance(point), s["id"]) for s in taxi), default=None)
        if best is None or best[0] > seg_by_id[best[1]]["width"] / 2 + 1.0:
            counts["not on a taxi line"] += 1
            continue
        line = ext[best[1]]["line"]
        s = line.project(point)
        p = line.interpolate(s)
        events[best[1]].append((s, (p.x, p.y), "hold"))
        holds.append(dict(id=f"h-{hold_id}", pos=(p.x, p.y), seg=best[1], status="Observed", runway=near[1], rule="mapped"))
        covered.add(best[1])
        counts["mapped"] += 1
    if synthetic:
        done = set()
        for point, branches in junctions:
            rbs = [b for b in branches if b["key"] in runway_by_id]
            if not rbs:
                continue
            runway = runway_by_id[rbs[0]["key"]]
            for b in branches:
                seg = seg_by_id[b["key"]]
                token = (b["key"], rbs[0]["key"], b["sign"])
                if seg["kind"] not in ("taxiway", "taxilane") or token in done:
                    continue
                done.add(token)
                if b["key"] in covered:
                    counts["synthetic skipped: a mapped hold is on the taxiway"] += 1
                    continue
                angle = _angle(_bearing(*b["d"]), _bearing(*rbs[0]["d"]))
                if min(angle, 180.0 - angle) < OBLIQUE_DEG:
                    counts["synthetic skipped: oblique exit"] += 1
                    continue
                info = ext[b["key"]]
                line = info["line"]
                s0 = topo["junction_s"](b)
                distance = _hold_distance(config, runway["length"])
                reach = line.length - s0 if b["sign"] == 1 else s0
                found, step = None, 0.0
                while step <= reach + 1e-9:
                    if runway["line"].distance(line.interpolate(s0 + b["sign"] * step)) >= distance:
                        found = step
                        break
                    step += HOLD_STEP_M
                if found is None:
                    counts["synthetic skipped: taxiway ends before the distance"] += 1
                    continue
                s = s0 + b["sign"] * found
                lo, hi = min(s0, s), max(s0, s)
                if any(lo + 0.01 < e[0] < hi - 0.01 and e[2] == "junction" and math.hypot(e[1][0] - point[0], e[1][1] - point[1]) > SNAP_M
                       for e in events[b["key"]]):
                    counts["synthetic skipped: another junction first"] += 1
                    continue
                p = line.interpolate(s)
                events[b["key"]].append((s, (p.x, p.y), "hold"))
                holds.append(dict(id=f"h-{b['key']}-{runway['id']}{'+' if b['sign'] > 0 else '-'}", pos=(p.x, p.y), seg=b["key"],
                                  status="Synthetic", runway=runway["id"], rule=f"{distance:g} m from the runway centre line"))
                counts["synthetic"] += 1
    summary["holds"] = dict(sorted(counts.items()))
    return holds


def _edges(topo, segs, nodes):
    """The edges of the graph from the events: dicts a, b (node indexes), kind, name, src, points, oneway."""
    seg_by_id = {s["id"]: s for s in segs}
    edges = []
    for sid, info in sorted(topo["ext"].items()):
        seg = seg_by_id[sid]
        total = info["line"].length
        inner = sorted((e for e in topo["events"].get(sid, ())), key=lambda e: (e[0], e[1]))
        events = list(inner)
        if not any(e[0] <= SNAP_M for e in inner):
            events.append((0.0, info["coords"][0], "end"))
        if seg["kind"] == "lead_in" or not any(total - e[0] <= SNAP_M for e in inner):
            events.append((total, info["coords"][-1], "end"))
        events.sort(key=lambda e: (e[0], e[1]))
        for e0, e1 in zip(events, events[1:]):
            a, b = nodes.get(*e0[1]), nodes.get(*e1[1])
            if a == b or e1[0] - e0[0] < 1e-9:
                continue
            pts = _clip_polyline(info["coords"], e0[0], e1[0])
            pts[0], pts[-1] = nodes.xy[a], nodes.xy[b]
            edges.append(dict(a=a, b=b, kind=seg["kind"], name=seg["name"], src=seg["stand"] or seg["key"], points=pts,
                              oneway=bool(seg["oneway"])))
    for ji, listed in sorted(topo["arcs_at"].items()):
        branches = topo["junctions"][ji][1]
        for ia, ib, pts, _, _ in listed:
            ba, bb = branches[ia], branches[ib]
            sa, sb = seg_by_id[ba["key"]], seg_by_id[bb["key"]]
            a, b = nodes.get(*pts[0]), nodes.get(*pts[-1])
            if a == b:
                continue
            # Driven toward the junction along one way and away along the other: a one-way line allows one direction only.
            forward = (not sa["oneway"] or ba["sign"] == -1) and (not sb["oneway"] or bb["sign"] == 1)
            backward = (not sb["oneway"] or bb["sign"] == -1) and (not sa["oneway"] or ba["sign"] == 1)
            if not (forward or backward):
                continue
            names = sorted({n for n in (sa["name"], sb["name"]) if n})
            edges.append(dict(a=a if forward else b, b=b if forward else a, kind="taxiway", name="/".join(names), src="arc",
                              points=list(pts) if forward else list(pts)[::-1], oneway=not (forward and backward)))
    return edges


# ----------------------------------------------------------------------------------------------- airfield assembly


def _components(count, edges):
    parent = list(range(count))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for a, b in edges:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[max(ra, rb)] = min(ra, rb)
    return [find(i) for i in range(count)]


def _airfield_id(config, aerodrome, segs):
    """(id, source, name): the configured id, else the ICAO code of the aerodrome feature, else a local id from the OSM id of
    the aerodrome (or of the lowest-numbered runway or taxi way: the same for every window that holds it)."""
    name = (aerodrome.tags.get("name") if aerodrome else None) or None
    if "id" in config:
        return config["id"], "airfield.id", name
    icao = (aerodrome.tags.get("icao") or "").strip().upper() if aerodrome else ""
    if re.fullmatch(r"[A-Z0-9]{4}", icao):
        return icao, "aerodrome icao tag", name
    if aerodrome is not None:
        kind = {"n": "node", "w": "way", "r": "relation"}.get(aerodrome.id[:1], "object")
        return f"local-{kind}-{_raw_key(aerodrome.id)}", "local id from the OSM id of the aerodrome (no icao tag)", name
    first = min(segs, key=lambda s: (s["kind"] != "runway", int(s["key"]) if s["key"].isdigit() else 0, s["key"]))
    return f"local-way-{first['key']}", "local id from the OSM id of its lowest way (no aerodrome mapped)", name


def _cluster(segs, reach=CLUSTER_M):
    """[[segment index]]: the segments chained within `reach` of one another, in a stable order."""
    if not segs:
        return []
    tree = STRtree([s["line"] for s in segs])
    parent = list(range(len(segs)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i, s in enumerate(segs):
        for j in tree.query(s["line"].buffer(reach)):
            if j != i and segs[j]["line"].distance(s["line"]) <= reach:
                ri, rj = find(i), find(int(j))
                if ri != rj:
                    parent[max(ri, rj)] = min(ri, rj)
    groups = defaultdict(list)
    for i in range(len(segs)):
        groups[find(i)].append(i)
    return sorted(groups.values(), key=lambda g: min(segs[i]["id"] for i in g))


def _contact_stands(features, stands):
    terminals = [f.geometry if f.geometry.geom_type != "Point" else f.geometry.buffer(15.0) for f in features if f.role == "terminal"]
    layer = Layer(None)
    bridges = _jet_bridges(layer, [f for f in features if f.role == "jet_bridge"], terminals)
    return {s.id for s in stands for _, _, cab in bridges if Point(s.xy).distance(cab) <= JET_REACH_M}


def _apron_of(point, aprons):
    inside = [(0.0, a) for a, g in aprons if g.contains(point)]
    if inside:
        return min(inside, key=lambda t: t[1])[1]
    near = min(((g.distance(point), a) for a, g in aprons), default=None)
    return near[1] if near and near[0] <= APRON_REACH_M else None


def airfield_network(features, holds=(), config=None):
    """([airfield record], summary) of the features. `holds` is [(id, (x, y), tags)] of the `aeroway=holding_position` nodes
    in metres. Each record (scene frame x east, z south, not yet rounded) is described in docs/SCENES.md. `summary` counts
    what was found and left out, per airfield and in all. The result depends on the features and not on their order."""
    config = validate_config(dict(config or {}))
    features = sorted(features, key=lambda f: f.id)
    skipped = Counter()
    segs, displaced = _segments(features, config, skipped)
    aprons = [(f.id + (f"-{n}" if f.geometry.geom_type == "MultiPolygon" else ""), g) for f in features if f.role == "apron"
              and f.geometry.geom_type in ("Polygon", "MultiPolygon") for n, g in enumerate(getattr(f.geometry, "geoms", [f.geometry]))]
    taxi = [(s["line"], s["width"]) for s in segs if s["kind"] in ("taxiway", "taxilane")]
    terminals = [f.geometry for f in features if f.role == "terminal"]
    stands, lost = derive_stands([f for f in features if f.role == "stand"], taxi, terminals, config,
                                 [g for _, g in aprons if g.geom_type in ("Polygon", "MultiPolygon")])
    contact = _contact_stands(features, stands)
    aerodromes = [f for f in features if f.role == "aerodrome"]
    summary = dict(version=VERSION, skipped=dict(sorted(skipped.items())), airfields=[], standsDropped=dict(lost))
    groups = [[segs[i] for i in group] for group in _cluster(segs)]
    # A stand belongs to the nearest airfield (a tie goes to the first).
    owner = {}
    for stand in stands:
        best = min(((min(s["line"].distance(Point(stand.xy)) for s in members), n) for n, members in enumerate(groups)), default=None)
        if best is not None and best[0] <= STAND_REACH_M:
            owner[stand.id] = best[1]
    out = []
    for n, members in enumerate(groups):
        mine = [s for s in stands if owner.get(s.id) == n]
        near_holds = [h for h in holds if min(s["line"].distance(Point(h[1])) for s in members) <= HOLD_RUNWAY_RANGE_M]
        record, info = _one_airfield(members, mine, near_holds, [d for d in displaced if any(
            d["line"].distance(s["line"]) < 50.0 for s in members if s["kind"] == "runway")], aerodromes, aprons, contact, config)
        if record:
            out.append(record)
            summary["airfields"].append(info)
    summary["airfields"].sort(key=lambda i: i["id"])
    out.sort(key=lambda r: r["id"])
    summary["standsUnowned"] = sum(1 for s in stands if s.id not in owner)
    return out, summary


def _one_airfield(members, stands, holds, displaced, aerodromes, aprons, contact, config):
    """(record, summary) of one cluster of segments in metres."""
    summary = {}
    runways = _runways(members, displaced, aerodromes, config)
    segs = list(members)
    # Stand lead-ins are segments of their own.
    lane_w = float(config.get("taxilane_width_m", TAXILANE_WIDTH_M))
    for stand in stands:
        line = _clean(stand.lead)
        if line is not None:
            # A mapped lead-in may stop a metre short of the stand's own node: the line runs on to the stop point, so the
            # stand node (at the stop point) is on its edge. Further than LEAD_STOP_GAP_M the stand is not joined: the lead-in
            # then belongs to another place.
            end = line.coords[-1]
            gap = math.hypot(end[0] - stand.xy[0], end[1] - stand.xy[1])
            if 0.01 < gap <= LEAD_STOP_GAP_M:
                line = LineString(list(line.coords) + [tuple(stand.xy)])
            segs.append(dict(id=f"lead-{stand.id}", key=stand.id, kind="lead_in", name=stand.ref, width=stand.lead_width or lane_w, line=line,
                             tags={}, oneway=0, stand=stand.id))
    segs.sort(key=lambda s: s["id"])
    topo = _topology(segs, runways, config, summary)
    plan = _plan_holds(topo, runways, segs, holds, config, config.get("synthetic_holds", True), summary)
    nodes = _Nodes()
    edges = _edges(topo, segs, nodes)
    # The stand nodes exist even where a lead-in was degenerate.
    stand_node = {}
    for stand in stands:
        stand_node[stand.id] = nodes.get(*stand.xy)
    junction_node = {ji: nodes.get(*point) for ji, (point, _) in enumerate(topo["junctions"])}
    exits = _exits(topo, runways, segs, nodes, junction_node)
    # Relabel the nodes that have an edge, in order of position.
    used = sorted({e["a"] for e in edges} | {e["b"] for e in edges} | set(stand_node.values()) | {nodes.get(*h["pos"]) for h in plan}
                  | {x["node"] for x in exits}, key=lambda i: (round(nodes.xy[i][0], DIGITS), round(nodes.xy[i][1], DIGITS), i))
    relabel = {old: new for new, old in enumerate(used)}
    positions = [nodes.xy[i] for i in used]
    for e in edges:
        e["a"], e["b"] = relabel[e["a"]], relabel[e["b"]]
        if not e["oneway"] and e["a"] > e["b"]:
            e["a"], e["b"], e["points"] = e["b"], e["a"], e["points"][::-1]
    return _record(members, segs, runways, stands, plan, exits, edges, positions, relabel, nodes, stand_node, aerodromes, aprons, contact,
                   config, summary)


def _exits(topo, runways, segs, nodes, junction_node):
    """[dict(node (a raw node index), runway, end, ref, distance, kind, usable, angle, side)] of every taxiway or taxilane that
    leaves a runway, for each landing direction: from the node where the aircraft leaves the runway centre line (the tangent
    point of the paint's lead-off arc, else the junction), the distance along the runway from the landing threshold."""
    runway_by_id = {r["id"]: r for r in runways}
    seg_by_id = {s["id"]: s for s in segs}
    out = []
    for ji, (point, branches) in enumerate(topo["junctions"]):
        arcs = {(ia, ib): (pts, d) for ia, ib, pts, d, _ in topo["arcs_at"].get(ji, ())}
        for ri, rb in enumerate(branches):
            runway = runway_by_id.get(rb["key"])
            if runway is None:
                continue
            for ti, tb in enumerate(branches):
                tseg = seg_by_id[tb["key"]]
                if tseg["kind"] not in ("taxiway", "taxilane"):
                    continue
                end = 0 if rb["sign"] == -1 else 1          # the branch behind a rolling aircraft: sign -1 for landing at the way start
                travel = (-rb["d"][0], -rb["d"][1])
                key = (ri, ti) if (ri, ti) in arcs else (ti, ri) if (ti, ri) in arcs else None
                if key:
                    pts, deflection = arcs[key]
                    tangent_pt = pts[0] if key == (ri, ti) else pts[-1]
                    node = nodes.get(*tangent_pt)
                    theta, kind = deflection, ("rapid" if deflection < EXIT_ANGLE_DEG else "normal")
                else:
                    node = junction_node[ji]
                    theta, kind = _angle(_bearing(*travel), _bearing(*tb["d"])), "normal"
                p = nodes.xy[node]
                s = runway["line"].project(Point(p))
                shifts = runway["shifts"]
                distance = s - shifts[0] if end == 0 else (runway["length"] - shifts[1]) - s
                if distance < 0:
                    continue
                cross = travel[0] * tb["d"][1] - travel[1] * tb["d"][0]       # > 0: the taxiway leaves to the left
                out.append(dict(node=node, runway=runway["id"], end=end, ref=tseg["name"], distance=distance, kind=kind,
                                usable=theta <= EXIT_USABLE_MAX_DEG, angle=theta, side="L" if cross > 0 else "R"))
    return out


def _record(members, segs, runways, stands, plan, exits, edges, positions, relabel, nodes, stand_node, aerodromes, aprons, contact, config, summary):
    """The airfield record in the scene frame, and its summary."""
    flip = lambda p: (p[0], -p[1])                                                    # noqa: E731  x east, y north -> x east, z south
    rounded = [(round(flip(p)[0], DIGITS) + 0.0, round(flip(p)[1], DIGITS) + 0.0) for p in positions]
    aerodrome = None
    if aerodromes:
        near = min(((min(s["line"].distance(g.geometry) for s in members), g.id) for g in aerodromes), key=lambda t: (t[0], t[1]))
        if near[0] <= AERODROME_REACH_M:
            aerodrome = next(g for g in aerodromes if g.id == near[1])
    ident, id_source, name = _airfield_id(config, aerodrome, members)
    rows = []
    for e in edges:
        pts = _simplify(e["points"])
        a, b = rounded[e["a"]], rounded[e["b"]]
        inner = [(round(p[0], DIGITS) + 0.0, round(-p[1], DIGITS) + 0.0) for p in pts[1:-1]]
        full = [a] + inner + [b]
        length = round(sum(math.hypot(q[0] - p[0], q[1] - p[1]) for p, q in zip(full, full[1:])), DIGITS)
        flat = [v for p in inner for v in p]
        rows.append([e["a"], e["b"], e["kind"], e["name"], length, 1 if e["oneway"] else 0, flat, e["src"]])
    rows.sort(key=lambda r: (r[0], r[1], r[2], r[3], r[4], r[7], r[6]))
    # Runways.
    out_runways = []
    for r in runways:
        ends = []
        for end in r["ends"]:
            ends.append(dict(designator=end["designator"], threshold=[round(end["threshold"][0], DIGITS) + 0.0, round(-end["threshold"][1], DIGITS) + 0.0],
                             heading_deg=round(end["heading"], 1), displaced_m=end["displaced"],
                             elevation_m=None if end["elevation"] is None else round(end["elevation"], 1),
                             end=[round(end["end"][0], DIGITS) + 0.0, round(-end["end"][1], DIGITS) + 0.0],
                             designator_status=end["designator_status"]))
        out_runways.append(dict(id=r["id"], ref=r["ref"], width_m=round(r["width"], 1), length_m=round(r["length"], 1), ends=ends))
    # Stands.
    out_stands = []
    for stand in sorted(stands, key=lambda s: s.id):
        apron = _apron_of(Point(stand.xy), aprons)
        out_stands.append(dict(id=stand.id, ref=stand.ref, stop=[round(stand.xy[0], DIGITS) + 0.0, round(-stand.xy[1], DIGITS) + 0.0],
                               heading_deg=round(stand.bearing, 1), size_class=stand.cls, bridge=stand.id in contact, apron=apron,
                               node=relabel[stand_node[stand.id]], status="Observed" if stand.source in ("way", "node") else "Derived",
                               heading_status=stand.heading_status, size_status=stand.size_status, lead_status=stand.lead_status,
                               connected=False))
    # Holds and exits.
    out_holds = []
    by_id = {r["id"]: r for r in runways}
    for h in plan:
        runway = by_id[h["runway"]]
        s = runway["line"].project(Point(h["pos"]))
        end = 0 if s < runway["length"] / 2 else 1
        distance = s - runway["shifts"][0] if end == 0 else (runway["length"] - runway["shifts"][1]) - s
        seg = next(x for x in segs if x["id"] == h["seg"])
        out_holds.append(dict(id=h["id"], node=relabel[nodes.get(*h["pos"])], runway=runway["id"], end=runway["ends"][end]["designator"],
                              ref=seg["name"], distance_m=round(distance, 1), status=h["status"]))
    out_holds.sort(key=lambda h: h["id"])
    out_exits = []
    for x in exits:
        runway = by_id[x["runway"]]
        designator = runway["ends"][x["end"]]["designator"]
        out_exits.append(dict(id=f"x-{runway['id']}-{designator}-{x['ref'] or '_'}-{round(x['distance'])}{x['side']}", node=relabel[x["node"]],
                              runway=runway["id"], end=designator, ref=x["ref"], distance_m=round(x["distance"], 1), kind=x["kind"],
                              usable=bool(x["usable"]), angle_deg=round(x["angle"], 1)))
    out_exits.sort(key=lambda x: (x["runway"], x["end"], x["distance_m"], x["id"]))
    block = dict(id=ident, name=name, id_source=id_source, runways=out_runways, stands=out_stands,
                 nodes=[list(p) for p in rounded], edges=rows, holds=out_holds, exits=out_exits)
    if name is None:
        block.pop("name")
    summary.update(id=ident, idSource=id_source, **finalize(block))
    # Say how far a stand's lead-in starts from the nearest taxi line when it does not meet one.
    leads = {s["stand"]: s["line"] for s in segs if s["kind"] == "lead_in"}
    others = [s["line"] for s in segs if s["kind"] != "lead_in"]
    for row in summary["stands"]["unreachable"]:
        line = leads.get(row["id"])
        if line is not None and others and row["reason"].startswith("its lead-in line meets no taxi line"):
            gap = min(Point(line.coords[0]).distance(o) for o in others)
            row["reason"] += f": it starts {gap:.0f} m from the nearest taxi line"
        elif line is None:
            row["reason"] = "the stand has no usable lead-in line"
    summary["holds"] = dict(summary.get("holds", {}), listed=len(out_holds))
    return block, summary


# ------------------------------------------------------------------------------------------- summary of one record


def finalize(rec):
    """Sets `connected` on the stands of an airfield record (its lead-in is in a taxi network that has a runway) and returns
    the counts of the build summary: nodes, edges, length, edges by kind, components, stands connected and unreachable
    (with the reason), exits per runway end and dead ends. Used for one window and again for a join."""
    nodes, edges = rec["nodes"], rec["edges"]
    comp = _components(len(nodes), [(r[0], r[1]) for r in edges])
    with_runway = {comp[n] for r in edges if r[2] == "runway" for n in (r[0], r[1])}
    sizes = Counter(comp)
    unreachable = []
    for stand in rec["stands"]:
        stand["connected"] = comp[stand["node"]] in with_runway
        if not stand["connected"]:
            size = sizes[comp[stand["node"]]]
            reason = ("its lead-in line meets no taxi line" if size <= 2 else
                      f"it is joined to a taxi network of {size} nodes that has no runway")
            unreachable.append(dict(id=stand["id"], ref=stand["ref"], reason=reason))
    degree = Counter()
    for r in edges:
        degree[r[0]] += 1
        degree[r[1]] += 1
    stand_nodes = {s["node"] for s in rec["stands"]}
    runway_ends = [e["end"] for r in rec["runways"] for e in r["ends"]]
    dead = [[round(nodes[n][0], 1), round(nodes[n][1], 1)] for n, count in sorted(degree.items())
            if count == 1 and n not in stand_nodes and not any(math.hypot(nodes[n][0] - ex, nodes[n][1] - ez) < 1.0 for ex, ez in runway_ends)]
    exits = {}
    for r in rec["runways"]:
        for e in r["ends"]:
            mine = [x for x in rec["exits"] if x["runway"] == r["id"] and x["end"] == e["designator"]]
            exits[f"{r['id']} {e['designator']}"] = dict(listed=len(mine), usable=sum(1 for x in mine if x["usable"]),
                                                          rapid=sum(1 for x in mine if x["usable"] and x["kind"] == "rapid"))
    return dict(nodes=len(nodes), edges=len(edges), lengthM=round(sum(r[4] for r in edges), 1),
                byKind={k: sum(1 for r in edges if r[2] == k) for k in KINDS if any(r[2] == k for r in edges)},
                components=dict(count=len(sizes), withRunway=len(with_runway), sizes=sorted(sizes.values(), reverse=True)[:12]),
                stands=dict(count=len(rec["stands"]), connected=sum(1 for s in rec["stands"] if s["connected"]), unreachable=unreachable),
                exits=exits, deadEnds=dict(count=len(dead), sample=dead[:DEAD_END_SAMPLE]))


# ------------------------------------------------------------------------------------------------------ the layer


def network_layer(context, document, to_metric, origin):
    """The `airfield_network` scene block of an area, or None without an `airfield` block (or with `network` false, or with no
    taxi way): {version, origin, airfields, summary}. `origin` is the [lon, lat] of the scene frame the coordinates are in."""
    from .airfield import holding_positions
    from .airfield_features import from_extract

    config = context.config.get("airfield")
    if not config or not network_enabled(config):
        return None
    validate_config(config)
    nodes = document[0]
    features = from_extract(context, *document, to_metric)
    holds = [(f"n{key}", to_metric(*nodes[key]), tags) for key, tags in sorted(holding_positions(context).items()) if key in nodes]
    airfields, summary = airfield_network(features, holds, config)
    if not airfields:
        return None
    return dict(version=VERSION, origin=list(origin), airfields=airfields, summary=summary)


def validate_block(block):
    """Raises ValueError naming the first thing wrong with an `airfield_network` block (see docs/SCENES.md)."""
    def finite(*values):
        return all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in values)

    if not isinstance(block, dict) or block.get("version") != VERSION:
        raise ValueError("airfield_network: expected version 1")
    origin = block.get("origin")
    if not (isinstance(origin, list) and len(origin) == 2 and finite(*origin)):
        raise ValueError("airfield_network: origin must be [lon, lat]")
    seen = set()
    for field in block.get("airfields", ()):
        name = field.get("id")
        if not isinstance(name, str) or not name or name in seen:
            raise ValueError(f"airfield_network: missing or duplicate airfield id {name!r}")
        seen.add(name)
        count = len(field["nodes"])
        for n in field["nodes"]:
            if not (isinstance(n, list) and len(n) == 2 and finite(*n)):
                raise ValueError(f"airfield_network {name}: a node is not [x, z]")
        for e in field["edges"]:
            if not (isinstance(e, list) and len(e) == 8 and isinstance(e[0], int) and isinstance(e[1], int) and 0 <= e[0] < count
                    and 0 <= e[1] < count and e[0] != e[1] and e[2] in KINDS and isinstance(e[3], str) and finite(e[4]) and e[4] >= 0
                    and e[5] in (0, 1) and isinstance(e[6], list) and len(e[6]) % 2 == 0 and finite(*e[6]) and isinstance(e[7], str)):
                raise ValueError(f"airfield_network {name}: malformed edge {e!r:.120}")
        ends = {}
        ids = set()
        for r in field["runways"]:
            if r["id"] in ids or len(r["ends"]) != 2 or not finite(r["width_m"], r["length_m"]):
                raise ValueError(f"airfield_network {name}: malformed or duplicate runway {r.get('id')!r}")
            ids.add(r["id"])
            for end in r["ends"]:
                if not (isinstance(end["designator"], str) and len(end["threshold"]) == 2 and finite(*end["threshold"], end["heading_deg"], end["displaced_m"])):
                    raise ValueError(f"airfield_network {name}: malformed end of runway {r['id']}")
            ends[r["id"]] = {e["designator"] for e in r["ends"]}
        ids = set()
        for s in field["stands"]:
            if (s["id"] in ids or not 0 <= s["node"] < count or not finite(*s["stop"], s["heading_deg"]) or s["size_class"] not in "ABCDEF"
                    or s["status"] not in STATUSES or not isinstance(s["bridge"], bool) or not isinstance(s["connected"], bool)):
                raise ValueError(f"airfield_network {name}: malformed or duplicate stand {s.get('id')!r}")
            ids.add(s["id"])
        for key in ("holds", "exits"):
            ids = set()
            for h in field[key]:
                if (h["id"] in ids or not 0 <= h["node"] < count or h["runway"] not in ends or h["end"] not in ends[h["runway"]]
                        or not finite(h["distance_m"])):
                    raise ValueError(f"airfield_network {name}: malformed or duplicate {key[:-1]} {h.get('id')!r}")
                ids.add(h["id"])
                if key == "holds" and h["status"] not in STATUSES:
                    raise ValueError(f"airfield_network {name}: hold {h['id']} has status {h['status']!r}")
                if key == "exits" and (h["kind"] not in ("rapid", "normal") or not isinstance(h["usable"], bool)):
                    raise ValueError(f"airfield_network {name}: exit {h['id']} is malformed")


def block_bytes(block):
    """(bytes, gzip bytes) of the block as the scene writes it (compact JSON, keys in order)."""
    import gzip
    import json

    raw = json.dumps(block, separators=(",", ":"), ensure_ascii=False).encode()
    return len(raw), len(gzip.compress(raw, 9, mtime=0))


# ------------------------------------------------------------------------------------------------------- the join


def _frame_xy(origin):
    kx = 111320.0 * math.cos(origin[1] * math.pi / 180)
    return kx


def _reproject(x, z, source, target):
    """A scene-frame point of the frame with origin `source` in the frame with origin `target` (equirectangular, the game's)."""
    if list(source) == list(target):
        return x, z
    lon = source[0] + x / _frame_xy(source)
    lat = source[1] - z / METRES_PER_DEGREE_LAT
    return (lon - target[0]) * _frame_xy(target), (target[1] - lat) * METRES_PER_DEGREE_LAT


def _r(v):
    return round(v, DIGITS) + 0.0


def _shape_points(record, edge):
    a, b = record["nodes"][edge[0]], record["nodes"][edge[1]]
    flat = edge[6]
    return [tuple(a)] + [(flat[i], flat[i + 1]) for i in range(0, len(flat), 2)] + [tuple(b)]


def _length(points):
    return sum(math.hypot(q[0] - p[0], q[1] - p[1]) for p, q in zip(points, points[1:]))


def _along(points, point):
    """(distance of `point` from the polyline, arc length of its nearest point on it)."""
    best, run = (math.inf, 0.0), 0.0
    for p, q in zip(points, points[1:]):
        dx, dy = q[0] - p[0], q[1] - p[1]
        seg = math.hypot(dx, dy)
        t = 0.0 if seg == 0 else max(0.0, min(1.0, ((point[0] - p[0]) * dx + (point[1] - p[1]) * dy) / (seg * seg)))
        d = math.hypot(point[0] - (p[0] + t * dx), point[1] - (p[1] + t * dy))
        if d < best[0]:
            best = (d, run + t * seg)
        run += seg
    return best


def _union_airfields(items):
    """Groups of airfield records that are one airfield: the same id, or a runway or a stand in common."""
    parent = list(range(len(items)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    seen = {}
    for i, (_, rec) in enumerate(items):
        for key in [("id", rec["id"])] + [("runway", r["id"]) for r in rec["runways"]] + [("stand", s["id"]) for s in rec["stands"]]:
            if key in seen:
                ra, rb = find(i), find(seen[key])
                if ra != rb:
                    parent[max(ra, rb)] = min(ra, rb)
            else:
                seen[key] = i
    groups = defaultdict(list)
    for i in range(len(items)):
        groups[find(i)].append(i)
    return [sorted(g) for g in sorted(groups.values())]


def _preferred_id(ids):
    real = sorted(i for i in ids if not i.startswith("local-"))
    return real[0] if real else sorted(ids)[0]


def _canonical(value):
    import json
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def join_airfields(records):
    """One airfield record from the records [(origin, record)] of windows that overlap, all re-expressed in the frame of the first
    origin given as `records[0][0]`. Nodes closer than MERGE_M across windows are one node; an edge that passes a node of
    another window is split there; edges, stands, runways, holds and exits are merged by their ids (and by position), so a join
    of windows that each hold what they should is the build of their union. The stand flags and the counts are recomputed."""
    target = records[0][0]
    moved = []
    for origin, rec in records:
        moved.append(_moved(rec, origin, target))
    # Nodes: positions pooled, merged within MERGE_M across windows.
    pool = []                                         # (x, z, window, index)
    for w, rec in enumerate(moved):
        for i, (x, z) in enumerate(rec["nodes"]):
            pool.append((x, z, w, i))
    pool.sort(key=lambda p: (p[0], p[1], p[2], p[3]))
    parent = list(range(len(pool)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    grid = defaultdict(list)
    for k, (x, z, w, i) in enumerate(pool):
        cx, cz = math.floor(x / 4.0), math.floor(z / 4.0)
        for gx in (-1, 0, 1):
            for gz in (-1, 0, 1):
                for j in grid.get((cx + gx, cz + gz), ()):
                    if pool[j][2] != w and math.hypot(pool[j][0] - x, pool[j][1] - z) <= MERGE_M:
                        ra, rb = find(k), find(j)
                        if ra != rb:
                            parent[max(ra, rb)] = min(ra, rb)
        grid[(cx, cz)].append(k)
    canonical = {}
    for k in range(len(pool)):
        canonical.setdefault(find(k), k)
    where = {}                                         # (window, index) -> position of its merged node
    for k, (x, z, w, i) in enumerate(pool):
        px, pz = pool[canonical[find(k)]][:2]
        where[(w, i)] = (px, pz)
    # Edges as polylines between merged positions.
    pieces = []
    for w, rec in enumerate(moved):
        for edge in rec["edges"]:
            pts = _shape_points(rec, edge)
            pts[0], pts[-1] = where[(w, edge[0])], where[(w, edge[1])]
            pieces.append(dict(kind=edge[2], name=edge[3], oneway=edge[5], src=edge[7], points=pts))
    # Split an edge where another window has a node on it.
    node_positions = sorted(set(where.values()))
    cells = defaultdict(list)
    for p in node_positions:
        cells[(math.floor(p[0] / 8.0), math.floor(p[1] / 8.0))].append(p)
    split = []
    for e in pieces:
        pts = e["points"]
        xs, zs = [p[0] for p in pts], [p[1] for p in pts]
        cuts = []
        for cx in range(math.floor((min(xs) - MERGE_M) / 8.0), math.floor((max(xs) + MERGE_M) / 8.0) + 1):
            for cz in range(math.floor((min(zs) - MERGE_M) / 8.0), math.floor((max(zs) + MERGE_M) / 8.0) + 1):
                for p in cells.get((cx, cz), ()):
                    if math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]) <= MERGE_M or math.hypot(p[0] - pts[-1][0], p[1] - pts[-1][1]) <= MERGE_M:
                        continue
                    d, s = _along(pts, p)
                    if d <= MERGE_M:
                        cuts.append((s, p))
        if not cuts:
            split.append(e)
            continue
        cuts.sort()
        marks = [(0.0, pts[0])] + cuts + [(math.inf, pts[-1])]
        for (s0, p0), (s1, p1) in zip(marks, marks[1:]):
            inner = _between(pts, s0, s1)
            split.append(dict(e, points=[p0] + inner + [p1]))
    # Merge duplicates: same ends, kind, name, source and (within 0.5 m) length.
    kept, seen = [], defaultdict(list)
    for e in sorted(split, key=lambda e: (e["points"][0], e["points"][-1], e["kind"], e["name"], e["src"], _length(e["points"]), e["points"])):
        a, b = e["points"][0], e["points"][-1]
        length = _length(e["points"])
        ends = (a, b) if e["oneway"] else tuple(sorted((a, b)))
        key = (ends, e["kind"], e["name"], e["src"], e["oneway"])
        if any(abs(length - other) <= MERGE_M for other in seen[key]):
            continue
        seen[key].append(length)
        kept.append(e)
    positions = sorted({e["points"][0] for e in kept} | {e["points"][-1] for e in kept}
                       | {where[(w, s["node"])] for w, rec in enumerate(moved) for s in rec["stands"]}
                       | {where[(w, h["node"])] for w, rec in enumerate(moved) for h in rec["holds"]}
                       | {where[(w, x["node"])] for w, rec in enumerate(moved) for x in rec["exits"]}, key=lambda p: (p[0], -p[1]))
    index = {p: i for i, p in enumerate(positions)}
    rows = []
    for e in kept:
        a, b, pts = e["points"][0], e["points"][-1], e["points"]
        if not e["oneway"] and index[a] > index[b]:
            a, b, pts = b, a, pts[::-1]
        inner = [v for p in pts[1:-1] for v in p]
        rows.append([index[a], index[b], e["kind"], e["name"], round(_length(pts), DIGITS), e["oneway"], inner, e["src"]])
    rows.sort(key=lambda r: (r[0], r[1], r[2], r[3], r[4], r[7], r[6]))
    # Runways, stands, holds, exits: by id; the first of the sorted candidates wins (equal in a clean overlap).
    def merge(items, key, pick):
        best = {}
        for w, item in items:
            best.setdefault(item[key], []).append((w, item))
        return {k: pick(v) for k, v in best.items()}

    runways = merge([(w, r) for w, rec in enumerate(moved) for r in rec["runways"]], "id",
                    lambda v: min(v, key=lambda t: (-t[1]["length_m"], _canonical(t[1])))[1])
    stands = merge([(w, s) for w, rec in enumerate(moved) for s in rec["stands"]], "id",
                   lambda v: min(v, key=lambda t: _canonical({k: x for k, x in t[1].items() if k not in ("node", "connected")}))[1])
    stand_nodes = {}
    for w, rec in enumerate(moved):
        for s in rec["stands"]:
            stand_nodes.setdefault(s["id"], index[where[(w, s["node"])]])
    out_stands = []
    for k in sorted(stands):
        s = dict(stands[k])
        s["node"] = stand_nodes[k]
        out_stands.append(s)
    holds_pool = {}
    for w, rec in enumerate(moved):
        for h in rec["holds"]:
            holds_pool.setdefault(h["id"], dict(h, node=index[where[(w, h["node"])]]))
    mapped = [h for h in holds_pool.values() if h["status"] != "Synthetic"]
    out_holds = [h for h in sorted(holds_pool.values(), key=lambda h: h["id"])
                 if h["status"] != "Synthetic" or not any(m["runway"] == h["runway"] and m["ref"] == h["ref"]
                                                          and math.hypot(positions[m["node"]][0] - positions[h["node"]][0],
                                                                         positions[m["node"]][1] - positions[h["node"]][1]) <= 150.0 for m in mapped)]
    exits_pool = {}
    for w, rec in enumerate(moved):
        for x in rec["exits"]:
            exits_pool.setdefault(x["id"], dict(x, node=index[where[(w, x["node"])]]))
    out_exits = sorted(exits_pool.values(), key=lambda x: (x["runway"], x["end"], x["distance_m"], x["id"]))
    names = {rec.get("name") for rec in moved if rec.get("name")}
    ident = _preferred_id({rec["id"] for rec in moved})
    sources = {rec["id"]: rec.get("id_source") for rec in moved}
    joined = dict(id=ident, id_source=sources[ident], runways=[runways[k] for k in sorted(runways)], stands=out_stands,
                  nodes=[[_r(p[0]), _r(p[1])] for p in positions], edges=rows, holds=out_holds, exits=out_exits)
    if names:
        joined["name"] = sorted(names)[0]
    return joined


def _between(points, s0, s1):
    """The vertices of the polyline strictly between arc lengths s0 and s1."""
    out, run = [], 0.0
    for p, q in zip(points, points[1:]):
        run += math.hypot(q[0] - p[0], q[1] - p[1])
        if s0 + 1e-6 < run < s1 - 1e-6 and q != points[-1]:
            out.append(q)
    return out


def _moved(rec, source, target):
    """The record with every position moved from the frame of `source` to the frame of `target`; a record in the frame
    already is returned as it is. Rounded to 0.01 m."""
    if list(source) == list(target):
        return rec
    move = lambda p: tuple(_r(v) for v in _reproject(p[0], p[1], source, target))        # noqa: E731
    out = dict(rec)
    out["nodes"] = [list(move(p)) for p in rec["nodes"]]
    edges = []
    for e in rec["edges"]:
        flat = []
        for i in range(0, len(e[6]), 2):
            flat.extend(move((e[6][i], e[6][i + 1])))
        edges.append(list(e[:6]) + [flat, e[7]])
    out["edges"] = edges
    out["stands"] = [dict(s, stop=list(move(s["stop"]))) for s in rec["stands"]]
    out["runways"] = [dict(r, ends=[dict(e, threshold=list(move(e["threshold"])), end=list(move(e["end"]))) for e in r["ends"]]) for r in rec["runways"]]
    return out


def join_blocks(blocks, origin=None):
    """One block from the blocks of windows [{version, origin, airfields}] in the frame `origin` (the first block's by
    default): airfields that share an id, a runway or a stand are joined (`join_airfields`). The block of an area without an
    airfield has none and does not appear."""
    blocks = [b for b in blocks if b and b.get("airfields")]
    if not blocks:
        return None
    origin = list(origin if origin is not None else blocks[0]["origin"])
    items = [(b["origin"], rec) for b in blocks for rec in b["airfields"]]
    out = []
    for group in _union_airfields(items):
        members = [items[i] for i in group]
        if len(members) == 1 and list(members[0][0]) == origin:
            rec = members[0][1]
        else:
            rec = join_airfields([(origin, _moved(r, o, origin)) for o, r in members])
        finalize(rec)
        out.append(rec)
    out.sort(key=lambda r: r["id"])
    return dict(version=VERSION, origin=origin, airfields=out)


# ----------------------------------------------------------------------------------------------------- the router
# The same rules as game/src/airfield-network.js; tests/fixtures/airfield-network-vectors.json is read by both test suites.


def _polyline(record, edge):
    return _shape_points(record, edge)


def _chord_heading(points, at_start):
    """Heading of a polyline at its start or its end, read over TURN_CHORD_M."""
    if at_start:
        pts = points
    else:
        pts = points[::-1]
    run, origin = 0.0, pts[0]
    for p, q in zip(pts, pts[1:]):
        step = math.hypot(q[0] - p[0], q[1] - p[1])
        if run + step >= TURN_CHORD_M and step > 0:
            t = (TURN_CHORD_M - run) / step
            tip = (p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t)
            break
        run += step
    else:
        tip = pts[-1]
    dx, dz = tip[0] - origin[0], tip[1] - origin[1]
    if not at_start:
        dx, dz = -dx, -dz
    return _bearing(dx, -dz) if (dx or dz) else 0.0


class Network:
    """One airfield record (a member of the scene block's `airfields`) ready for routing. `route`, `stand`, `exits_for`,
    `hold_for`, `pushback` and `pose_at` are the Python twins of game/src/airfield-network.js; points are [x, z] in the scene frame
    and headings degrees clockwise from north. A route that fails returns None and leaves its reason in `reason`."""

    def __init__(self, airfield):
        self.data = airfield
        self.nodes = airfield["nodes"]
        self.edges = airfield["edges"]
        self.reason = ""
        self.stands = {s["id"]: s for s in airfield["stands"]}
        self.by_ref = defaultdict(list)
        for s in airfield["stands"]:
            self.by_ref[s["ref"]].append(s)
        self.arcs = []           # directed arcs: (edge index, direction, from, to, length, cost class, h_start, h_end)
        self.out = defaultdict(list)
        for i, e in enumerate(self.edges):
            pts = _polyline(airfield, e)
            for direction in ((0, 1) if not e[5] else (0,)):
                p = pts if direction == 0 else pts[::-1]
                a, b = (e[0], e[1]) if direction == 0 else (e[1], e[0])
                self.arcs.append((i, direction, a, b, e[4], e[2], _chord_heading(p, True), _chord_heading(p, False)))
                self.out[a].append(len(self.arcs) - 1)
        self.comp = _components(len(self.nodes), [(e[0], e[1]) for e in self.edges])
        self.cache = {}

    # --- resolving the ends of a query
    def stand(self, stand_id):
        return self.stands.get(stand_id)

    def _node_of(self, spec):
        """(node, None) or (None, reason) for a stand id, a number (a node) or {stand|hold|exit|node: value}."""
        if isinstance(spec, str):
            spec = {"stand": spec}
        elif isinstance(spec, int) and not isinstance(spec, bool):
            spec = {"node": spec}
        if not isinstance(spec, dict):
            return None, f"cannot read {json.dumps(spec)} as a stand, hold, exit or node"
        if "stand" in spec:
            stand = self.stands.get(spec["stand"])
            if stand is None:
                return None, f"unknown stand {json.dumps(spec['stand'])}"
            return stand["node"], None
        for key, rows in (("hold", self.data["holds"]), ("exit", self.data["exits"])):
            if key in spec:
                value = spec[key]
                if isinstance(value, dict):
                    value = value.get("node")
                    if value is None:
                        return None, f"{key} has no node"
                    return value, None
                if isinstance(value, str):
                    found = next((r for r in rows if r["id"] == value), None)
                    if found is None:
                        return None, f"unknown {key} {json.dumps(value)}"
                    return found["node"], None
                if not isinstance(value, int) or not 0 <= value < len(rows):
                    return None, f"unknown {key} {json.dumps(value)}"
                return rows[value]["node"], None
        if "node" in spec:
            n = spec["node"]
            if not isinstance(n, int) or not 0 <= n < len(self.nodes):
                return None, f"unknown node {json.dumps(n)}"
            return n, None
        return None, f"cannot read {json.dumps(spec)} as a stand, hold, exit or node"

    # --- shortest path
    def route(self, frm, to):
        source, why = self._node_of(frm)
        if why:
            self.reason = why
            return None
        goal, why = self._node_of(to)
        if why:
            self.reason = why
            return None
        key = (source, goal)
        if key in self.cache:
            result = self.cache[key]
            self.reason = "" if result else "no path"
            return result
        result = self._search(source, goal)
        if len(self.cache) > 2048:
            self.cache.clear()
        self.cache[key] = result
        return result

    def _search(self, source, goal):
        if source == goal:
            self.reason = ""
            x, z = self.nodes[source]
            return dict(points=[(x, z)], length=0.0, edges=[], nodes=[source], backtrack=False)
        if self.comp[source] != self.comp[goal]:
            self.reason = f"no route: node {source} and node {goal} are in separate parts of the network"
            return None
        arcs = self.arcs
        best, prev, heap = {}, {}, []
        for a in self.out.get(source, ()):
            cost = self._cost(arcs[a], source, goal)
            best[a] = cost
            prev[a] = -1
            heapq.heappush(heap, (cost, a))
        found = None
        while heap:
            cost, a = heapq.heappop(heap)
            if cost > best.get(a, math.inf):
                continue
            arc = arcs[a]
            if arc[3] == goal:
                found = a
                break
            for b in self.out.get(arc[3], ()):
                nxt = arcs[b]
                if nxt[1] == 1 - arc[1] and nxt[0] == arc[0]:
                    continue
                if _angle(arc[7], nxt[6]) > MAX_TURN_DEG:
                    continue
                total = cost + self._cost(nxt, source, goal)
                if total < best.get(b, math.inf):
                    best[b], prev[b] = total, a
                    heapq.heappush(heap, (total, b))
        if found is None:
            self.reason = f"no route: node {goal} cannot be reached from node {source} within the turn limit of {MAX_TURN_DEG:g} degrees"
            return None
        chain = []
        a = found
        while a != -1:
            chain.append(a)
            a = prev[a]
        chain.reverse()
        self.reason = ""
        points, length, nodes, edge_list, backtrack = [], 0.0, [source], [], False
        for a in chain:
            i, direction, _, to_node, _, kind, _, _ = arcs[a]
            pts = _polyline(self.data, self.edges[i])
            pts = pts if direction == 0 else pts[::-1]
            points.extend(pts if not points else pts[1:])
            length += self.edges[i][4]
            nodes.append(to_node)
            edge_list.append(i)
            backtrack = backtrack or kind == "runway"
        return dict(points=[tuple(p) for p in points], length=round(length, DIGITS), edges=edge_list, nodes=nodes, backtrack=backtrack)

    def _cost(self, arc, source, goal):
        cost = arc[4]
        if arc[5] == "runway":
            cost += RUNWAY_PENALTY_M
        elif arc[5] == "lead_in" and not ({arc[2], arc[3]} & {source, goal}):
            cost += LEAD_IN_PENALTY_M
        return cost

    # --- runway ends, exits, holds
    def _end_index(self, runway_id, end):
        runway = next((r for r in self.data["runways"] if r["id"] == runway_id), None)
        if runway is None:
            return None, None
        for i, e in enumerate(runway["ends"]):
            if end == i and isinstance(end, int) or end == e["designator"]:
                return runway, e["designator"]
        return runway, None

    def exits_for(self, runway_id, end, usable_only=True):
        """The exits of a landing on `end` (a designator or 0, 1) of the runway, nearest the threshold first."""
        runway, designator = self._end_index(runway_id, end)
        if designator is None:
            return []
        return [x for x in self.data["exits"] if x["runway"] == runway_id and x["end"] == designator and (x["usable"] or not usable_only)]

    def hold_for(self, runway_id, end, from_stand=None):
        """The holding position for a departure from `end`: of those that protect that end, the one with the shortest route from
        the stand (or the nearest the threshold when no stand is given). None, with a reason, when there is none."""
        runway, designator = self._end_index(runway_id, end)
        if designator is None:
            self.reason = f"unknown runway end {json.dumps(runway_id)} {json.dumps(end)}"
            return None
        holds = [h for h in self.data["holds"] if h["runway"] == runway_id and h["end"] == designator]
        if not holds:
            self.reason = f"no holding position for runway {designator} ({runway_id})"
            return None
        if from_stand is not None:
            routed = []
            for h in holds:
                r = self.route({"stand": from_stand}, {"hold": h})
                if r is not None:
                    routed.append((r["length"], h["distance_m"], h["id"], h))
            if routed:
                return min(routed, key=lambda t: t[:3])[3]
        return min(holds, key=lambda h: (h["distance_m"], h["id"]))

    def pushback(self, stand_id, to=None):
        """The push-back of a stand: the straight reverse path from its stop point along its lead-in to the taxi line, the nose
        heading kept, then the heading toward the first leg of the route to `to` (a hold, exit or node spec). Synthetic: the
        map has no push-back. Light aircraft (size class A) taxi out under their own power: None with a reason."""
        stand = self.stands.get(stand_id)
        if stand is None:
            self.reason = f"unknown stand {json.dumps(stand_id)}"
            return None
        if stand["size_class"] == "A":
            self.reason = "light aircraft taxi out under their own power"
            return None
        leads = [a for a in self.out.get(stand["node"], ()) if self.arcs[a][5] == "lead_in"]
        if not leads:
            self.reason = f"stand {json.dumps(stand['ref'])} has no lead-in edge"
            return None
        arc = self.arcs[leads[0]]
        pts = _polyline(self.data, self.edges[arc[0]])
        pts = pts if arc[1] == 0 else pts[::-1]
        node = arc[3]
        taxi = self.route({"node": node}, to) if to is not None else None
        if to is not None and taxi is None:
            return None
        heading_after = (_chord_heading(taxi["points"], True) if taxi and taxi["length"] > 0 else
                         (stand["heading_deg"] + 180.0) % 360.0)
        return dict(points=[tuple(p) for p in pts], length=self.edges[arc[0]][4], heading_start=stand["heading_deg"],
                    heading_after=round(heading_after, 1), node=node, status="Synthetic", route=taxi)


def route(airfield, frm, to):
    """Shortest taxi route in an airfield record (see Network.route); builds the router each call, so keep a `Network` for many."""
    return Network(airfield).route(frm, to)


def pose_at(points, distance):
    """(x, z, heading_deg) at `distance` metres along a route's points: the position on the polyline and the heading of the
    chord from HEADING_WINDOW_M behind to HEADING_WINDOW_M ahead (one-sided at the ends), so it turns smoothly through a
    corner. Distances outside the route clamp to its ends."""
    cum = [0.0]
    for p, q in zip(points, points[1:]):
        cum.append(cum[-1] + math.hypot(q[0] - p[0], q[1] - p[1]))
    total = cum[-1]

    def at(d):
        d = min(max(d, 0.0), total)
        for i in range(1, len(points)):
            if cum[i] >= d:
                span = cum[i] - cum[i - 1]
                t = 0.0 if span == 0 else (d - cum[i - 1]) / span
                return (points[i - 1][0] + (points[i][0] - points[i - 1][0]) * t, points[i - 1][1] + (points[i][1] - points[i - 1][1]) * t)
        return points[-1]

    d = min(max(distance, 0.0), total)
    x, z = at(d)
    a, b = at(d - HEADING_WINDOW_M), at(d + HEADING_WINDOW_M)
    dx, dz = b[0] - a[0], b[1] - a[1]
    return x, z, (_bearing(dx, -dz) if (dx or dz) else 0.0)
