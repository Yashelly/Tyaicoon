# SPDX-License-Identifier: GPL-3.0-or-later
"""Reference places: buildings and streets a city has reviewed and accepted, with the families expected there.

A city lists them in a JSON file (`fabric_reference_file` in an area configuration, `fabric_reference` in the refine
settings, `--reference` of `./city fabric-review`). A check compares a built scene or a refined atlas with the file
and fails on any mismatch, so a rule or a data source that changes an accepted place cannot pass unnoticed.

```json
{
  "version": 1,
  "buildings": [{"id": "building-osm-way-1001", "family": "plaster", "note": "Corner house, checked on site"}],
  "streets": [{"street": "Linden Row", "family": ["plaster", "rendered"], "min": 12}]
}
```

A building is named by its feature id. A street is the street of the building's address (the `street` fact of the
city facts when a bundle is given, else the address label of the building's activity record without its house number).
Every building with a fabric record on the street must have one of the allowed families, and `min` is the fewest such
buildings the street may have. An entry that matches no building is reported, and fails in strict mode.
"""

import json
import unicodedata
from pathlib import Path

from .building_fabric import FAMILIES

FILE_KEYS = {"version", "note", "buildings", "streets"}
BUILDING_KEYS = {"id", "family", "note"}
STREET_KEYS = {"street", "family", "min", "note"}


def street_key(name):
    """A street name as compared: normalised, case-folded, single spaces."""
    return " ".join(unicodedata.normalize("NFC", name).casefold().split())


def street_of_label(label):
    """The street of an address label ("Linden Row 12" is "Linden Row"): the label without its house number."""
    head, _, last = label.strip().rpartition(" ")
    return head.strip() if head and last[:1].isdigit() else label.strip()


def street_of(props):
    """The street of a building's own address, from the activity record the build stored, or None."""
    for record in (props.get("activity") or {}).get("addresses", []):
        if isinstance(record, dict) and record.get("label"):
            return street_of_label(record["label"])
    return None


def _families(value, where):
    values = [value] if isinstance(value, str) else value
    if not isinstance(values, list) or not values or not all(isinstance(v, str) for v in values):
        raise ValueError(f"{where}: family must be a name or a non-empty list of names")
    if bad := next((v for v in values if v not in FAMILIES), None):
        raise ValueError(f"{where}: unknown family {bad!r}. Known: {', '.join(FAMILIES)}")
    return tuple(values)


def load(document, source="reference"):
    """The checked reference: {buildings: {id: (families, note)}, streets: [(name, key, families, min)]}."""
    if not isinstance(document, dict) or document.get("version") != 1:
        raise ValueError(f"{source}: expected an object with version 1")
    if bad := set(document) - FILE_KEYS:
        raise ValueError(f"{source}: unknown key {sorted(bad)[0]!r}")
    buildings, streets = {}, []
    for index, entry in enumerate(document.get("buildings", [])):
        where = f"{source} buildings[{index}]"
        if not isinstance(entry, dict) or set(entry) - BUILDING_KEYS:
            raise ValueError(f"{where}: expected an object with {', '.join(sorted(BUILDING_KEYS))}")
        if not isinstance(entry.get("id"), str) or not entry["id"]:
            raise ValueError(f"{where}: id must be text")
        if entry["id"] in buildings:
            raise ValueError(f"{where}: building {entry['id']!r} is listed twice")
        buildings[entry["id"]] = _families(entry.get("family"), where)
    seen = set()
    for index, entry in enumerate(document.get("streets", [])):
        where = f"{source} streets[{index}]"
        if not isinstance(entry, dict) or set(entry) - STREET_KEYS:
            raise ValueError(f"{where}: expected an object with {', '.join(sorted(STREET_KEYS))}")
        name = entry.get("street")
        if not isinstance(name, str) or not street_key(name):
            raise ValueError(f"{where}: street must be text")
        if street_key(name) in seen:
            raise ValueError(f"{where}: street {name!r} is listed twice")
        seen.add(street_key(name))
        least = entry.get("min")
        if least is not None and (not isinstance(least, int) or isinstance(least, bool) or least < 1):
            raise ValueError(f"{where}: min must be a whole number of at least 1")
        streets.append((name, street_key(name), _families(entry.get("family"), where), least))
    if not buildings and not streets:
        raise ValueError(f"{source}: list at least one building or street")
    return dict(buildings=buildings, streets=streets, has_streets=bool(streets))


