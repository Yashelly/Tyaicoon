# SPDX-License-Identifier: GPL-3.0-or-later
"""Build and encode the massing chunks (docs/MUNICIPAL.md): M1, M2, landmarks, canopy, and a preview-only
layer of today's backdrop boxes for comparison."""

import gzip
import hashlib
import json
import math
import struct
from collections import Counter, defaultdict
from pathlib import Path

from shapely import constrained_delaunay_triangles, get_parts, make_valid, union_all
from shapely.geometry import Point, box
from shapely.geometry.polygon import orient

from .city_roofs import Frame as RoofFrame
from .city_roofs import rise_for, roof_mesh

FORMAT_VERSION = 1
LAYERS = {"m1": 1, "m2": 2, "landmarks": 3, "canopy": 4, "today": 9}
MAX_VERTICES = 60000
FACADE_RELIEF_M = 1.2  # balconies, plinths and roof fittings that D draws and M leaves out
TODAY_COLOR = (0xB5, 0xA4, 0x97)  # game/src/base-layer.js backdrop material
NO_LEAF = -32768
USE_CLASS = {
    "unknown": 0,
    "residential": 1,
    "office": 2,
    "retail": 3,
    "industrial": 4,
    "civic": 5,
    "other": 6,
}
USE_OF_KIND = {
    **dict.fromkeys(
        (
            "apartments",
            "house",
            "residential",
            "detached",
            "semidetached_house",
            "dormitory",
            "terrace",
            "bungalow",
            "cabin",
            "farm",
        ),
        "residential",
    ),
    **dict.fromkeys(("office", "commercial"), "office"),
    **dict.fromkeys(("retail", "supermarket", "kiosk", "shop"), "retail"),
    **dict.fromkeys(("industrial", "warehouse", "hangar", "manufacture", "factory"), "industrial"),
    **dict.fromkeys(
        (
            "school",
            "kindergarten",
            "university",
            "college",
            "hospital",
            "church",
            "cathedral",
            "chapel",
            "public",
            "government",
            "civic",
            "train_station",
            "transportation",
            "sports_hall",
            "stadium",
            "synagogue",
            "mosque",
            "museum",
            "theatre",
        ),
        "civic",
    ),
    **dict.fromkeys(
        (
            "garage",
            "garages",
            "shed",
            "service",
            "roof",
            "greenhouse",
            "carport",
            "hut",
            "outbuilding",
            "construction",
            "barn",
            "toilets",
        ),
        "other",
    ),
}


class Ground:
    """Bilinear sampler of the G terrain grid (decimetres above datum), or flat ground."""

    def __init__(self, bundle):
        self.datum = 0.0
        self.grid = None
        if not bundle:
            return
        bundle = Path(bundle)
        manifest = json.loads((bundle / "scene.json").read_text())
        if "base" not in manifest:
            return
        base = json.loads((bundle / manifest["base"]["file"]).read_text())
        from .base_layer import undelta_rows

        terrain = base["terrain"]
        self.columns, self.rows, self.step = terrain["columns"], terrain["rows"], terrain["step_m"]
        self.x0, self.z0 = base["rect"][0], base["rect"][1]
        self.grid = undelta_rows(terrain["heights"], self.columns)
        self.datum = terrain.get("datum_m") or 0.0
        self.source = dict(
            bundle=str(bundle), base=manifest["base"]["file"], sha256=manifest["base"]["sha256"]
        )

    def dm(self, x, z):
        if self.grid is None:
            return 0
        u = min(max((x - self.x0) / self.step, 0), self.columns - 1.001)
        v = min(max((z - self.z0) / self.step, 0), self.rows - 1.001)
        i, j = int(u), int(v)
        fu, fv = u - i, v - j
        g, c = self.grid, self.columns
        top = g[j * c + i] * (1 - fu) + g[j * c + i + 1] * fu
        bottom = g[(j + 1) * c + i] * (1 - fu) + g[(j + 1) * c + i + 1] * fu
        return top * (1 - fv) + bottom * fv


