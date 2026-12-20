# SPDX-License-Identifier: GPL-3.0-or-later
"""Airfield surfaces from OSM aeroway features, as land-cover parcels with crisp edges.

An area with `airfield` in its configuration adds, before any other mapped surface:

- runways: `aeroway=runway` centre lines buffered by their mapped `width` (flat ends), surface from `surface`;
- taxiways: `aeroway=taxiway` centre lines buffered by `width`, else `airfield.taxiway_width_m` (Estimated);
- aprons: `aeroway=apron` areas (ways or multipolygons), surface from `surface`, else `airfield.apron_cover`; an apron
  takes precedence over the taxilanes mapped across it, which keep only their yellow centre lines, but never over a
  runway, whose surface is observed while an apron's often is not (a relation may be drawn over the runway);
- markings, where `airfield.markings` is true, sized from the ICAO Annex 14 standard (Derived), as their own small
  parcels with the rule used in `markingRule`:

  - on each runway a dashed centre line, side stripes and threshold bars (`airfield-way-ID-markings`);
  - the designation at each end, read from `ref` ("09L/27R"): two numerals and an optional letter, 9 m high, 12 m
    beyond the threshold bars and upright for a pilot on approach (`-designators`);
  - on paved runways with a landing distance of at least 1,200 m, the aiming point (`-aiming-point`) and the
    touchdown zone pairs (`-touchdown-zone`), sized by AIMING_POINT_TABLE and TDZ_PAIRS (groups of 3, 3, 2, 2, 1, 1 stripes);
  - at a displaced threshold, the threshold bars and everything after them move along the runway and the
    displaced stretch gets a transverse bar and arrows (`-displaced-threshold`). The displacement is the part of the
    runway a way tagged `runway=displaced_threshold` overlaps (or continues beyond a runway end), else
    `airfield.displaced_thresholds_m`: {"WAY ID": [at the way's first node, at its last node]};
  - on taxiways a yellow centre line (`airfield-taxiway-markings`) and, at every `aeroway=holding_position` node
    beside a runway, pattern A hold bars across the taxiway (`airfield-holding-positions`).

The game draws land cover as a raster baked into the leaf ground, so the surfaces follow the terrain and add no
draw calls. Values come from the area's configuration and use a local metric frame.

    "airfield": {"taxiway_width_m": 18, "apron_cover": "concrete", "markings": true,
                 "displaced_thresholds_m": {"10": [300, 0]}}
"""

import math
import re

from shapely import union_all
from shapely.affinity import affine_transform, translate
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import substring

from .geography_osm import _area_from_relation, _coordinates, _tags, area_extract_path, read_extract
from .osm_values import length_m

RUNWAY_COVER = {"asphalt": "asphalt", "concrete": "concrete", "paved": "asphalt"}
# Precedence in land-cover resolution, lower wins: paint over every surface, the runway over aprons drawn across it,
# aprons over the taxilanes mapped through them (taxiways outside aprons keep their own surface).
PRIORITY = {"marking": -3, "marking_yellow": -2, "runway": -1, "apron": 0, "taxiway": 1}

