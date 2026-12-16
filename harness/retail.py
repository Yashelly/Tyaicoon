# SPDX-License-Identifier: GPL-3.0-or-later
"""Compile the city's retail profile into store models and verified signs.

The profile (e.g. profile.json) keeps, per chain, the colours and sign arrangements read from dated
exteriors (`chains`, with `formats` for different store sizes), and per site the host, the area, the anchors on the
host outline and the dimensions measured or estimated for that store (`sites`), plus ground-floor signs on hosts
whose own facade stays (`signs`). A value written "@name" takes the chain's colour or format value `name`, so a
chain's look lives in one place and a site records only its exceptions. Nothing is fetched at build or run time.

    python -m harness.retail profile.json            # writes the sites' architecture file
    python -m harness.retail profile.json --check    # fails if the written file is stale

The architecture file it writes (`architecture_file` in the profile) is imported by the areas holding the hosts;
retail_signs() expands the same palette for downstream lettering.
"""

import json
import math
import sys
from pathlib import Path


def _palette(profile, chain, fmt=None):
    entry = profile["chains"][chain]
    palette = dict(entry.get("colors", {}))
    if fmt:
        palette.update(entry.get("formats", {})[fmt].get("values", {}))
    return palette


def _resolve(value, palette, where):
    if isinstance(value, str) and value.startswith("@"):
        if value[1:] not in palette:
            raise ValueError(f"{where}: unknown profile value {value}")
        return palette[value[1:]]
    if isinstance(value, list):
        return [_resolve(v, palette, where) for v in value]
    if isinstance(value, dict):
        return {k: _resolve(v, palette, where) for k, v in value.items()}
    return value


def _wall_length(a, b):
    """Metres between two lon/lat anchors: WGS84 degree lengths at their mean latitude (millimetres over a wall)."""
    phi = math.radians((a[1] + b[1]) / 2)
    per_lat = 111132.954 - 559.822 * math.cos(2 * phi) + 1.175 * math.cos(4 * phi)
    per_lon = 111412.84 * math.cos(phi) - 93.5 * math.cos(3 * phi) + 0.118 * math.cos(5 * phi)
    return math.hypot((b[0] - a[0]) * per_lon, (b[1] - a[1]) * per_lat)


def front_problems(site):
    """Front items that leave their wall: every `s` must lie on the wall from edge[0] to edge[1]."""
    problems = []
    for front in site["params"].get("fronts", []):
        length = _wall_length(*(site["anchors"][n] for n in front["edge"]))
        for item in front["items"]:
            lo, hi = (item["s"], item["s"]) if isinstance(item["s"], (int, float)) else item["s"]
            if lo < -0.05 or hi > length + 0.05:
                problems.append(f"{site['name']}: {item['kind']} at s={item['s']} on a {length:.2f} m wall {front['edge']}")
    return problems


def architecture(profile):
    """One retail_store model per site, values resolved from the chain and its format."""
    problems = [p for site in profile["sites"] for p in front_problems(site)]
    if problems:
        raise ValueError("front items off their walls:\n  " + "\n  ".join(problems))
    out = []
    for site in profile["sites"]:
        palette = _palette(profile, site["chain"], site.get("format"))
        out.append(
            dict(
                recipe="retail_store",
                target=site["host"],
                name=site["name"],
                areas=[site["area"]],
                anchors=site["anchors"],
                params=_resolve(site["params"], palette, site["host"]),
                sources=[dict(url=url) for url in site["sources"]],
                evidence=site["evidence"],
            )
        )
    return out


def retail_signs(profile):
    """The verified ground-floor signs with their colours resolved, for business_signs."""
    signs = []
    for sign in profile.get("signs", []):
        palette = _palette(profile, sign["chain"], sign.get("format"))
        signs.append(_resolve(sign, palette, sign["premise"]))
    return dict(signs=signs)


def main(argv):
    path = Path(argv[0])
    profile = json.loads(path.read_text())
    target = path.parent / profile["architecture_file"]
    text = json.dumps(architecture(profile), indent=1, ensure_ascii=False) + "\n"
    if "--check" in argv:
        if not target.exists() or target.read_text() != text:
            sys.exit(f"{target} is stale: run python -m harness.retail {path}")
        print(f"{target}: current ({len(profile['sites'])} sites, {len(profile.get('signs', []))} signs)")
        return
    target.write_text(text)
    print(f"wrote {target}: {len(profile['sites'])} sites; {len(profile.get('signs', []))} verified signs")


if __name__ == "__main__":
    main(sys.argv[1:])
