import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {BAKE_FORMAT} from '../src/hlod-bake.js';
import {createTileBuilder, setLeanTiles} from '../src/tile-build.js';
import {createTileManager, sceneFrame} from '../src/tiles.js';
import {setNightLook} from '../src/building-light.js';

const key = 'L2:0,0', bounds = [0, 0, 0, 2000, 100, 2000];

// A 2 km district plus a remote tile to give the four L1 cells a parent.
// The city origin is deliberately far from the centre of the view.
function fixture(t, {box = bounds, enabled = true, fallback = false, ...options} = {}) {
  const tiles = Array.from({length: 16}, (_, i) => ({column: i % 4, row: i >> 2, file: i + '.json'}));
  tiles.push({column: 16, row: 0, file: 'remote.json'});
  const manifest = {version: 3, kind: 'city-tiles', origin: [0,0], bbox: [0.01,0,0.05,0.04], tile_size_m: 500, tiles,
    hlod: {format: BAKE_FORMAT, generator: 'test', parents: {[key]: {file: 'district.bin', bounds: box}}}};
  const frame = sceneFrame(manifest), [cx, cz] = frame.center;
  const camera = new THREE.PerspectiveCamera(90, 1, 1, 5000);
  camera.userData.viewportHeight = 2000;
  const target = new THREE.Vector3();
  function look(y, x = 1000, z = 1000) {
    target.set(x - cx, 0, z - cz);
    camera.position.copy(target);
    camera.position.y = y;
    camera.position.z++;
    camera.lookAt(target);
    camera.updateMatrixWorld(true);
  }
  const manager = createTileManager({manifest, frame, keepRecentSelections: false,
    builder: {
      canUseBake: () => enabled,
      prefetch() {},
      async buildParent(spec, {onPosted}) {
        assert.equal(spec.level, 2);
        onPosted(true);
        if (fallback) onPosted(false);
        const top = fallback ? 450 : box[4];
        return {group: new THREE.Group(), bytes: 42, bounds: new THREE.Box3(
          new THREE.Vector3(box[0] - cx, box[1], box[2] - cz), new THREE.Vector3(box[3] - cx, top, box[5] - cz))};
      },
    }, ...options});
  t.after(() => manager.dispose());
  look(1250);
  return {manifest, manager, look, pick: () => manager.prefetchFor(camera, target, 3000),
    update: () => manager.update(camera, target, 3000)};
}

test('the first request, prepared mesh and evicted parent select the same measured district', async t => {
  const {manager, look, pick, update} = fixture(t);
  const district = manager.records.get(key);
  assert.deepEqual(pick(), [key]);
  update();
  await manager.ready();
  assert.ok(district.prepared);
  assert.deepEqual(pick(), [key]);
  look(1250, 20000);
  update();
  assert.equal(district.state, 'idle');
  look(1250);
  assert.deepEqual(pick(), [key]);
  look(1050);
  assert.deepEqual(pick().sort(), district.node.children.slice().sort());
});

test('only an unneeded overview above the turn budget can lose its pending upload early', async t => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const {manager, look, update} = fixture(t, {keepRecentSelections: true, now: () => 0, prepare: () => pending});
  const district = manager.records.get(key);
  update();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(district.state, 'built');
  assert.ok(!district.prepared);
  manager.setBudget(30);
  assert.equal(district.state, 'built');
  manager.pin([key]);
  look(1250, 3500);
  update();
  assert.ok(!district.wanted);
  assert.equal(district.state, 'built');
  manager.unpin();
  manager.setBudget(36); // 42 bytes fit the 45-byte turn allowance.
  assert.equal(district.state, 'built');
  manager.setBudget(30);
  assert.equal(district.state, 'idle');
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(district.state, 'idle');
  assert.equal(manager.stats().failed, 0);
});