class Chunk:
    def __init__(self, column, row, size):
        self.column, self.row = column, row
        self.cx, self.cz = (column + 0.5) * size, (row + 0.5) * size
        self.objects, self.ids, self.extra = [], [], []
        self.error = 0.0

    def add(
        self,
        rings,
        vertices,
        faces,
        *,
        roof_class,
        importance,
        flags,
        base_dm,
        roof_rgb,
        wall_rgb,
        eave,
        identifier=None,
        extra=None,
        leaf=None,
        use=0,
        night=0,
    ):
        leaf = leaf or (NO_LEAF, NO_LEAF)
        self.objects.append(
            (
                rings,
                vertices,
                faces,
                roof_class,
                importance,
                flags,
                base_dm,
                roof_rgb,
                wall_rgb,
                eave,
                leaf,
                use,
                night,
            )
        )
        self.ids.append(identifier)
        self.extra.append(extra)

    def encode(self, layer):
        objects = self.objects
        rings = [len(r) for o in objects for r in o[0]]
        vertices = [v for o in objects for v in o[1]]
        faces = [f for o in objects for f in o[2]]
        out = bytearray(
            struct.pack(
                "<4sHBBiiIIII",
                b"VTMS",
                FORMAT_VERSION,
                LAYERS[layer],
                0,
                self.column,
                self.row,
                len(objects),
                len(vertices),
                len(faces),
                len(rings),
            )
        )
        for (
            rings_,
            vertices_,
            faces_,
            roof_class,
            importance,
            flags,
            base_dm,
            roof_rgb,
            wall_rgb,
            eave,
            leaf,
            use,
            night,
        ) in objects:
            out += struct.pack(
                "<HHBBBBh3B3BHhhBBI",
                len(vertices_),
                len(faces_),
                len(rings_),
                roof_class,
                importance,
                flags,
                base_dm,
                *roof_rgb,
                *wall_rgb,
                max(0, min(65535, round(eave * 10))),
                *leaf,
                night,
                use,
                0,
            )
        out += struct.pack(f"<{len(rings)}H", *rings)
        out += b"\0" * (-len(out) % 4)
        flat = []
        for x, z, y in vertices:
            flat += (round((x - self.cx) * 10), round((z - self.cz) * 10), round(y * 10))
        out += struct.pack(f"<{len(flat)}h", *flat)
        out += b"\0" * (-len(out) % 4)
        out += struct.pack(f"<{3 * len(faces)}H", *(i for f in faces for i in f))
        out += b"\0" * (-len(out) % 4)
        return bytes(out), len(vertices), len(faces)


def chunk_key(x, z, size):
    return math.floor(x / size), math.floor(z / size)


def polygon_parts(geometry):
    return [
        orient(p, sign=1.0)
        for p in get_parts(make_valid(geometry))
        if p.geom_type == "Polygon" and p.area > 1
    ]


def flat_mesh(polygon, top_of):
    """Rings and the top triangulation of a polygon, tops from top_of(x, z)."""
    polygon = orient(polygon, sign=1.0)
    rings = [list(polygon.exterior.coords)[:-1]] + [list(r.coords)[:-1] for r in polygon.interiors]
    key = lambda x, z: (round(x * 10), round(z * 10))
    order, vertices = {}, []
    for ring in rings:
        for x, z in ring:
            if key(x, z) not in order:
                order[key(x, z)] = len(vertices)
                vertices.append((x, z, top_of(x, z)))
    faces = []
    for triangle in get_parts(constrained_delaunay_triangles(polygon)):
        coords = list(triangle.exterior.coords)[:3]
        ids = []
        for x, z in coords:
            if key(x, z) not in order:
                order[key(x, z)] = len(vertices)
                vertices.append((x, z, top_of(x, z)))
            ids.append(order[key(x, z)])
        if len(set(ids)) == 3:
            faces.append(tuple(ids))
    return rings, vertices, faces


