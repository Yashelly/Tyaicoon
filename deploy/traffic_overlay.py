# SPDX-License-Identifier: GPL-3.0-or-later
"""Layer checked traffic files on a matching released city without repacking its geometry."""
import argparse
import hashlib
import json
from pathlib import Path


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encode(obj):
    return json.dumps(obj, separators=(',', ':'), allow_nan=False).encode()


def verify(root, scene):
    for key, stem in [('trafficNetwork', 'traffic-network'), ('liveTransit', 'transit'),
                      ('transitJunctions', 'transit-lanes'), ('transitSetbacks', 'transit-setbacks')]:
        ref = scene[key]
        if ref['file'] != f"{stem}-{ref['sha256'][:16]}.json" or Path(ref['file']).name != ref['file']:
            raise ValueError(f'Invalid {key} filename')
        path = root / ref['file']
        if digest(path.read_bytes()) != ref['sha256']:
            raise ValueError(f'Invalid {key} checksum')
    lanes = json.loads((root / scene['transitJunctions']['file']).read_bytes())
    stops = json.loads((root / scene['transitSetbacks']['file']).read_bytes())
    if (lanes['version'] != 2 or not lanes['laneSequences']
            or lanes['timetable'] != scene['liveTransit']['file']
            or lanes['network']['sha256'] != scene['trafficNetwork']['sha256']
            or lanes['network']['file'] != scene['trafficNetwork']['file']):
        raise ValueError('Paths do not match this network and service')
    inputs = {key: scene[key]['sha256'] for key in ('trafficNetwork', 'liveTransit')}
    if stops['inputs'] != inputs or scene['transitSetbacks']['inputs'] != inputs:
        raise ValueError('Setbacks do not match this network and service')


def prepare(base, staged, out):
    original = (base / 'scene.json').read_bytes()
    scene = json.loads(original)
    candidate = json.loads((staged / 'scene.json').read_bytes())
    verify(staged, candidate)
    keys = ('vehicleFleet', 'transitJunctions', 'transitSetbacks')
    patch = {key: candidate[key] for key in keys}
    scene.update(patch)
    scene['liveTransit']['models'] = candidate['liveTransit']['models']
    if scene != candidate:
        raise ValueError('Unrelated scene changes in traffic package')
    out.mkdir(parents=True, exist_ok=False)
    for key in ('transitJunctions', 'transitSetbacks'):
        name = scene[key]['file']
        (out / name).write_bytes((staged / name).read_bytes())
    (out / 'traffic.json').write_bytes(encode(dict(base=digest(original), patch=patch,
        models=scene['liveTransit']['models'], result=digest(encode(scene)))))


def install(root):
    # The folder exists only when the release lock includes this optional asset.
    overlay = root / 'traffic'
    if not overlay.exists():
        return
    path = root / 'scene.json'
    data = path.read_bytes()
    metadata = overlay / 'traffic.json'
    entry = json.loads(metadata.read_bytes())
    if entry['base'] != digest(data):
        raise ValueError('Traffic package belongs to another city build')
    scene = json.loads(data)
    for key in ('vehicleFleet', 'transitJunctions', 'transitSetbacks'):
        scene[key] = entry['patch'][key]
    scene['liveTransit']['models'] = entry['models']
    if digest(encode(scene)) != entry['result']:
        raise ValueError('Unexpected assembled scene')
    for key in ('transitJunctions', 'transitSetbacks'):
        ref = scene[key]
        name = ref['file']
        stem = 'transit-lanes' if key == 'transitJunctions' else 'transit-setbacks'
        if name != f"{stem}-{ref['sha256'][:16]}.json" or Path(name).name != name:
            raise ValueError(f'Invalid traffic filename {key}')
        if digest((overlay / name).read_bytes()) != ref['sha256']:
            raise ValueError(f'Invalid traffic asset {key}')
        target = root / name
        if target.exists():
            if digest(target.read_bytes()) != ref['sha256']:
                raise ValueError('Conflicting city asset')
        (overlay / name).replace(target)
    verify(root, scene)
    path.write_bytes(encode(scene))
    metadata.unlink()
    overlay.rmdir()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='operation', required=True)
    pack = sub.add_parser('prepare')
    for name in ('base', 'staged', 'out'):
        pack.add_argument(name, type=Path)
    sub.add_parser('install').add_argument('root', type=Path)
    args = parser.parse_args()
    if args.operation == 'prepare':
        prepare(args.base, args.staged, args.out)
    else:
        install(args.root)