test('a shown district survives a sideways turn but can yield to closer streets once faded', async t => {
  let time = 0;
  const {manager, look, update} = fixture(t, {keepRecentSelections: true, now: () => time});
  const district = manager.records.get(key);
  update();
  await manager.ready();
  assert.ok(district.displayed);
  manager.setBudget(30);
  time = 50;
  look(1250, 3500);
  update();
  time = 100;
  look(1200, 3500);
  update();
  assert.equal(district.state, 'built');
  time = 1000;
  manager.tickFades(time);
  update();
  assert.ok(!district.displayed && !district.fadingOn);
  assert.equal(district.state, 'built');
  time += 20;
  look(1150, 3500);
  update();
  assert.equal(district.state, 'idle');
});

test('invalid, missing and incompatible bounds keep the previous grid estimate', t => {
  for (const options of [{box: null}, {box: [0, 1]}, {box: [0,0,0,2000,NaN,2000]},
    {box: [0,100,0,2000,0,2000]}, {box: [20000,0,20000,22000,50,22000]}, {enabled: false}]) {
    const {manager, pick} = fixture(t, options);
    assert.deepEqual(pick().sort(), manager.records.get(key).node.children.slice().sort());
  }
});

test('a failed download yields to the measured runtime mesh', async t => {
  const {manager, pick, update} = fixture(t, {fallback: true});
  assert.deepEqual(pick(), [key]);
  update();
  await manager.ready();
  assert.deepEqual(pick().sort(), manager.records.get(key).node.children.slice().sort());
});

test('a changing detail limit and required leaves can open a district', t => {
  const {manager, pick} = fixture(t);
  const children = manager.records.get(key).node.children.slice().sort();
  assert.deepEqual(pick(), [key]);
  manager.setMaxParentLevel(1);
  assert.deepEqual(pick().sort(), children);
  manager.setMaxParentLevel(2);
  assert.deepEqual(pick(), [key]);
  manager.require(['0,0']);
  assert.ok(pick().includes('0,0'));
  assert.ok(!pick().includes(key));
});

test('a narrower baked mesh cannot hide a nearby child at the edge of the grid', t => {
  const {look, pick} = fixture(t, {box: [1100, 0, 0, 2000, 100, 2000]});
  look(200, 300, 300);
  assert.ok(pick().includes('0,0'));
});

test('a district outside the corner of an oblique view is skipped until it enters the frame', t => {
  const {manager} = fixture(t);
  const [cx, cz] = manager.frame.center;
  const camera = new THREE.PerspectiveCamera(42, 1, 0.5, 12000);
  camera.userData.viewportHeight = 1200;
  function pan(x) {
    const target = new THREE.Vector3(x - cx, 0, 4200 - cz);
    camera.position.set(x - cx, 1800, 6000 - cz);
    camera.lookAt(target);
    camera.updateMatrixWorld(true);
    const frustum = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    // Both positions pass the six independent plane tests.
    assert.ok(frustum.intersectsBox(manager.records.get(key).lodBox));
    return manager.prefetchFor(camera, target, 12000);
  }
  assert.ok(!pan(-1750).includes(key));
  assert.ok(pan(-1400).includes(key));
  manager.require(['0,0']);
  assert.ok(pan(-1750).includes('0,0'));
});

test('the mesh and bounds share eligibility for generator, format, lean and lighting variants', t => {
  const {manifest} = fixture(t);
  const spec = {baked: 'district.bin'};
  const create = generator => {
    const b = createTileBuilder({manifest, workers: 0, generator, shared: {info: {}}});
    t.after(() => b.dispose());
    return b;
  };
  t.mock.method(console, 'warn', () => {});
  t.after(() => { setLeanTiles(false); setNightLook(); });
  const builder = create('test');
  assert.equal(builder.canUseBake(spec), true);
  assert.equal(create('other').canUseBake(spec), false);
  setLeanTiles(true);
  assert.equal(builder.canUseBake(spec), false);
  setLeanTiles(false);
  setNightLook({window_profiles: {steadyLights: {}}});
  assert.equal(builder.canUseBake(spec), false);
  setNightLook();
  manifest.hlod.format++;
  assert.equal(create('test').canUseBake(spec), false);
});