# Aiming point marking by landing distance available (Annex 14 5.2.5, Table 5-1; the standard gives a range for the
# length and the width, the upper-middle value of the range is taken). Rows from the longest down, each:
# (landing distance from m, first edge from the threshold m, length m, stripe width m, gap between the inner edges m).
# Paved runways under MARKING_MIN_LENGTH_M get designators only, so the table starts at that length.
MARKING_MIN_LENGTH_M = 1200.0
AIMING_POINT_TABLE = (
    (2400.0, 400.0, 60.0, 10.0, 18.0),
    (1200.0, 300.0, 45.0, 6.0, 18.0),
)
# Touchdown zone markings by landing distance (Annex 14 5.2.6, Figure 5-3): at 150 m spacing from the threshold, a
# group of rectangles on each side of the centre line, the group shrinking with the distance from the threshold. Rows:
# (landing distance from m, rectangles per side at each position from the threshold). The six-position sequence is the
# standard's; the shorter ones are Derived from it (the nearest positions keep the larger groups). Each rectangle is
# 22.5 x 1.8 m with 1.5 m between neighbours, the inner edge in line with the aiming point's. At 1.6 px/m that is
# 2.9 texels with gaps of 2.4, so the stripes stay separate in the leaf raster and no widening was needed.
TDZ_PAIRS = ((2400.0, (3, 3, 2, 2, 1, 1)), (1500.0, (3, 2, 2, 1)), (1200.0, (3, 2, 1)))
TDZ_SPACING_M, TDZ_LENGTH_M, TDZ_WIDTH_M, TDZ_BETWEEN_M = 150.0, 22.5, 1.8, 1.5
TDZ_KEEP_CLEAR_M = 50.0     # pairs on or within 50 m of the aiming point are left out (Annex 14 5.2.6.4)
THRESHOLD_FIRST_M, THRESHOLD_LENGTH_M = 6.0, 30.0
DESIGNATOR_GAP_M = 12.0     # from the end of the threshold bars to the designation (Annex 14 5.2.2.4)
CENTRE_LINE_GAP_M = 12.0    # from the end of the designation to the first centre line dash
# Designation characters (Annex 14 5.2.2, Figure 5-5, approximate): drawn at 9 m high for a runway 30 m wide or more,
# scaled down with the width to 0.6 (the strokes never under 0.8 m: the ground raster has 0.625 m texels).
NUMERAL_HEIGHT_M, NUMERAL_WIDTH_M, NUMERAL_STROKE_M, NUMERAL_GAP_M, LETTER_GAP_M = 9.0, 3.6, 1.0, 1.8, 3.0
NUMERAL_FULL_WIDTH_M, NUMERAL_MIN_SCALE = 30.0, 0.6
MAX_HEADING_ERROR_DEG = 45.0  # a ref further than this from the way's bearing (true vs magnetic) is not trusted
# Displaced threshold: a transverse bar at the threshold, arrows (shaft and 15 m head, 45 m in all) every 60 m along the
# displaced stretch, heads towards the threshold; the pattern is Derived from Annex 14 Figure 5-7, approximately.
DISPLACED_MIN_M = 3.0
ARROW_LENGTH_M, ARROW_HEAD_LENGTH_M, ARROW_PITCH_M, ARROW_SHAFT_M, ARROW_HEAD_M = 45.0, 15.0, 60.0, .9, 5.4
TRANSVERSE_BAR_M = 1.8
# Holding position, pattern A (Annex 14 5.2.10): two solid lines on the holding side, two dashed on the runway side.
# The standard's 0.15 m lines are widened to 0.3 m, for the 0.625 m texel of the ground raster (as the taxiway line).
HOLD_LINE_M, HOLD_DASH_M, HOLD_RUNWAY_RANGE_M = .3, 1.5, 400.0

def _line(element, nodes, to_metric):
    try:
        coords = _coordinates(element, nodes)
    except KeyError:
        return None
    if not coords or len(coords) < 2:
        return None
    return LineString([to_metric(x, y) for x, y in coords])


def _dashes(line, dash, gap, width, start=0.0, end=None):
    end = line.length if end is None else end
    pieces, s = [], start
    while s + dash <= end:
        pieces.append(substring(line, s, s + dash).buffer(width / 2, cap_style="flat"))
        s += dash + gap
    return pieces


def _offset_stripe(line, offset, width, start, end):
    # The distance is positive for either side: a negative one with "right" would land on the left again.
    side = line.parallel_offset(abs(offset), "left" if offset > 0 else "right")
    if side.is_empty or side.geom_type != "LineString":
        return []
    return [substring(side, start, min(end, side.length)).buffer(width / 2, cap_style="flat")]