def sloped_mesh(polygon, top_of, run):
    """Rings and top triangulation of a canopy mass whose top rises from the edge over `run` metres:
    top_of(x, z, level) with level = min(1, distance to the edge / run)."""
    from shapely import maximum_inscribed_circle

    polygon = orient(polygon, sign=1.0)
    boundary = polygon.boundary
    radius = maximum_inscribed_circle(polygon, 0.5).length
    pieces, outer = [], polygon
    for distance in sorted({round(min(run, radius * 0.9), 2)} - {0}):
        inner = polygon.buffer(-distance, join_style="mitre")
        if inner.is_empty:
            break
        pieces.append(outer.difference(inner))
        outer = inner
    pieces.append(outer)
    level = lambda x, z: min(1.0, boundary.distance(Point(x, z)) / run)
    rings = [list(polygon.exterior.coords)[:-1]] + [list(r.coords)[:-1] for r in polygon.interiors]
    key = lambda x, z: (round(x * 10), round(z * 10))
    order, vertices = {}, []
    for ring in rings:
        for x, z in ring:
            if key(x, z) not in order:
                order[key(x, z)] = len(vertices)
                vertices.append((x, z, top_of(x, z, 0.0)))
    faces = []
    for piece in pieces:
        for part in get_parts(piece):
            if part.geom_type != "Polygon" or part.area < 0.5:
                continue
            for triangle in get_parts(constrained_delaunay_triangles(part)):
                ids = []
                for x, z in list(triangle.exterior.coords)[:3]:
                    if key(x, z) not in order:
                        order[key(x, z)] = len(vertices)
                        vertices.append((x, z, top_of(x, z, level(x, z))))
                    ids.append(order[key(x, z)])
                if len(set(ids)) == 3:
                    faces.append(tuple(ids))
    return rings, vertices, faces


def split_large(polygon, limit=MAX_VERTICES):
    """Quarter a polygon until each piece has fewer vertices and rings than the format's per-object counts."""
    count = len(polygon.exterior.coords) + sum(len(r.coords) for r in polygon.interiors)
    if count * 2 < limit and len(polygon.interiors) < 250:
        return [polygon]
    x0, z0, x1, z1 = polygon.bounds
    mx, mz = (x0 + x1) / 2, (z0 + z1) / 2
    out = []
    for quarter in (box(x0, z0, mx, mz), box(mx, z0, x1, mz), box(x0, mz, mx, z1), box(mx, mz, x1, z1)):
        for part in polygon_parts(polygon.intersection(quarter)):
            out.extend(split_large(part, limit))
    return out


