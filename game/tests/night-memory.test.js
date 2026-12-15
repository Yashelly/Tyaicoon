import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {coarseLightField} from '../src/hlod-light.js';
import {createTileLighting} from '../src/tile-lighting.js';
import {releasedAfterUpload} from '../src/gpu-upload.js';
import {packVegetation, unpackVegetation} from '../src/vegetation.js';

const lamp = (x, z) => ({
  id: x + ',' + z, geometry: {coordinates: [x,z]},
  properties: {style: 'bowl', height: 6, streetBearing: 0, heads: [{role: 'path', bearing: 0, kelvin: 2800}]},
});
const project = p => p, elevation = () => 0;

test('overlapping pools across strip boundaries equal independent single-strip crops', () => {
  const lamps = [lamp(-1, -3), lamp(0, 0), lamp(1, 62), lamp(-1, 65), lamp(0, 80), lamp(0, -180)];
  const field = (z0, z1) => coarseLightField(lamps, {project, elevation, rect: [-10, z0, 10, z1], texel: 1});
  const all = field(-64, 82);
  for (let z = -64; z < 82; z += 41) {
    const end = Math.min(z + 41, 82);
    assert.deepEqual(all.pixels.slice((z+64)*80, (end+64)*80), field(z,end).pixels);
  }
  for (const z of [-1, 0, 63, 64]) assert.ok(all.pixels.slice((z+64)*80,(z+65)*80).some(Boolean));
});

test('illuminated fields release their pixels, unused decks stay blank and a new neighbour can repaint', () => {
  const model = {project, elevation, roadDecks: new Map(), monumentDecks: new Map()};
  const lighting = createTileLighting({frame: {width: 200, depth: 200}, manifest: {}, model});
  const group = new THREE.Group();
  for (const key of ['ground', 'empty-deck']) {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(10,10), new THREE.MeshStandardMaterial());
    mesh.userData.lightingReceiver = key;
    group.add(mesh);
  }
  const record = {key: '0,0', square: [-50,-50,50,50], render: {street_lighting: [lamp(0,0)]}, result: {group}};
  lighting.add(record);
  assert.deepEqual(lighting.prepare(record), []);
  lighting.setIntensity(1);
  const first = lighting.prepare(record);
  assert.equal(first.length, 1);
  const [texture] = first;
  assert.ok(releasedAfterUpload(texture));
  const sum = data => data.reduce((a,b) => a+b,0);
  const old = sum(texture.image.data);
  assert.ok(old > 0);
  texture.onUpdate(texture);
  assert.equal(texture.image.data, null);
  const other = {...record, key: '1,0', render: {street_lighting: [lamp(24,12)]}, result: {group:new THREE.Group()}};
  lighting.add(other);
  const [next] = lighting.prepare(record);
  assert.notEqual(next, texture);
  assert.ok(sum(next.image.data) > old);
  lighting.remove(other);
  lighting.remove(record);
});

test('lean vegetation keeps each visible transform in order and also reads legacy cells', () => {
  const matrix = i => new THREE.Matrix4().makeTranslation(i, 2, 3);
  const entries = Array.from({length: 6}, (_, i) => ({
    x:i, y:0, z:0, feature:i, form:'broadleaf', matrix:matrix(i), stem:matrix(10+i),
    noTrunk:i%2 === 0, pit:i === 1 || i === 4 ? matrix(20+i) : undefined,
    leaf:new THREE.Color('green'), bark:new THREE.Color('brown'),
  }));
  const cells = [{tx:0,tz:0,size:500,entries}];
  const identity = i => i;
  const dense = packVegetation(cells, identity);
  const lean = packVegetation(cells, identity, true);
  assert.equal(lean.cells[0].pit.length, 2 * 16);
  assert.equal(lean.cells[0].stem.length, 3 * 16);
  const expected = unpackVegetation(dense.cells, identity);
  for (const t of expected[0].entries) if (t.noTrunk) t.stem = undefined;
  assert.deepEqual(unpackVegetation(lean.cells, identity), expected);
  const empty = packVegetation([{entries:[entries[0]]}], identity, true);
  assert.equal(empty.cells[0].stem.length + empty.cells[0].pit.length, 0);
  assert.equal(unpackVegetation(empty.cells, identity)[0].entries[0].feature, 0);
});
