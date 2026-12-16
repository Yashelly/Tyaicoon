# SPDX-License-Identifier: GPL-3.0-or-later
"""Compile reviewed public art geometry into its owning atlas detail."""

import json
import math
from collections import defaultdict
from pathlib import Path

from shapely import constrained_delaunay_triangles, get_parts, union_all
from shapely.geometry import LineString, Point, Polygon, box
from shapely.geometry.polygon import orient

from .architecture import Model
from .scene_tiles import Frame, terrain_weld_sampler


from .visible_settings import catalog

DEFAULT_CONFIG = catalog("monuments")


def _panel_openings(length, count, figures_per_panel):
    """Draw varied linked silhouettes with separate legs in wall station/elevation coordinates."""
    margin = .34
    spacing = (length - 2 * margin) / count
    holes = []
    arm_centres = []
    for index in range(count):
        station = margin + (index + .5) * spacing
        variation = ((index * 17) % 11) / 10
        height = 1.65 + .66 * variation
        arm_height = .76 + .31 * variation
        breadth = .88 + .24 * (((index * 7) % 13) / 12)
        tilt = .10 * math.sin(index * 2.47)
        # Clockwise from the crown: head, neck, shoulder, two boots, opposite shoulder.
        points = [(-.06, 1), (.05, 1), (.13, .96), (.16, .90), (.12, .82),
                  (.21, .78), (.29, .72), (.32, .52), (.28, .42), (.24, .12),
                  (.19, .035), (.09, .04), (.035, .12), (.015, .27), (-.055, .29),
                  (-.075, .13), (-.11, .04), (-.21, .035), (-.26, .12),
                  (-.27, .38), (-.32, .54), (-.29, .72), (-.22, .78),
                  (-.12, .82), (-.15, .90), (-.12, .97)]
        holes.append(Polygon([(station + breadth * x + tilt * (y - .45), .22 + height * y)
                              for x, y in points]))
        arm_centres.append((station, arm_height))
        if index % figures_per_panel:
            a, ah = arm_centres[-2]
            b, bh = arm_centres[-1]
            mid = (a + b) / 2
            dip = min(ah, bh) - .18
            holes.append(Polygon([(a, ah + .39), (mid - .13, dip + .36), (mid + .13, dip + .36),
                                  (b, bh + .39), (b, bh - .13), (mid + .10, dip - .08),
                                  (mid - .10, dip - .08), (a, ah - .13)]))
    return union_all(holes)


def _mesh_parts(model, faces):
    for color, triangles in faces.items():
        vertices, ids, indices = [], {}, []
        for triangle in triangles:
            face = []
            for point in triangle:
                point = tuple(round(v, 4) for v in point)
                if point not in ids:
                    ids[point] = len(vertices)
                    vertices.append(point)
                face.append(ids[point])
            if len(set(face)) == 3:
                indices.append(face)
        if indices:
            model.mesh(vertices, indices, color)


