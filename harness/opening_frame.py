# SPDX-License-Identifier: GPL-3.0-or-later
"""Shot composition for the opening sequence (harness/opening.py, scoring version 3): what a camera actually shows,
from rays cast through a grid of the frame, for a landscape and a phone-portrait viewport separately.

The world for the rays (all in city metres, x east, z south of the city origin, heights above sea level):
  ground   the base layer's 100 m terrain, refined with the leaf tiles' terrain lattices near each candidate
  city     every massing m1 building (the ghosts of the intro): a 25 m grid of building counts and roof tops

Per camera and aspect:
  city_share     share of the frame's rays that land on ground where m1 buildings stand (or on those buildings)
                 within GHOST_RADIUS of the eye, i.e. where the intro draws ghosts
  frame_share    the landmark with its own ground (hill foot to top) as a share of the frame height
  inside         the landmark's projected box lies inside the frame with MARGIN on every side
  visible        share of 14 points on the landmark (axis and sides) the eye sees past terrain, buildings and tree crowns
  behind_clear   share of rays over the landmark's upper silhouette that meet sky or far ground behind it rather
                 than a building within 1.5 km (the landmark stands out from what is behind it)
The search: 12 headings x 4 eye elevations x 3 distances x 3 horizontal placements (thirds); pitch puts the
landmark's middle at 64 % of the frame height from the top, leaving the upper frame to the city and the sky.
"""

import math
from pathlib import Path

import numpy as np

CELL = 25.0
GHOST_RADIUS = 3000.0  # the intro's massing radius (game/src/intro.js T.massingRadius)
CITY_SHARE_MIN = 1 / 3  # proposed: a third of the frame must be ghost city
FRAME_RANGE = (0.12, 0.45)
MARGIN = 0.05  # of the frame, on every side
VISIBLE_MIN = 0.8
BEHIND_BUILDING_MAX = 0.25
FOV_DEG = 42.0
ASPECTS = {"landscape": 1.6, "portrait": 420 / 746}
GRIDS = {"landscape": (14, 9), "portrait": (8, 14)}