def _threshold(line, width_m, at_start, shift=0.0):
    """Threshold bars: 8 + 8 stripes of 1.8 m at 1.8 m spacing, 30 m long, 6 m in from the threshold (Annex 14), which
    is the runway end moved `shift` m along the runway for a displaced threshold."""
    bars = []
    length = line.length
    first, last = THRESHOLD_FIRST_M + shift, THRESHOLD_FIRST_M + THRESHOLD_LENGTH_M + shift
    s0, s1 = (first, last) if at_start else (length - last, length - first)
    piece = substring(line, s0, s1)
    for k in range(8):
        for sign in (1, -1):
            off = sign * (3.0 + 1.8 * 2 * k + .9)
            if off * sign > width_m / 2 - 3:
                continue
            side = piece.parallel_offset(abs(off), "left" if sign > 0 else "right")
            if not side.is_empty and side.geom_type == "LineString":
                bars.append(side.buffer(.9, cap_style="flat"))
    return bars


def _unit(dx, dy):
    norm = math.hypot(dx, dy) or 1.0
    return dx / norm, dy / norm


def _tangent(line, s):
    """Unit direction of the line at distance s from its start."""
    a, b = line.interpolate(max(0.0, s - 2.0)), line.interpolate(min(line.length, s + 2.0))
    return _unit(b.x - a.x, b.y - a.y)


def _frame_transform(geometry, origin, along):
    """Local metres (u to the right of the direction of travel, v along it) onto the map, x east and y north."""
    right = (along[1], -along[0])
    return affine_transform(geometry, [right[0], along[0], right[1], along[1], origin[0], origin[1]])


def _angle_between(a, b):
    return abs((a - b + 180.0) % 360.0 - 180.0)


def _arc(cx, cy, rx, ry, start, end, steps=10):
    return [(cx + rx * math.cos(math.radians(start + (end - start) * i / steps)),
             cy + ry * math.sin(math.radians(start + (end - start) * i / steps))) for i in range(steps + 1)]


def _rotated(strokes):
    return [[(1 - x, 1 - y) for x, y in stroke] for stroke in strokes]


# Designation characters as centre-line strokes on a unit square (x to the right, y up). Derived: the shapes follow
# the Annex 14 character forms (Figure 5-5) approximately, in one built-in font; no font file is read.
_SIX = [_arc(.5, .72, .5, .28, 10, 180) + _arc(.5, .28, .5, .28, 180, 540)]
GLYPHS = {
    "0": [_arc(.5, .75, .5, .25, 0, 180) + _arc(.5, .25, .5, .25, 180, 360) + [(1, .75)]],
    "1": [[(.05, .76), (.62, 1), (.62, 0)]],
    "2": [_arc(.5, .74, .5, .26, 170, -10) + [(0, 0), (1, 0)]],
    "3": [_arc(.5, .75, .5, .25, 160, -90) + _arc(.5, .25, .5, .25, 90, -160)],
    "4": [[(.72, 0), (.72, 1), (0, .3), (1, .3)]],
    "5": [[(.92, 1), (.08, 1), (.05, .55)] + _arc(.5, .3, .5, .3, 140, -150)],
    "6": _SIX,
    "7": [[(0, 1), (1, 1), (.35, 0)]],
    "8": [_arc(.5, .76, .45, .24, 0, 360), _arc(.5, .27, .5, .27, 0, 360)],
    "9": _rotated(_SIX),
    "L": [[(0, 1), (0, 0), (1, 0)]],
    "C": [_arc(.5, .75, .5, .25, 35, 180) + _arc(.5, .25, .5, .25, 180, 325)],
    "R": [[(0, 0), (0, 1), (.5, 1)] + _arc(.5, .75, .5, .25, 90, -90) + [(0, .5)], [(.45, .5), (1, 0)]],
}


def _glyph(char, width, height, stroke):
    """One character as a polygon with its lower left corner at the origin, in metres."""
    ax, ay = width - stroke, height - stroke
    strokes = [LineString([(stroke / 2 + x * ax, stroke / 2 + y * ay) for x, y in points]) for points in GLYPHS[char]]
    shape = union_all([s.buffer(stroke / 2, cap_style="square", join_style="mitre", mitre_limit=2.0) for s in strokes])
    return shape.intersection(box(0, 0, width, height))                     # a mitred corner never leaves the box