def load_file(path):
    return load(json.loads(path.read_text(encoding="utf-8")), path.name)


def bundle_streets(facts_dir, keys=None):
    """{building id: street name} from the `street` facts of a city facts bundle (a directory of facts-*.json).
    `keys` limits the answer to the streets (as street_key gives them) a reference lists."""
    found = {}
    for path in sorted(Path(facts_dir).glob("facts-*.json")):
        for ident, thing in json.loads(path.read_text(encoding="utf-8"))["things"].items():
            name = ((thing.get("street") or {}).get("value") or {}).get("name")
            if ident.startswith("building-") and name and (keys is None or street_key(name) in keys):
                found[ident] = name
    return found


class Check:
    """Compares buildings with a reference. Feed every building with `see`, then read `mismatches` and `unmatched`."""

    def __init__(self, reference, streets=None):
        self.reference = reference
        self.streets = streets or {}  # {building id: street name} from a facts bundle; the address label is the fallback
        self.wanted = {key: (name, families, least) for name, key, families, least in reference["streets"]}
        self.counts = dict.fromkeys(self.wanted, 0)
        self.found = set()
        self.mismatches = []

    def see(self, ident, props):
        """One building of the scene: its feature id and its properties. Buildings without a fabric record count as
        having no family."""
        fabric = props.get("fabric") or {}
        family = fabric.get("family")
        families = self.reference["buildings"].get(ident)
        if families is not None:
            self.found.add(ident)
            if family not in families:
                self._add(ident, "building", families, family, fabric)
        name = (self.streets.get(ident) or street_of(props)) if self.wanted else None
        if name and (key := street_key(name)) in self.wanted:
            label, families, _ = self.wanted[key]
            self.counts[key] += 1
            if family not in families:
                self._add(ident, f"street {label}", families, family, fabric)

    def _add(self, ident, place, expected, actual, fabric):
        self.mismatches.append(
            dict(id=ident, place=place, expected=list(expected), actual=actual, rule=fabric.get("rule"))
        )

    def result(self):
        """(mismatches, unmatched): the buildings that differ, with their rules, and the entries that matched nothing.
        A street with fewer buildings than its `min` is a mismatch as well."""
        mismatches = sorted(self.mismatches, key=lambda row: (row["place"], row["id"]))
        unmatched = [f"building {ident}" for ident in self.reference["buildings"] if ident not in self.found]
        for key, (label, families, least) in self.wanted.items():
            count = self.counts[key]
            if count == 0:
                unmatched.append(f"street {label}")
            if least is not None and count < least:
                mismatches.append(
                    dict(
                        id="-",
                        place=f"street {label}",
                        expected=f"at least {least} buildings",
                        actual=f"{count} found",
                        rule=None,
                    )
                )
        return mismatches, unmatched


def render(mismatches, unmatched, strict=False):
    """The readable lines of a check: every mismatch with building, expected, actual and rule, then the unmatched."""
    lines = []
    if mismatches:
        lines.append(f"Reference mismatches ({len(mismatches)}): place, building, expected, actual, rule")
        for row in mismatches:
            expected = row["expected"] if isinstance(row["expected"], str) else " or ".join(row["expected"])
            lines.append(f"  {row['place']}, {row['id']}, {expected}, {row['actual'] or 'no fabric'}, {row['rule'] or '-'}")
    for entry in unmatched:
        lines.append(f"{'Error' if strict else 'Warning'}: reference {entry} matches no building")
    if not lines:
        lines.append("Reference: every listed building and street matches")
    return "\n".join(lines)


def failed(mismatches, unmatched, strict):
    return bool(mismatches or (strict and unmatched))
