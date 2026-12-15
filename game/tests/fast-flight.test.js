import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {flightLead} from '../src/tiles.js';
import {needsTextureUpload} from '../src/gpu-upload.js';
import {compactNormals} from '../src/tile-build.js';
import {distantLamps, lampGeometry} from '../src/massing-lamps.js';

test('lead needs consecutive consistent motion and respects the scene centre and negative cells', () => {
  const frame = {tileSize: 500, center: [1000, -1000]};
  const step = (previous, x, time, z = 900) => flightLead(previous, {x, z}, time, frame);
  const a = step(null, -670, 0), b = step(a, -620, 16);
  assert.deepEqual(a.keys, []);
  assert.deepEqual(b.keys, []);
  const c = step(b, -570, 32);
  assert.deepEqual(c.keys, ['1,-1', '2,-1']);
  for (const [x, time, z] of [[-620, 48], [930, 48], [-520, 800], [-570, 48], [-570, 48, 950]]) {
    assert.deepEqual(step(c, x, time, z).keys, []);
  }
});

test('already uploaded maps cost no slice, a version bump requests another', () => {
  const texture = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  const renderer = {properties: new Map([[texture, {__webglTexture: {}, __version: texture.version}]])};
  assert.equal(needsTextureUpload(renderer, texture), false);
  texture.needsUpdate = true;
  assert.equal(needsTextureUpload(renderer, texture), true);
});

test('packed normals have bounded error, preserving positions and special values', () => {
  const g = {attributes: {}};
  const p = new THREE.Float32BufferAttribute([1, 2, 3], 3);
  const normal = new THREE.Float32BufferAttribute([-.6, 0, .8], 3);
  g.attributes.position = p;
  g.attributes.normal = normal;
  compactNormals(g);
  assert.equal(g.attributes.position, p);
  compactNormals(g);
  const {array, itemSize, normalized} = g.attributes.normal;
  const packed = new THREE.BufferAttribute(array, itemSize, normalized);
  assert.equal(packed.array.byteLength * 4, normal.array.byteLength);
  const decoded = new THREE.Vector3().fromBufferAttribute(packed, 0).toArray();
  decoded.forEach((v, i) => assert.ok(Math.abs(v - normal.array[i]) <= 1 / 254));
  normal.setX(0, 2);
  g.attributes.normal = normal;
  compactNormals(g);
  assert.equal(g.attributes.normal, normal);
});

test('one shared lamp buffer, signed owners, invalid length rejected and legacy index supported', () => {
  const buffer = new Int16Array([5001, 54, -3, -129]).buffer;
  const g = lampGeometry(buffer, 1);
  assert.equal(g.attributes.position.getX(0), 5001);
  assert.equal(g.attributes.owner.getX(0), -129);
  assert.equal(g.attributes.position.data, g.attributes.owner.data);
  assert.throws(() => lampGeometry(buffer, 2), /length/);
  assert.equal(distantLamps(undefined), null);
});

test('lamps reuse one download across dusk, night, day and release their group', async t => {
  let fetches = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    fetches++;
    return {ok: true, arrayBuffer: async () => new ArrayBuffer(8)};
  });
  const group = new THREE.Group(), uniforms = {massNight: {value: 0}};
  const loaded = Promise.withResolvers();
  const layer = distantLamps({version: 1, file: 'lamp.bin', count: 1}, 'http://localhost/index.json', group, uniforms, loaded.resolve);
  layer.frame(10);
  assert.equal(fetches, 0);
  uniforms.massNight.value = .9;
  layer.frame(10);
  layer.frame(10);
  await loaded.promise;
  assert.equal(layer.count(), 1);
  assert.equal(fetches, 1);
  uniforms.massNight.value = 0;
  layer.frame(10);
  assert.equal(layer.count(), 0);
  layer.dispose();
  assert.equal(group.children.length, 0);
});