def _numeral_scale(width_m):
    return min(1.0, max(NUMERAL_MIN_SCALE, width_m / NUMERAL_FULL_WIDTH_M))


def _designation(text, width_m, start):
    """Characters of a designator ("09L") in runway-local metres: u across the runway from its centre line, v away
    from the threshold, the letter first (nearer the threshold) and the number beyond it. Returns (polygon, top v)."""
    scale = _numeral_scale(width_m)
    height, char_w, gap = NUMERAL_HEIGHT_M * scale, NUMERAL_WIDTH_M * scale, NUMERAL_GAP_M * scale
    stroke = max(.8, NUMERAL_STROKE_M * scale)
    number, letter = text[:2], text[2:]
    pieces, v = [], start
    if letter:
        pieces.append(translate(_glyph(letter, char_w, height, stroke), -char_w / 2, v))
        v += height + LETTER_GAP_M * scale
    total = 2 * char_w + gap
    for i, char in enumerate(number):
        pieces.append(translate(_glyph(char, char_w, height, stroke), -total / 2 + i * (char_w + gap), v))
    return union_all(pieces), v + height


def _parse_designator(token):
    match = re.fullmatch(r"(\d{1,2})([LCR]?)", token.strip().upper())
    if not match or not 1 <= int(match.group(1)) <= 36:
        return None
    return int(match.group(1)), match.group(2)


def designators(ref, heading_start, heading_end):
    """("09L", "27R") for the runway ends (way start, way end) from a ref like "09L/27R" and the landing headings at
    those ends in degrees: each end takes the designator whose number x 10 is nearer its heading, so the order of
    the ref does not matter. None for a missing or single ref, or when no assignment is within 45 degrees."""
    parts = (ref or "").replace(";", "/").split("/")
    parsed = [_parse_designator(part) for part in parts]
    if len(parts) != 2 or None in parsed:
        return None
    first, second = parsed
    error = lambda d, heading: _angle_between(d[0] * 10.0, heading)
    if error(first, heading_start) + error(second, heading_end) > error(second, heading_start) + error(first, heading_end):
        first, second = second, first
    if max(error(first, heading_start), error(second, heading_end)) > MAX_HEADING_ERROR_DEG:
        return None
    return tuple(f"{n:02d}{letter}" for n, letter in (first, second))


def _table_row(rows, distance):
    return next((row for row in rows if distance >= row[0]), None)


def _rectangles(line, pieces, half_gap, width, runway_width, count=1, between=0.0, reference=None):
    """Stripes on both sides of the centre line: [(s from, s to)] along the line, `count` stripes per side `between`
    apart, the inner one `half_gap` from the line, or nearer when the `reference` stripe (default `width`) would pass
    2 m short of the runway edge. A stripe that would is left out."""
    limit = runway_width / 2 - 2.0
    inner = min(half_gap, limit - (reference or width))
    if inner < 1.5:
        return []
    out = []
    for s0, s1 in pieces:
        for sign in (1, -1):
            for i in range(count):
                start = inner + i * (width + between)
                if start + width <= limit + 1e-9:
                    out += _offset_stripe(line, sign * (start + width / 2), width, s0, s1)
    return out


def _displaced_marks(dline, width_m):
    """Transverse bar at the threshold (the end of `dline`, which runs from the runway end to the threshold) and
    arrows along the displaced stretch, heads towards the threshold."""
    length = dline.length
    mark = [substring(dline, max(0.0, length - TRANSVERSE_BAR_M), length).buffer((width_m - 3.0) / 2, cap_style="flat")]
    tip = length - THRESHOLD_FIRST_M
    while tip - ARROW_LENGTH_M >= THRESHOLD_FIRST_M - 1e-6:
        tail = tip - ARROW_LENGTH_M
        origin, along = dline.interpolate(tail), _tangent(dline, tail)
        shaft = ARROW_LENGTH_M - ARROW_HEAD_LENGTH_M
        local = [box(-ARROW_SHAFT_M / 2, 0, ARROW_SHAFT_M / 2, shaft),
                 Polygon([(-ARROW_HEAD_M / 2, shaft), (ARROW_HEAD_M / 2, shaft), (0, ARROW_LENGTH_M)])]
        mark.extend(_frame_transform(g, (origin.x, origin.y), along) for g in local)
        tip -= ARROW_PITCH_M
    return mark


