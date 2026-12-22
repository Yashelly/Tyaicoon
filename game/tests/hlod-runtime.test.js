import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createSharedResources, makeParent, packTreeStubs} from '../src/tile-build.js';
import {computeVegetation, packVegetation} from '../src/vegetation.js';
import {followSeasons} from '../src/season.js';

const firstTree = 3 * 2 ** 24;
function parent(vegetation) {
  const slim = {ids: {vegetation}};
  return makeParent({}, slim, {}, {}, {}, (_, tile) => ({tile})).tile;
}

test('a transferred forest preserves tree IDs and source leaves in picking order', () => {
  const rows = [
    ['osm-node-12147462537-tree-0', 'tree', '-3,4'],
    ['🌳-Ąžuolas', 'tree', '0,5'],
    ['', 'tree', undefined],
    ['tree-4', 'tree', '-3,4'],
  ];
  const transfers = new Set();
  const packed = packTreeStubs(rows, transfers);
  assert.equal(packed.leaves.length, 3);
  const received = structuredClone(packed, {transfer: [...transfers]});
  assert.equal(packed.index.byteLength, 0);
  const {treeFeatures} = parent(received);
  assert.equal(treeFeatures.has(firstTree - 1), false);
  assert.equal(treeFeatures.has(firstTree + rows.length), false);
  for (const [i, feature] of parent(rows).vegetation.entries()) {
    const ref = firstTree + i;
    assert.equal(treeFeatures.id(ref), feature.id);
    assert.deepEqual(treeFeatures.get(ref), feature);
    assert.equal(treeFeatures.get(ref), treeFeatures.get(ref));
  }
});

test('seasonal changes use packed IDs and create picking records only on inspection', t => {
  const show = followSeasons(new URLSearchParams());
  show('2026-07-14');
  t.after(() => show('2026-07-14'));
  const rows = Array.from({length: 24}, (_, i) => ['tree-' + i, 'tree', i + ',0']);
  const trees = rows.map(([id], i) => ({id, geometry: {type: 'Point', coordinates: [i * 3, 5]},
    properties: {kind: 'tree', form: 'lime', height_m: 7}}));
  const cells = computeVegetation(trees, p => p, () => 0);
  const computed = {frame: {offset: [0, 0]}, order: [], fabric: {facades: [], roofs: []}, entries: {refs: []},
    items: [{type: 'street'}, {type: 'vegetation'}], street: {surfaces: [], furniture: [], stopFrames: []},
    vegetation: packVegetation(cells, tree => firstTree + trees.indexOf(tree)).cells};
  const shared = createSharedResources();
  const build = vegetation => makeParent(computed, {level: 2, column: 0, row: 0, bbox: [0,0,.01,.01],
    ids: {vegetation}}, shared, {});
  const packed = packTreeStubs(rows, new Set());
  // Looking up a leaf is only necessary when making a picking record.
  let lookups = 0;
  packed.leaves = new Proxy(packed.leaves, {get(target, key) { lookups++; return target[key]; }});
  const model = build(packed), ordinary = build(rows);
  t.after(() => { model.dispose(); ordinary.dispose(); shared.dispose(); });
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 5, 200);
  function snapshot(result) {
    result.updateVegetation(camera);
    return result.vegetation.children.map(m => [m.name, m.count, m.instanceMatrix.array, m.instanceColor?.array]);
  }
  for (const day of ['07-14', '11-02', '01-19', '04-15', '06-01']) {
    show('2026-' + day);
    assert.deepEqual(snapshot(model), snapshot(ordinary));
  }
  assert.equal(lookups, 0);
  const mesh = model.vegetation.getObjectByName('Trunks');
  const hit = {instanceId: 7};
  const picked = mesh.userData.featureAt(hit);
  assert.deepEqual(picked, {id: 'tree-7', inspectionLeaf: '7,0', properties: {kind: 'tree'}});
  assert.equal(mesh.userData.featureAt(hit), picked);
  assert.equal(lookups, 1);
});

test('legacy, mixed and annotated vegetation retain the full picking records', () => {
  const tree = ['tree-1', 'tree', '1,0'];
  for (const rows of [null, [], [tree, [42, 'tree', '2,0']], [tree, ['a', 'shrub', '2,0']],
    [tree, ['lit', 'tree', '2,0', {profile: 'park'}]]]) {
    const transfers = new Set();
    assert.equal(packTreeStubs(rows, transfers), rows);
    assert.equal(transfers.size, 0);
  }
});