def _wall_axis(spec):
    # The source way goes round a narrow footprint. Average paired vertices on opposite faces.
    first, second = spec["footprint_edges"]
    return [((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) for a, b in zip(first, second, strict=True)]


def _wall(model, spec, centreline, frame, sample):
    points = [frame.project(*p) for p in centreline]
    levels = [sample(*p) - sample(frame.lon0, frame.lat0) for p in centreline]
    distance, directions = [0.0], []
    for (x1, z1), (x2, z2) in zip(points, points[1:]):
        span = math.hypot(x2 - x1, z2 - z1)
        directions.append(((x2 - x1) / span, (z2 - z1) / span))
        distance.append(distance[-1] + span)
    offsets = []
    for a, b in zip([directions[0], *directions], [*directions, directions[-1]]):
        scale = 1 + a[0] * b[0] + a[1] * b[1]
        offsets.append((-(a[1] + b[1]) / scale, (a[0] + b[0]) / scale))

    length = distance[-1]
    bands = spec["bands"]
    height = spec["height_m"]
    half_width = spec["thickness_m"] / 2
    bottom = -.20
    opening = _panel_openings(length, spec["figures"], spec["figures_per_panel"])
    solid = box(0, bottom, length, height).difference(opening)
    faces = defaultdict(list)
    for index, (start, end) in enumerate(zip(distance, distance[1:])):
        x1, z1 = points[index]
        x2, z2 = points[index + 1]
        nx1, nz1 = offsets[index]
        nx2, nz2 = offsets[index + 1]
        y1, y2 = levels[index:index + 2]
        section = box(start, bottom, end, height)

        def at(point, side):
            u, h = point
            a = (u - start) / (end - start)
            b = 1 - a
            return (b * (x1 + side * nx1) + a * (x2 + side * nx2), h + b * y1 + a * y2,
                    b * (z1 + side * nz1) + a * (z2 + side * nz2))

        def dress(surface, color, side):
            for piece in get_parts(surface):
                if piece.geom_type != "Polygon":
                    continue
                for tri in constrained_delaunay_triangles(piece).geoms:
                    coords = list(orient(tri).exterior.coords)[:3]
                    faces[color].append([at(p, side) for p in (coords if side > 0 else coords[::-1])])

        exposure = solid.intersection(section)
        for band in bands:
            low, high = band["range_m"]
            masonry = exposure.intersection(box(start, low, end, high))
            for side in (-half_width, half_width):
                dress(masonry, band["color"], side)

        # A sparse staggered sample of brick faces gives the colored blocks texture at close range.
        # The named inscriptions are not represented. Clip brick accents at the profile and each bend.
        for row in range(math.ceil(height / .095)):
            h = .07 + row * .095
            band = next((b for b in bands if b["range_m"][0] <= h + .035 < b["range_m"][1]), None)
            if band is None:
                continue
            for col in range(math.floor(start / .29) - 1, math.ceil(end / .29)):
                code = (col * 2971 + row * 1933 + col * row * 229) % 101
                if code > 9:
                    continue
                u = (col + .5 * (row % 2)) * .29
                accent = exposure.intersection(box(u, h, u + .27, h + .072))
                for side in (-half_width - .002, half_width + .002):
                    dress(accent, band["accents"][code % len(band["accents"])], side)

        def reveal(a, b, color):
            corners = [at(a, half_width), at(a, -half_width), at(b, -half_width), at(b, half_width)]
            faces[color].extend(([corners[0], corners[1], corners[2]], [corners[0], corners[2], corners[3]]))

        # Intersect authentic boundary edges with the section. Bend cuts never become walls.
        for piece in get_parts(solid):
            piece = orient(piece)
            for ring_index, ring in enumerate((piece.exterior, *piece.interiors)):
                coords = list(ring.coords)
                for a, b in zip(coords, coords[1:]):
                    edge = LineString([a, b])
                    finish = spec["cap"] if a[1] >= height and b[1] >= height else (
                        spec["edge"] if ring_index == 0 else spec["reveal"])
                    for part in get_parts(edge.intersection(section)):
                        if part.geom_type == "LineString" and part.length > .0001:
                            endpoints = list(part.coords)
                            endpoints.sort(key=lambda p: edge.project(Point(p)))
                            reveal(endpoints[0], endpoints[-1], finish)
    _mesh_parts(model, faces)
    return {"mapped_length_m": round(length, 2), "cutout_panels": spec["figures"] // spec["figures_per_panel"]}


def _pipe(model, spec, frame, sample):
    bearing = math.radians(spec["direction_from_river_deg"])
    dx, dz = math.sin(bearing), -math.cos(bearing)
    start = spec["lower_foot_station_m"]
    profile = [list(p) for p in spec["section_m"]]
    lower, upper = [frame.unproject(dx * (start + u), dz * (start + u)) for u, _ in (profile[0], profile[-1])]
    origin_y = sample(frame.lon0, frame.lat0)
    lower_y = sample(*lower) - origin_y
    upper_y = sample(*upper) - origin_y
    for point in profile:
        point[1] += lower_y
    profile[0][1] = lower_y - .25
    profile[-1][1] = upper_y - .25

    def angles(a, b):
        u, y = b[0] - a[0], b[1] - a[1]
        norm = math.hypot(u, y)
        return (u / norm, y / norm)

    slopes = [angles(a, b) for a, b in zip(profile, profile[1:])]
    tangents = [(a[0] + b[0], a[1] + b[1]) for a, b in zip([slopes[0], *slopes], [*slopes, slopes[-1]])]
    faces = defaultdict(list)
    sides = 16
    radius = spec["diameter_m"] / 2

    def ring(index, radius, shift=0):
        u, y = profile[index]
        du, dy = tangents[index]
        length = math.hypot(du, dy)
        du, dy = du / length, dy / length
        vertices = []
        for i in range(sides):
            angle = i * math.tau / sides
            transverse = radius * math.cos(angle)
            normal = radius * math.sin(angle)
            along = start + u - dy * normal + du * shift
            vertices.append((dx * along - dz * transverse, y + du * normal + dy * shift,
                             dz * along + dx * transverse))
        return vertices

    def connect(first, second, colors, section=0):
        for i in range(sides):
            j = (i + 1) % sides
            color = colors[((i // 3) * 7 + section * 3) % len(colors)]
            faces[color].extend(([first[i], second[i], second[j]], [first[i], second[j], first[j]]))

    for i in range(len(profile) - 1):
        connect(ring(i, radius), ring(i + 1, radius), spec["rust"], i)
    for i in range(1, len(profile) - 1):
        rings = [ring(i, radius, -.062), ring(i, radius + .053, -.046),
                 ring(i, radius + .053, .046), ring(i, radius, .062)]
        for a, b in zip(rings, rings[1:]):
            connect(a, b, [spec["joint"]])
    _mesh_parts(model, faces)
    return {"support_locations": [list(lower), list(upper)], "support_elevations_m": [lower_y + origin_y, upper_y + origin_y]}


def apply(scene, config_path=None, window=None):
    """Mutate one owned detail, replacing an older model and preset for the same object."""
    catalog = json.loads(Path(config_path or DEFAULT_CONFIG).read_text())
    applied = []
    for spec in catalog:
        if window is not None and window != spec["window"]:
            continue
        geography = scene["geography"]["features"]
        feature = next((f for f in geography if f["id"] == spec["target"]), None)
        if spec["recipe"] == "pierced_wall":
            axis = _wall_axis(spec)
            line = LineString(axis)
            if not box(*scene["bbox"]).covers(line):
                continue
            frame = Frame(line.centroid.coords[0])
            local = LineString([frame.project(*point) for point in axis])
            origin = list(frame.unproject(*local.interpolate(.5, normalized=True).coords[0]))
        else:
            if feature is None:
                continue
            origin = feature["geometry"]["coordinates"]

        frame = Frame(origin)
        sample = terrain_weld_sampler(scene["terrain"], scene.get("terrain_detail_height"), frame)
        model = Model()
        if spec["recipe"] == "pierced_wall":
            measurements = _wall(model, spec, axis, frame, sample)
        else:
            measurements = _pipe(model, spec, frame, sample)
        if feature is None:
            geography.append(dict(type="Feature", id=spec["target"],
                                  geometry=dict(type="Point", coordinates=origin), properties=spec["geography"]))
        detail = dict(target=spec["target"], name=spec["name"], origin=origin, parts=model.parts,
                      ground_anchor=dict(location=origin, offset_m=0), evidence=spec["estimated"],
                      sources=spec["sources"], monument=dict(observed=spec["observed"], reviewed=spec["reviewed"],
                                                            **measurements))
        view = dict(id=spec["id"], name=spec["name"], lon=origin[0], lat=origin[1], camera=spec["camera"])
        for name, key, item in (("architecture", "target", detail), ("monument_views", "id", view)):
            records = scene.setdefault(name, [])
            records[:] = [record for record in records if record[key] != item[key]] + [item]
        applied.append(detail)
    return applied