def _paved(tags):
    return tags.get("surface") in (None, *RUNWAY_COVER)


def _displacements(runways, config):
    """({way id: [first end, last end]}, ids of displaced-threshold ways drawn over a runway) for the runway ways
    [(id, line, width, tags)]. Each end is None or {"shift": m, "line": from the runway end to the threshold, or from
    the far end of a way that continues the runway to its joint, "source": text}. A way tagged
    `runway=displaced_threshold` lying along a runway end moves that runway's threshold by its length (and merges into
    the runway); one that continues a runway from its end leaves the end where it is, as the runway way stops at the
    threshold, and only gets its arrows. `airfield.displaced_thresholds_m` replaces both."""
    ends = {key: [None, None] for key, *_ in runways}
    consumed = set()
    mains = [r for r in runways if r[3].get("runway") != "displaced_threshold"]
    for key, line, width, tags in runways:
        if tags.get("runway") != "displaced_threshold":
            continue
        pair = [Point(line.coords[0]), Point(line.coords[-1])]
        for mkey, main, mwidth, _ in mains:
            reach = mwidth / 2 + 2.0
            near = [main.distance(p) <= reach for p in pair]
            if all(near):
                lo, hi = sorted(main.project(p) for p in pair)
                if lo <= 5.0 and hi < main.length / 2:
                    ends[mkey][0] = dict(shift=hi, line=substring(main, 0, hi), source=f"way {key} (runway=displaced_threshold)")
                elif hi >= main.length - 5.0 and lo > main.length / 2:
                    ends[mkey][1] = dict(shift=main.length - lo, line=substring(main, lo, main.length).reverse(),
                                         source=f"way {key} (runway=displaced_threshold)")
                else:
                    continue
                consumed.add(key)
                break
            for index, joint in enumerate((Point(main.coords[0]), Point(main.coords[-1]))):
                for q, other in ((pair[0], pair[1]), (pair[1], pair[0])):
                    if q.distance(joint) <= 3.0 and main.distance(other) > reach:
                        pts = list(line.coords)
                        oriented = LineString(pts if q is pair[1] else pts[::-1])
                        ends[mkey][index] = dict(shift=0.0, line=oriented, source=f"way {key} (runway=displaced_threshold)")
    by_id = {r[0]: r for r in runways}
    for key, value in (config.get("displaced_thresholds_m") or {}).items():
        if key not in by_id:
            continue
        main = by_id[key][1]
        for index, metres in enumerate(value):
            if float(metres) >= DISPLACED_MIN_M and float(metres) < main.length / 2:
                piece = substring(main, 0, float(metres)) if index == 0 else substring(main, main.length - float(metres), main.length).reverse()
                ends[key][index] = dict(shift=float(metres), line=piece, source="airfield.displaced_thresholds_m")
            else:
                ends[key][index] = None
    return ends, consumed