def build_massing(context, s, args, rules):
    from .base_layer import backdrop_height
    from .city_massing import city_frame_of
    from .city_roofs import ROOF_CLASS

    size = rules["chunk_size_m"]
    tolerance = rules["simplify_m"]
    ground = Ground(getattr(args, "bundle", None))
    frame = city_frame_of(context.config)
    buildings, classes, importance, block_of = (
        s["_buildings"],
        s["_classes"],
        s["_importance"],
        s["_block_of"],
    )
    layers = {name: {} for name in LAYERS}

    def chunk(layer, key):
        if key not in layers[layer]:
            layers[layer][key] = Chunk(*key, size)
        return layers[layer][key]

    errors = defaultdict(float)
    m2_members = defaultdict(list)
    for index, record in enumerate(buildings):
        cls, weight = classes[index], importance[index]
        point = record["polygon"].representative_point()
        key = chunk_key(point.x, point.y, size)
        base = min(
            (ground.dm(x, z) for part in polygon_parts(record["polygon"]) for x, z in part.exterior.coords),
            default=0,
        )
        flags = (
            (1 if record["status"] == "Synthetic" else 0)
            | (2 if record["detail"] else 0)
            | (4 if record["recipe"] else 0)
            | (8 if weight["landmark"] else 0)
        )
        use = (record.get("props") or {}).get("activity", {}).get("use")
        use = use if use in USE_CLASS else USE_OF_KIND.get(record["kind"], "unknown")
        common = dict(
            roof_class=cls["roof_class"],
            importance=round(weight["score"] * 255),
            flags=flags,
            base_dm=round(base),
            roof_rgb=cls["roof_rgb"],
            wall_rgb=cls["wall_rgb"],
            identifier=record["id"],
            extra=record["height_class"],
            leaf=record["leaf"],
            use=USE_CLASS[use],
        )
        # A generic recipe's proxy (body and verticals) replaces the footprint at the building's top height.
        pieces = record.get("proxy") or [
            dict(polygon=record["polygon"], height=record["height"], roof=cls["roof"])
        ]
        for layer in ("m1", "landmarks") if weight["landmark"] else ("m1",):
            target = chunk(layer, key)
            for piece in pieces:
                own = (
                    dict(common, roof_class=ROOF_CLASS.get(piece["roof"], 0))
                    if record.get("proxy")
                    else common
                )
                for original in polygon_parts(piece["polygon"]):
                    simple = original.simplify(tolerance[layer], preserve_topology=True)
                    if simple.is_empty or simple.area < 1:
                        simple = original
                    for part in polygon_parts(simple):
                        rings, vertices, faces, eave = roof_mesh(
                            part, original, piece["roof"], piece["height"]
                        )
                        if len(vertices) > MAX_VERTICES or len(rings) > 255:
                            continue
                        target.add(rings, vertices, faces, eave=eave, **own)
                    errors[(layer, key)] = max(
                        errors[(layer, key)], simple.hausdorff_distance(original), FACADE_RELIEF_M
                    )
        # Today's backdrop box, for the preview comparison only.
        tags = record["tags"] or {}
        today_height = backdrop_height(tags) if not record["detail"] else record["height"]
        for part in polygon_parts(record["polygon"].simplify(0.65)):
            rings, vertices, faces = flat_mesh(part, lambda x, z: today_height)
            chunk("today", key).add(
                rings,
                vertices,
                faces,
                roof_class=0,
                importance=0,
                flags=0,
                base_dm=round(base),
                roof_rgb=TODAY_COLOR,
                wall_rgb=TODAY_COLOR,
                eave=today_height,
            )
        if not weight["landmark"]:
            m2_members[(key, block_of[index])].append(index)
    # M2: blocks per chunk and street cell.
    merge = rules["blocks"]["merge_m"]
    for (key, block), members in sorted(m2_members.items()):
        polygons = [buildings[i]["polygon"] for i in members]
        merged = union_all([p.buffer(merge, join_style="mitre") for p in polygons]).buffer(
            -merge, join_style="mitre"
        )
        merged = merged.simplify(tolerance["m2"], preserve_topology=True)
        weights, tops, roofs, walls = [], [], Counter(), Counter()
        for i in members:
            record, cls = buildings[i], classes[i]
            area = record["polygon"].area
            rise = (
                rise_for(cls["roof"], record["height"], RoofFrame(polygon_parts(record["polygon"])[0]))
                if polygon_parts(record["polygon"])
                else 0
            )
            weights.append(area)
            tops.append(record["height"] - rise / 2)
            roofs[cls["roof_rgb"]] += area
            walls[cls["wall_rgb"]] += area
        total = sum(weights) or 1
        height = sum(w * h for w, h in zip(weights, tops)) / total
        rms = math.sqrt(sum(w * (h - height) ** 2 for w, h in zip(weights, tops)) / total)
        source = union_all(polygons)
        target = chunk("m2", key)
        for part in polygon_parts(merged):
            for piece in split_large(part):
                base = min(ground.dm(x, z) for x, z in piece.exterior.coords)
                rings, vertices, faces = flat_mesh(piece, lambda x, z: height)
                target.add(
                    rings,
                    vertices,
                    faces,
                    roof_class=6,
                    importance=0,
                    flags=0,
                    base_dm=round(base),
                    roof_rgb=roofs.most_common(1)[0][0],
                    wall_rgb=walls.most_common(1)[0][0],
                    eave=height,
                    identifier=block,
                    extra=len(members),
                )
        errors[("m2", key)] = max(
            errors[("m2", key)], merged.hausdorff_distance(source) if not merged.is_empty else 0, rms
        )
    # Canopy: woods and clustered tree crowns, clipped to chunks.
    canopy = rules["canopy"]
    crowns = canopy["trees"]
    radius = crowns["crown_radius_m"]
    clusters = (
        [
            p
            for p in get_parts(union_all([Point(x, z).buffer(radius, 8) for x, z in s["_trees"]]))
            if p.area >= crowns["min_cluster"] * math.pi * radius * radius * 0.6
        ]
        if s["_trees"]
        else []
    )
    sources = [(geometry, canopy["woods"]) for geometry in s["_woods"]] + [(c, crowns) for c in clusters]
    by_chunk = defaultdict(list)
    for geometry, spec in sources:
        x0, z0, x1, z1 = geometry.bounds
        for column in range(math.floor(x0 / size), math.floor(x1 / size) + 1):
            for row in range(math.floor(z0 / size), math.floor(z1 / size) + 1):
                by_chunk[(column, row, spec["height_m"], spec["color"])].append(geometry)
    for (column, row, height, color), geometries in sorted(by_chunk.items()):
        square = box(column * size, row * size, (column + 1) * size, (row + 1) * size)
        merged = union_all([g.intersection(square) for g in geometries]).simplify(
            tolerance["canopy"], preserve_topology=True
        )
        rgb = tuple(int(color[i : i + 2], 16) for i in (1, 3, 5))
        target = chunk("canopy", (column, row))
        for part in polygon_parts(merged):
            for piece in split_large(part):
                base = min(ground.dm(x, z) for x, z in piece.exterior.coords)
                top = lambda x, z, level, b=base: (ground.dm(x, z) - b) / 10 + max(0.8, height * level)
                rings, vertices, faces = sloped_mesh(piece, top, canopy["edge_run_m"])
                target.add(
                    rings,
                    vertices,
                    faces,
                    roof_class=0,
                    importance=0,
                    flags=0,
                    base_dm=round(base),
                    roof_rgb=rgb,
                    wall_rgb=rgb,
                    eave=height,
                )
        errors[("canopy", (column, row))] = max(
            errors[("canopy", (column, row))], tolerance["canopy"] + radius
        )
    # Encode.
    files, chunks, totals = {}, {}, {}
    for layer, by_key in layers.items():
        total = dict(files=0, bytes=0, gzip_bytes=0, objects=0, vertices=0, triangles=0)
        for key, target in sorted(by_key.items()):
            if not target.objects:
                continue
            data, vertices, triangles = target.encode(layer)
            prefix = "preview-today" if layer == "today" else f"massing-{layer}"
            name = f"{prefix}-{key[0]}-{key[1]}-{hashlib.sha256(data).hexdigest()[:16]}.bin"
            files[name] = data
            packed = len(gzip.compress(data, 9, mtime=0))
            entry = dict(
                file=name,
                sha256=hashlib.sha256(data).hexdigest(),
                bytes=len(data),
                gzip_bytes=packed,
                objects=len(target.objects),
                vertices=vertices,
                triangles=triangles,
                geometric_error_m=round(errors.get((layer, key), 0.0), 2),
            )
            row = chunks.setdefault(
                key,
                dict(
                    key=f"{key[0]},{key[1]}",
                    column=key[0],
                    row=key[1],
                    bbox=[key[0] * size, key[1] * size, (key[0] + 1) * size, (key[1] + 1) * size],
                ),
            )
            row["preview_today" if layer == "today" else layer] = entry
            if layer == "m1":
                props = json.dumps(
                    dict(ids=target.ids, height_class=target.extra), ensure_ascii=False, separators=(",", ":")
                ).encode()
                props_name = f"massing-props-{key[0]}-{key[1]}-{hashlib.sha256(props).hexdigest()[:16]}.json"
                files[props_name] = props
                row["props"] = dict(file=props_name, bytes=len(props))
            for field in ("bytes", "gzip_bytes", "objects", "vertices", "triangles"):
                total[field] += entry[field]
            total["files"] += 1
        totals[layer] = total
    index = dict(
        version=FORMAT_VERSION,
        kind="city-massing",
        origin=[frame.lon0, frame.lat0],
        chunk_size_m=size,
        datum_m=ground.datum,
        buildings=len(buildings),
        chunks=[chunks[k] for k in sorted(chunks)],
        totals={k: v for k, v in totals.items() if k != "today"},
        preview_today=totals.get("today"),
        ground=getattr(ground, "source", None),
        leaf_size_m=frame.size,
        importance_threshold=round(rules["importance"]["landmark_threshold"] * 255),
        use_classes=USE_CLASS,
        layers={
            "m1": dict(
                chunk_size_m=size,
                content="every building, outline simplified %g m, proxy roof" % tolerance["m1"],
            ),
            "m2": dict(
                chunk_size_m=size,
                content="blocks per street cell and chunk, outline simplified %g m, landmarks left out"
                % tolerance["m2"],
            ),
            "landmarks": dict(
                chunk_size_m=size,
                content="importance >= threshold, outline simplified %g m, proxy roof"
                % tolerance["landmarks"],
            ),
            "canopy": dict(
                chunk_size_m=size,
                content="woods and clustered tree crowns, outline simplified %g m" % tolerance["canopy"],
            ),
        },
        attributes=dict(
            observed="building outlines, mapped height, levels, roof shape and colours (OpenStreetMap); register storeys "
            "(optional building register); woods and trees (OpenStreetMap)",
            derived="heights from storeys (3.2 m per storey); block outlines and heights; importance; proxy roofs from "
            "the detail roof rule; buildings of detailed scenes keep their scene's height, roof and colours",
            estimated="canopy heights (%s m woods, %s m trees)"
            % (canopy["woods"]["height_m"], crowns["height_m"]),
            synthetic="heights from the footprint-area rule where no height or storeys exist (flag bit 0); district "
            "context, family and palette colours where nothing is mapped",
        ),
    )
    return files, index