class World:
    def __init__(self, base, massing_index, massing_dir):
        terrain = base["terrain"]
        self.x0, self.z0, x1, z1 = base["rect"]
        self.w = int(math.ceil((x1 - self.x0) / CELL))
        self.h = int(math.ceil((z1 - self.z0) / CELL))
        step = terrain["step_m"]
        coarse = (
            np.array(terrain["heights"], dtype=np.float32).reshape(terrain["rows"], terrain["columns"]) / 10
            + terrain["datum_m"]
        )
        xs = (self.x0 + (np.arange(self.w) + 0.5) * CELL - self.x0) / step
        zs = (self.z0 + (np.arange(self.h) + 0.5) * CELL - self.z0) / step
        ci = np.clip(np.round(xs).astype(int), 0, terrain["columns"] - 1)
        ri = np.clip(np.round(zs).astype(int), 0, terrain["rows"] - 1)
        self.ground = coarse[np.ix_(ri, ci)]
        self.count = np.zeros((self.h, self.w), dtype=np.int32)
        self.top = np.full((self.h, self.w), -1e9, dtype=np.float32)
        self.trees = np.full((self.h, self.w), -1e9, dtype=np.float32)  # crown tops: obstacles, not city
        datum = massing_index.get("datum_m", 0)
        for chunk in massing_index["chunks"]:
            entry = chunk.get("m1")
            if not entry:
                continue
            data = (Path(massing_dir) / entry["file"]).read_bytes()
            bx0, bz0, bx1, bz1 = chunk["bbox"]
            self._add(data, (bx0 + bx1) / 2, (bz0 + bz1) / 2, datum)
        self.patched = set()

    def _add(self, data, cx, cz, datum):
        import struct

        objects, vertices, _, rings = struct.unpack_from("<IIII", data, 16)
        rings_at = 32 + objects * 28
        verts_at = rings_at + 2 * rings
        verts_at += (4 - verts_at % 4) % 4
        v = np.frombuffer(data, dtype=np.int16, count=3 * vertices, offset=verts_at).reshape(-1, 3)
        v0 = 0
        for i in range(objects):
            o = 32 + i * 28
            vc = struct.unpack_from("<H", data, o)[0]
            base = struct.unpack_from("<h", data, o + 8)[0]
            pts = v[v0 : v0 + vc]
            v0 += vc
            if not vc:
                continue
            x = cx + pts[:, 0].mean() / 10
            z = cz + pts[:, 1].mean() / 10
            top = datum + (base + pts[:, 2].max()) / 10
            i_, j_ = int((x - self.x0) // CELL), int((z - self.z0) // CELL)
            if 0 <= i_ < self.w and 0 <= j_ < self.h:
                self.count[j_, i_] += 1
                self.top[j_, i_] = max(self.top[j_, i_], top)

    def patch(self, tiles, origin, lon, lat, radius=700):
        """Refine the ground near a candidate from its leaf tiles' lattices (the base grid smooths hills away)."""
        key = (round(lon, 4), round(lat, 4))
        if key in self.patched:
            return
        self.patched.add(key)
        cx, cy = origin.xy(lon, lat)
        cz = -cy
        n = int(radius // CELL)
        i0, j0 = int((cx - self.x0) // CELL), int((cz - self.z0) // CELL)
        for dj in range(-n, n + 1):
            for di in range(-n, n + 1):
                i, j = i0 + di, j0 + dj
                if not (0 <= i < self.w and 0 <= j < self.h):
                    continue
                x = self.x0 + (i + 0.5) * CELL
                z = self.z0 + (j + 0.5) * CELL
                g = tiles.ground(*origin.lonlat(x, -z))
                if g is not None:
                    self.ground[j, i] = g
        lon0, lat0 = origin.lonlat(cx - radius, cy + radius)
        for entry in tiles.near(lon, lat, radius):
            for f in tiles.data(entry).get("vegetation", []):
                c = (f.get("geometry") or {}).get("coordinates")
                if not c or not isinstance(c[0], (int, float)):
                    continue
                x, y = origin.xy(c[0], c[1])
                i, j = int((x - self.x0) // CELL), int((-y - self.z0) // CELL)
                if 0 <= i < self.w and 0 <= j < self.h:
                    top = self.ground[j, i] + ((f.get("properties") or {}).get("height_m") or 10)
                    self.trees[j, i] = max(self.trees[j, i], top)

    def sample(self, x, z):
        i = np.clip(((x - self.x0) // CELL).astype(int), 0, self.w - 1)
        j = np.clip(((z - self.z0) // CELL).astype(int), 0, self.h - 1)
        return self.ground[j, i], self.count[j, i], self.top[j, i], self.trees[j, i]


T_STEPS = np.concatenate([np.arange(5, 60, 5.0), 60 * 1.03 ** np.arange(0, 160)])
T_STEPS = T_STEPS[T_STEPS <= 6500]


def march(world, eye, dirs, t_steps=T_STEPS, skip=None):
    """First hit along each ray: (hit, t, built). `skip`: (x, z, radius) ignored for buildings (the landmark itself)."""
    n = dirs.shape[0]
    hit = np.zeros(n, bool)
    t_hit = np.full(n, np.inf)
    built = np.zeros(n, bool)
    for t in t_steps:
        live = ~hit
        if not live.any():
            break
        p = eye + dirs[live] * t
        g, c, top, tree = world.sample(p[:, 0], p[:, 2])
        building = (c > 0) & (p[:, 1] <= top)
        crown = p[:, 1] <= tree
        if skip is not None:
            away = np.hypot(p[:, 0] - skip[0], p[:, 2] - skip[1]) > skip[2]
            building &= away
            crown &= away
        h = (p[:, 1] <= g) | building | crown
        idx = np.nonzero(live)[0][h]
        hit[idx] = True
        t_hit[idx] = t
        built[idx] = (c[h] > 0) & ~(crown[h] & ~building[h] & (p[h, 1] > g[h]))
    return hit, t_hit, built


def basis(yaw, pitch):
    """Forward, right, up for a camera with compass yaw (radians, clockwise from north) and pitch (up positive)."""
    f = np.array([math.sin(yaw) * math.cos(pitch), math.sin(pitch), -math.cos(yaw) * math.cos(pitch)])
    r = np.array([math.cos(yaw), 0.0, math.sin(yaw)])
    u = np.cross(r, f)
    return f, r, u


def project(point, eye, f, r, u, tv, th):
    d = point - eye
    z = d @ f
    if z <= 1:
        return None
    return (d @ r) / z / th, (d @ u) / z / tv


def evaluate(world, lm, eye, yaw, pitch, aspect):
    tv = math.tan(math.radians(FOV_DEG / 2))
    th = tv * ASPECTS[aspect]
    f, r, u = basis(yaw, pitch)
    nx, ny = GRIDS[aspect]
    us = (np.arange(nx) + 0.5) / nx * 2 - 1
    vs = (np.arange(ny) + 0.5) / ny * 2 - 1
    uu, vv = np.meshgrid(us, vs)
    dirs = f + uu.reshape(-1, 1) * th * r + vv.reshape(-1, 1) * tv * u
    dirs /= np.linalg.norm(dirs, axis=1, keepdims=True)
    hit, t, built = march(world, eye, dirs)
    horiz = t * np.hypot(dirs[:, 0], dirs[:, 2])
    city = float((hit & built & (horiz <= GHOST_RADIUS)).mean())
    sky = float((~hit).mean())
    # The landmark's box.
    corners = []
    side = np.array([math.cos(yaw), 0, math.sin(yaw)])
    for y in (lm["low"], lm["top"]):
        for s in (-1, 1):
            corners.append(np.array([lm["x"], y, lm["z"]]) + s * lm["r"] * side)
    proj = [project(c, eye, f, r, u, tv, th) for c in corners]
    if any(p is None for p in proj):
        return None
    pu = [p[0] for p in proj]
    pv = [p[1] for p in proj]
    lim = 1 - 2 * MARGIN
    inside = min(pu) > -lim and max(pu) < lim and min(pv) > -lim and max(pv) < lim
    frame_share = (max(pv) - min(pv)) / 2
    # Visibility of 14 points on the landmark.
    pts = [
        np.array([lm["x"], lm["ground"] + k / 9 * (lm["top"] - lm["ground"]), lm["z"]]) for k in range(1, 11)
    ]
    pts += [
        np.array([lm["x"], lm["ground"] + 0.5 * (lm["top"] - lm["ground"]), lm["z"]])
        + s * 0.7 * lm["r"] * side
        for s in (-1, 1)
    ]
    pts += [
        np.array([lm["x"], lm["ground"] + 0.8 * (lm["top"] - lm["ground"]), lm["z"]])
        + s * 0.5 * lm["r"] * side
        for s in (-1, 1)
    ]
    vis = 0
    for p in pts:
        d = p - eye
        dist = np.linalg.norm(d)
        d = d / dist
        steps = T_STEPS[T_STEPS < dist - lm["r"] - 3]
        h, _, _ = march(world, eye, d[None, :], steps, skip=(lm["x"], lm["z"], lm["r"] + 8))
        vis += 0 if h[0] else 1
    visible = vis / len(pts)
    # Behind the upper silhouette.
    behind_building = 0
    ups = [
        np.array([lm["x"], lm["ground"] + k * (lm["top"] - lm["ground"]), lm["z"]])
        for k in (0.7, 0.8, 0.9, 0.97)
    ]
    for p in ups:
        d = p - eye
        dist = np.linalg.norm(d)
        d = d / dist
        steps = T_STEPS[(T_STEPS > dist + lm["r"] + 30) & (T_STEPS < dist + 1500)]
        h, _, b = march(world, eye, d[None, :], steps)
        behind_building += 1 if (h[0] and b[0]) else 0
    behind = behind_building / len(ups)
    return {
        "city_share": round(city, 3),
        "sky_share": round(sky, 3),
        "frame_share": round(frame_share, 3),
        "inside": bool(inside),
        "visible": round(visible, 3),
        "behind_building": round(behind, 3),
        "box": [round(min(pu), 3), round(min(pv), 3), round(max(pu), 3), round(max(pv), 3)],
    }


def reasons(e):
    out = []
    if e["city_share"] < CITY_SHARE_MIN:
        out.append(f"ghost city {e['city_share']:.2f} of the frame < {CITY_SHARE_MIN:.2f}")
    if not e["inside"]:
        out.append("landmark not inside the frame with a 5 % margin")
    if e["visible"] < VISIBLE_MIN:
        out.append(f"landmark {e['visible']:.2f} visible < {VISIBLE_MIN}")
    if e["behind_building"] > BEHIND_BUILDING_MAX:
        out.append("buildings behind its silhouette")
    if not FRAME_RANGE[0] <= e["frame_share"] <= FRAME_RANGE[1]:
        out.append(
            f"landmark {e['frame_share']:.2f} of the frame height, outside {FRAME_RANGE[0]}-{FRAME_RANGE[1]}"
        )
    return out


def quality(e):
    mid = sum(FRAME_RANGE) / 2
    return (
        0.35 * min(1, e["city_share"] / 0.5)
        + 0.25 * e["visible"]
        + 0.2 * (1 - e["behind_building"])
        + 0.2 * max(0, 1 - abs(e["frame_share"] - mid) / mid)
        - (0.6 if not e["inside"] else 0)
    )


def compose(world, lm, aspect):
    """Best camera for one aspect: (camera dict, evaluation, reasons)."""
    tv = math.tan(math.radians(FOV_DEG / 2))
    d0 = max(150.0, (lm["top"] - lm["low"]) / (2 * tv * 0.28))
    best = None
    for k in range(12):
        bearing = math.radians(30 * k)  # from the landmark towards the eye, clockwise from north
        for elev in (6, 14, 24, 36):
            for dist in (d0, 1.6 * d0, 2.6 * d0):
                ex = lm["x"] + math.sin(bearing) * dist
                ez = lm["z"] - math.cos(bearing) * dist
                eye_y = lm["top"] + dist * math.tan(math.radians(elev))
                g = world.sample(np.array([ex]), np.array([ez]))[0]
                if eye_y < g[0] + 25:
                    continue
                eye = np.array([ex, eye_y, ez])
                to = np.array([lm["x"], (lm["low"] + lm["top"]) / 2, lm["z"]]) - eye
                yaw0 = math.atan2(to[0], -to[2])
                pitch0 = math.atan2(to[1], math.hypot(to[0], to[2]))
                for place in (0.0, -0.35, 0.35):
                    th = tv * ASPECTS[aspect]
                    yaw = yaw0 - math.atan(place * th)  # the landmark lands at u = place
                    pitch = pitch0 + math.atan(0.28 * tv)  # and at v = -0.28 (64 % from the top)
                    e = evaluate(world, lm, eye, yaw, pitch, aspect)
                    if e is None:
                        continue
                    q = quality(e)
                    if best is None or q > best[0]:
                        best = (
                            q,
                            {
                                "eye_xz": [ex, ez],
                                "eye_y": eye_y,
                                "yaw": yaw,
                                "pitch": pitch,
                                "distance": dist,
                                "bearing_deg": round(math.degrees(bearing)),
                                "elevation_deg": elev,
                                "place": place,
                            },
                            e,
                        )
    if best is None:
        return None, None, ["no camera above the ground"]
    return best[1], best[2], reasons(best[2])


# The ripple sequence (?intro=2): a close-up of the landmark against sky, then one pull-back to the home view while
# a ring spreads from the landmark. The close-up is scored for the landmark, the end camera for the city.
CLOSE_RANGE = (0.45, 0.85)  # the landmark's own height as a share of the frame height in the close-up
SKY_MIN = 0.6  # share of rays over its upper silhouette that meet open sky within 3 km


def close_radius(lm):
    # The close-up frames the landmark's main body: the parts that reach 40 % of its height (body_r, from
    # opening.compose_row), so the low castle walls of the tower do not widen it but a cathedral's nave does.
    return lm.get("body_r") or min(lm["r"], 0.45 * (lm["top"] - lm["ground"]))


def evaluate_closeup(world, lm, eye, yaw, pitch, aspect):
    tv = math.tan(math.radians(FOV_DEG / 2))
    th = tv * ASPECTS[aspect]
    f, r, u = basis(yaw, pitch)
    side = np.array([math.cos(yaw), 0, math.sin(yaw)])
    rc = close_radius(lm)
    corners = [
        np.array([lm["x"], y, lm["z"]]) + s * rc * side for y in (lm["ground"], lm["top"]) for s in (-1, 1)
    ]
    proj = [project(c, eye, f, r, u, tv, th) for c in corners]
    if any(p is None for p in proj):
        return None
    pu = [p[0] for p in proj]
    pv = [p[1] for p in proj]
    lim = 1 - 2 * MARGIN
    inside = min(pu) > -lim and max(pu) < lim and min(pv) > -lim and max(pv) < lim
    # Framed by the larger of height and width: a wide building fills the frame across, not one wall up.
    share = max((max(pv) - min(pv)) / 2, (max(pu) - min(pu)) / 2)
    sky = 0
    ups = [
        np.array([lm["x"], lm["ground"] + k * (lm["top"] - lm["ground"]), lm["z"]]) + s * 0.4 * lm["r"] * side
        for k in (0.55, 0.7, 0.85, 1.0)
        for s in (-1, 1)
    ]
    for p in ups:
        d = p - eye
        dist = np.linalg.norm(d)
        d = d / dist
        steps = T_STEPS[(T_STEPS > dist + lm["r"] + 5) & (T_STEPS < dist + 3000)]
        h, _, _ = march(world, eye, d[None, :], steps)
        sky += 0 if h[0] else 1
    vis = 0
    pts = [
        np.array([lm["x"], lm["ground"] + k / 9 * (lm["top"] - lm["ground"]), lm["z"]]) for k in range(1, 11)
    ]
    for p in pts:
        d = p - eye
        dist = np.linalg.norm(d)
        d = d / dist
        steps = T_STEPS[T_STEPS < dist - lm["r"] - 3]
        h, _, _ = march(world, eye, d[None, :], steps, skip=(lm["x"], lm["z"], lm["r"] + 8))
        vis += 0 if h[0] else 1
    return {
        "frame_share": round(share, 3),
        "inside": bool(inside),
        "sky_behind": round(sky / len(ups), 3),
        "visible": round(vis / len(pts), 3),
    }


def closeup_reasons(e):
    out = []
    if not e["inside"]:
        out.append("close-up: landmark not whole in the frame")
    if not CLOSE_RANGE[0] <= e["frame_share"] <= CLOSE_RANGE[1]:
        out.append(
            f"close-up: landmark {e['frame_share']:.2f} of the frame height, outside {CLOSE_RANGE[0]}-{CLOSE_RANGE[1]}"
        )
    if e["sky_behind"] < SKY_MIN:
        out.append(f"close-up: sky behind {e['sky_behind']:.2f} < {SKY_MIN}")
    if e["visible"] < VISIBLE_MIN:
        out.append(f"close-up: landmark {e['visible']:.2f} visible")
    return out


def compose_closeup(world, lm, aspect, sun_bearing=None):
    """The close-up: the landmark's own height at about 65 % of the frame, the eye near its middle height (looking
    slightly up so sky stands behind it), 12 headings x 3 eye heights x 2 distances; the lit side preferred."""
    tv = math.tan(math.radians(FOV_DEG / 2))
    height = lm["top"] - lm["ground"]
    best = None
    # A wide body (wider than 0.8 x its height) is seen from a three-quarter angle: 45 degrees off its long axis, so
    # two façades read; a slender one from any of 12 headings.
    rc = close_radius(lm)
    wide = 2 * rc > 0.8 * height and lm.get("axis") is not None
    headings = (
        [lm["axis"] + math.radians(a) for a in (45, 135, 225, 315)]
        if wide
        else [math.radians(30 * k) for k in range(12)]
    )
    for bearing in headings:
        for frac in (0.25, 0.5, 0.8):
            for share in (0.62, 0.72):
                # Far enough that the height fills `share` of the frame and the body fits 80 % of its width.
                th = tv * ASPECTS[aspect]
                dist = max(25.0, height / (2 * tv * share), 2 * close_radius(lm) / (2 * th * 0.8))
                ex = lm["x"] + math.sin(bearing) * dist
                ez = lm["z"] - math.cos(bearing) * dist
                g = float(world.sample(np.array([ex]), np.array([ez]))[0][0])
                eye_y = max(lm["ground"] + frac * height, g + 6)
                eye = np.array([ex, eye_y, ez])
                to = np.array([lm["x"], lm["ground"] + 0.5 * height, lm["z"]]) - eye
                yaw = math.atan2(to[0], -to[2])
                pitch = math.atan2(to[1], math.hypot(to[0], to[2]))
                e = evaluate_closeup(world, lm, eye, yaw, pitch, aspect)
                if e is None:
                    continue
                lit = 0.5
                if sun_bearing is not None:
                    diff = abs((sun_bearing - math.degrees(bearing) + 180) % 360 - 180)
                    lit = 1.0 if diff < 70 else 0.6 if diff < 110 else 0.2
                e["lit_day"] = lit
                q = (
                    0.35 * e["sky_behind"]
                    + 0.25 * e["visible"]
                    + 0.2 * max(0, 1 - abs(e["frame_share"] - 0.65) / 0.3)
                    + 0.2 * lit
                    - (0.8 if not e["inside"] else 0)
                )
                if best is None or q > best[0]:
                    best = (
                        q,
                        {
                            "eye_xz": [ex, ez],
                            "eye_y": eye_y,
                            "yaw": yaw,
                            "pitch": pitch,
                            "distance": dist,
                            "bearing_deg": round(math.degrees(bearing)) % 360,
                            "three_quarter": wide,
                        },
                        e,
                    )
    if best is None:
        return None, None, ["close-up: no camera above the ground"]
    return best[1], best[2], closeup_reasons(best[2])


END_RADIUS = 4000.0  # the ripple's massing radius: the ring runs out to the home view's far edge
# The end camera is the game's home view (the experience block), which the harness does not choose: the city's own
# home view shows 0.27 (landscape) and 0.26 (portrait) of ghost city within 4 km, so a third cannot be met by any
# shot landing on it. Proposed for the end camera: a quarter.
END_CITY_MIN = 0.25


def evaluate_end(world, eye, yaw, pitch, aspect, radius=END_RADIUS):
    """City share of the end camera (the home view the pull-back lands on)."""
    tv = math.tan(math.radians(FOV_DEG / 2))
    th = tv * ASPECTS[aspect]
    f, r, u = basis(yaw, pitch)
    nx, ny = GRIDS[aspect]
    us = (np.arange(nx) + 0.5) / nx * 2 - 1
    vs = (np.arange(ny) + 0.5) / ny * 2 - 1
    uu, vv = np.meshgrid(us, vs)
    dirs = f + uu.reshape(-1, 1) * th * r + vv.reshape(-1, 1) * tv * u
    dirs /= np.linalg.norm(dirs, axis=1, keepdims=True)
    hit, t, built = march(world, eye, dirs)
    horiz = t * np.hypot(dirs[:, 0], dirs[:, 2])
    return round(float((hit & built & (horiz <= radius)).mean()), 3)