def _holding_paint(holding, nodes, to_metric, taxiways, runway_polygons, runway_lines):
    """Pattern A hold bars across the taxiway at each runway holding position node: solid lines on the side away from
    the nearest runway, dashed lines on the runway side."""
    pieces, used = [], []
    for node, tags in sorted(holding.items()):
        if tags.get("aeroway") != "holding_position" or tags.get("holding_position:type", "runway") != "runway" or node not in nodes:
            continue
        point = Point(to_metric(*nodes[node]))
        taxi = min(((line.distance(point), key, line, width) for key, line, width in taxiways), default=None)
        run = min(((line.distance(point), line) for line in runway_lines), key=lambda r: r[0], default=None)
        if taxi is None or run is None or taxi[0] > taxi[3] / 2 + 1.0 or run[0] > HOLD_RUNWAY_RANGE_M:
            continue
        line, width = taxi[2], taxi[3]
        tangent = _tangent(line, line.project(point))
        target = run[1].interpolate(run[1].project(point))
        toward = tangent if (target.x - point.x) * tangent[0] + (target.y - point.y) * tangent[1] >= 0 else (-tangent[0], -tangent[1])
        half = width / 2 + 1.0
        bars = []
        for index in range(4):
            offset = (index - 1.5) * 2 * HOLD_LINE_M
            if index < 2:
                bars.append(box(-half, offset - HOLD_LINE_M / 2, half, offset + HOLD_LINE_M / 2))
            else:
                x = -half
                while x < half:
                    bars.append(box(x, offset - HOLD_LINE_M / 2, min(x + HOLD_DASH_M, half), offset + HOLD_LINE_M / 2))
                    x += 2 * HOLD_DASH_M
        local = union_all(bars)
        placed = _frame_transform(local, (point.x, point.y), toward)    # v runs towards the runway
        clip = line.buffer(width / 2, cap_style="round", join_style="round")
        if runway_polygons:
            clip = clip.difference(union_all(runway_polygons))
        piece = placed.intersection(clip)
        if not piece.is_empty:
            pieces.append(piece)
            used.append(node)
    return pieces, used


def holding_positions(context):
    """{node id: tags} of the area's `aeroway=holding_position` nodes, read from the OSM extract (the area document
    keeps no node tags)."""
    return {node.get("id"): _tags(node) for node in read_extract(area_extract_path(context)).findall("node")
            if any(t.get("k") == "aeroway" and t.get("v") == "holding_position" for t in node.findall("tag"))}