RECORD = struct.Struct("<HHBBBBh3B3BHhhBBI")


def decode(data):
    """Read a .bin chunk back (inspection and tests): header and object dicts with their rings, vertices, triangles."""
    magic, version, layer, _, column, row, n, nv, nt, nr = struct.unpack_from("<4sHBBiiIIII", data)
    if magic != b"VTMS":
        raise ValueError("Not a massing chunk")
    offset, objects = 32, []
    for _ in range(n):
        (
            vc,
            tc,
            rc,
            roof_class,
            importance,
            flags,
            base,
            r0,
            r1,
            r2,
            w0,
            w1,
            w2,
            eave,
            lc,
            lr,
            night,
            use,
            _reserved,
        ) = RECORD.unpack_from(data, offset)
        objects.append(
            dict(
                vertices=vc,
                triangles=tc,
                rings=rc,
                roof_class=roof_class,
                importance=importance,
                flags=flags,
                base_m=base / 10,
                roof=(r0, r1, r2),
                wall=(w0, w1, w2),
                eave_m=eave / 10,
                leaf=(lc, lr),
                night=night,
                use=use,
            )
        )
        offset += RECORD.size
    rings = struct.unpack_from(f"<{nr}H", data, offset)
    offset += 2 * nr + (-(offset + 2 * nr) % 4)
    vertices = struct.unpack_from(f"<{3 * nv}h", data, offset)
    offset += 6 * nv + (-(offset + 6 * nv) % 4)
    triangles = struct.unpack_from(f"<{3 * nt}H", data, offset)
    return dict(
        version=version,
        layer=layer,
        column=column,
        row=row,
        objects=objects,
        rings=rings,
        vertices=vertices,
        triangles=triangles,
    )


def dump_command(args):
    """`./city municipal massing-dump <chunk.bin>`: print the header, layer totals and the first objects."""
    chunk = decode(Path(args.file).read_bytes())
    name = {v: k for k, v in LAYERS.items()}[chunk["layer"]]
    print(
        f"{args.file}: format {chunk['version']}, layer {name}, chunk {chunk['column']},{chunk['row']}: "
        f"{len(chunk['objects'])} objects, {len(chunk['vertices']) // 3} vertices, {len(chunk['triangles']) // 3} "
        f"triangles, {len(chunk['rings'])} rings"
    )
    for item in chunk["objects"][: args.objects]:
        print(json.dumps(item))