def airfield_surfaces(context, document, to_metric, holding=None):
    """[(feature id, properties, metric polygon, priority)] for the area's airfield; empty without `airfield`.
    `holding` is {node id: tags} for the area's `aeroway=holding_position` nodes (see holding_positions)."""
    config = context.config.get("airfield")
    if not config:
        return []
    nodes, ways, relations = document
    out, runway_shapes, taxiway_lines = [], [], []
    for key, way in sorted(ways.items()):
        tags = _tags(way)
        kind = tags.get("aeroway")
        if kind not in ("runway", "taxiway", "apron"):
            continue
        url = f"https://www.openstreetmap.org/way/{key}"
        if kind == "apron":
            try:
                coords = _coordinates(way, nodes)
            except KeyError:
                continue
            if not coords or coords[0] != coords[-1] or len(coords) < 4:
                continue
            poly = Polygon([to_metric(x, y) for x, y in coords])
            cover = RUNWAY_COVER.get(tags.get("surface"), config.get("apron_cover", "concrete"))
            out.append((f"airfield-way-{key}", dict(cover=cover, materialStatus="Observed" if tags.get("surface") else "Estimated",
                        geometryStatus="Observed", sourceTag="aeroway=apron", sourceUrl=url), poly, PRIORITY["apron"]))
            continue
        line = _line(way, nodes, to_metric)
        if line is None:
            continue
        width = length_m(tags.get("width"))
        wstatus = "Observed"
        if not width:
            width = float(config.get("taxiway_width_m", 18) if kind == "taxiway" else config.get("runway_width_m", 45))
            wstatus = "Estimated"
        cap = "flat" if kind == "runway" else "round"
        poly = line.buffer(width / 2, cap_style=cap, join_style="round")
        cover = RUNWAY_COVER.get(tags.get("surface"), "asphalt")
        out.append((f"airfield-way-{key}", dict(cover=cover, materialStatus="Observed" if tags.get("surface") else "Estimated",
                    geometryStatus=f"Derived (centre line buffered by {width:g} m, width {wstatus})", sourceTag=f"aeroway={kind}",
                    sourceUrl=url), poly, PRIORITY[kind]))
        (runway_shapes if kind == "runway" else taxiway_lines).append((key, line, width, tags) if kind == "runway" else (key, line, width))
    for key, relation in sorted(relations.items()):
        tags = _tags(relation)
        if tags.get("aeroway") != "apron" or tags.get("type") != "multipolygon":
            continue
        members = {m.get("ref") for m in relation.findall("member") if m.get("type") == "way"}
        rnodes, rways = nodes, ways
        if not members.issubset(ways):
            # Members outside the area's bounded extract: the whole relation, cached like land cover relations.
            from .geography_osm import OSM_API, _document
            path = context.fetch(f"osm-cover-relation-{key}.xml", f"{OSM_API}/relation/{key}/full")
            rnodes, rways, full = _document(path)
            relation = full[key]
        try:
            area = _area_from_relation(relation, rways, rnodes)
        except KeyError:
            area = None
        if area is None or area.is_empty:
            continue
        from shapely.ops import transform as _t
        poly = _t(lambda x, y, z=None: to_metric(x, y), area)
        cover = RUNWAY_COVER.get(tags.get("surface"), config.get("apron_cover", "concrete"))
        out.append((f"airfield-relation-{key}", dict(cover=cover, materialStatus="Observed" if tags.get("surface") else "Estimated",
                    geometryStatus="Observed", sourceTag="aeroway=apron", sourceUrl=f"https://www.openstreetmap.org/relation/{key}"),
                    poly, PRIORITY["apron"]))
    if config.get("markings"):
        status = "Derived (ICAO Annex 14 standard pattern on the mapped centre line)"

        def paint(suffix, rule, pieces, cover="marking", key=None, tag="aeroway=runway", url=None):
            pieces = [p for p in pieces if p is not None and not p.is_empty]
            if not pieces:
                return
            note = f"Derived ({rule})"
            out.append((f"airfield-way-{key}-{suffix}" if suffix else "airfield-" + key, dict(cover=cover, materialStatus=note,
                        geometryStatus=note, markingRule=rule, sourceTag=tag,
                        sourceUrl=url or f"https://www.openstreetmap.org/way/{key}"), union_all(pieces), PRIORITY[cover]))

        ends, consumed = _displacements(runway_shapes, config)
        out = [row for row in out if row[0] not in {f"airfield-way-{k}" for k in consumed}]
        for key, line, width, tags in runway_shapes:
            if tags.get("runway") == "displaced_threshold":
                continue                                  # a displaced stretch carries the arrows of its runway
            length, coords = line.length, list(line.coords)
            shifts = [e["shift"] if e else 0.0 for e in ends[key]]
            threshold = [shifts[0], length - shifts[1]]
            facing = [_unit(coords[1][0] - coords[0][0], coords[1][1] - coords[0][1]),
                      _unit(coords[-2][0] - coords[-1][0], coords[-2][1] - coords[-1][1])]
            headings = [math.degrees(math.atan2(d[0], d[1])) % 360.0 for d in facing]
            names = designators(tags.get("ref"), *headings)
            first = THRESHOLD_FIRST_M + THRESHOLD_LENGTH_M + DESIGNATOR_GAP_M
            designation, clear = [], [60.0, 60.0]
            if names:
                for end in (0, 1):
                    local, top = _designation(names[end], width, first)
                    at = line.interpolate(threshold[end])
                    designation.append(_frame_transform(local, (at.x, at.y), facing[end]))
                    clear[end] = max(60.0, top + CENTRE_LINE_GAP_M)
            white = _dashes(line, 30.0, 20.0, .9, start=threshold[0] + clear[0], end=threshold[1] - clear[1])
            white += _offset_stripe(line, width / 2 - 1.0, .9, 0, length) + _offset_stripe(line, -(width / 2 - 1.0), .9, 0, length)
            white += _threshold(line, width, True, shifts[0]) + _threshold(line, width, False, shifts[1])
            paint("markings", "ICAO Annex 14 centre line, side stripes and threshold bars", white, key=key)
            if names:
                paint("designators", f"ICAO Annex 14 5.2.2 runway designation from ref={tags.get('ref')}: {names[0]}/{names[1]}, "
                      f"{NUMERAL_HEIGHT_M * _numeral_scale(width):g} m characters", designation, key=key)
            middle = (threshold[0] + threshold[1]) / 2
            aiming, zones = [], []
            for end in (0, 1):
                landing = length - shifts[end]
                sign = 1 if end == 0 else -1
                row = _table_row(AIMING_POINT_TABLE, landing)
                if row is None or not _paved(tags) or landing < MARKING_MIN_LENGTH_M:
                    continue
                _, begin, size, stripe, gap = row

                def stripes(a, b, width_m, count=1, between=0.0, end=end, sign=sign):
                    """Stripes between a and b m past the threshold, none reaching past the middle of the runway."""
                    s0, s1 = sorted((threshold[end] + sign * a, threshold[end] + sign * b))
                    far = threshold[end] + sign * b
                    return [] if (far - middle) * sign > 0 else _rectangles(line, [(s0, s1)], gap / 2, width_m, width, count, between, stripe)

                aiming += stripes(begin, begin + size, stripe)
                for k, count in enumerate(_table_row(TDZ_PAIRS, landing)[1], 1):
                    a, b = k * TDZ_SPACING_M, k * TDZ_SPACING_M + TDZ_LENGTH_M
                    if a < begin + size + TDZ_KEEP_CLEAR_M and b > begin - TDZ_KEEP_CLEAR_M:
                        continue                      # on or beside the aiming point
                    zones += stripes(a, b, TDZ_WIDTH_M, count, TDZ_BETWEEN_M)
            paint("aiming-point", "ICAO Annex 14 5.2.5 aiming point, table by landing distance (AIMING_POINT_TABLE)", aiming, key=key)
            paint("touchdown-zone", "ICAO Annex 14 5.2.6 touchdown zone groups of stripes at 150 m (TDZ_PAIRS)", zones, key=key)
            displaced = []
            for info in ends[key]:
                if info:
                    displaced += _displaced_marks(info["line"], width)
                    if not info["shift"]:             # a way that continues the runway: it has no stripes of its own
                        dl = info["line"]
                        displaced += _offset_stripe(dl, width / 2 - 1.0, .9, 0, dl.length) + _offset_stripe(dl, -(width / 2 - 1.0), .9, 0, dl.length)
            sources = ", ".join(e["source"] for e in ends[key] if e)
            paint("displaced-threshold", f"ICAO Annex 14 5.2.4 displaced threshold bar and arrows from {sources}", displaced, key=key)
        yellow = [line.buffer(.3, cap_style="flat") for _, line, _ in taxiway_lines]
        if yellow:
            out.append(("airfield-taxiway-markings", dict(cover="marking_yellow", materialStatus=status, geometryStatus=status,
                        sourceTag="aeroway=taxiway", sourceUrl="https://www.openstreetmap.org/"), union_all(yellow), PRIORITY["marking_yellow"]))
        mains = [(k, ln, w, t) for k, ln, w, t in runway_shapes if t.get("runway") != "displaced_threshold"]
        bars, used = _holding_paint(holding or {}, nodes, to_metric, taxiway_lines,
                                    [ln.buffer(w / 2, cap_style="flat") for _, ln, w, _ in mains], [ln for _, ln, _, _ in mains])
        if bars:
            note = "Derived (ICAO Annex 14 5.2.10 runway holding position, pattern A, lines widened to 0.3 m)"
            out.append(("airfield-holding-positions", dict(cover="marking_yellow", materialStatus=note, geometryStatus=note,
                        markingRule="ICAO Annex 14 5.2.10 pattern A", holdingPositions=len(used),
                        sourceTag="aeroway=holding_position", sourceUrl="https://www.openstreetmap.org/"),
                        union_all(bars), PRIORITY["marking_yellow"]))
    return out
