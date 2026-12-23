import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as flush} from 'node:timers/promises';
import * as THREE from 'three';
import {createTileManager} from '../src/tiles.js';

// The 4 km district switches to its parent at 2000 m. Pitch the camera
// around a fixed target, varying its height at a constant orbit radius.
const district = 'L3:0,0';
function orbit(t, {unbaked, ...options} = {}) {
  const tiles = [], parents = {};
  for (let column = 0; column < 12; column++) {
    for (let row = 0; row < 8; row++) tiles.push({column, row, file: `${column}-${row}.json`});
  }
  for (const level of [2, 3]) {
    const size = 500 * 2 ** level;
    for (let x = 0; x < 6000; x += size) for (let z = 0; z < 4000; z += size) {
      const key = `L${level}:${x / size},${z / size}`;
      if (key !== unbaked) parents[key] = {file: key + '.bin', bounds: [x, -20, z, x + size, 0, z + size]};
    }
  }
  const camera = new THREE.PerspectiveCamera(90, 1, 1, 10000);
  camera.userData.viewportHeight = 2000;
  let now = 0;
  const jobs = [];
  const manager = createTileManager({
    manifest: {version: 3, kind: 'city-tiles', origin: [0,0], bbox: [-.05,-.05,.05,.05], tile_size_m: 500, tiles, hlod: {parents}},
    predictOverview: true, now: () => now, ...options,
    builder: {
      canUseBake: () => true,
      async buildParent({level, column, row}, {signal, onPosted}) {
        const key = `L${level}:${column},${row}`;
        onPosted(true);
        const {promise, resolve} = Promise.withResolvers();
        jobs.push({key, signal, resolve});
        signal.addEventListener('abort', resolve, {once: true});
        await promise;
        signal.throwIfAborted();
        return {group: new THREE.Group(), bytes: 100};
      },
    },
  });
  t.after(() => manager.dispose());
  async function move(height, {radius = 2100, x = 2000, ms = 40, away = false} = {}) {
    now += ms;
    const target = new THREE.Vector3(x, 0, 2000);
    camera.position.set(x, height, 2000 + Math.sqrt(radius ** 2 - height ** 2));
    camera.lookAt(away ? new THREE.Vector3(x, height + 1, camera.position.z) : target);
    camera.updateMatrixWorld(true);
    manager.update(camera, target, 10000);
    await flush();
    return manager.wanted().map(record => record.key);
  }
  const children = manager.records.get(district).node.children;
  return {manager, jobs, children, move};
}

test('pitching across the overview split keeps recent finer jobs and immediately cancels a real departure', async t => {
  const {jobs, children, move} = orbit(t);
  await move(1980);
  const started = jobs.filter(job => children.includes(job.key));
  assert.equal(started.length, 4);
  for (const height of [2020, 1980, 2050, 1990, 2040]) {
    const wanted = await move(height);
    assert.ok(children.every(key => wanted.includes(key)));
  }
  assert.ok(!jobs.some(job => job.key === district));
  assert.ok(started.every(job => !job.signal.aborted));
  assert.ok((await move(2080)).includes(district));
  assert.ok(started.every(job => job.signal.aborted));
  const parent = jobs.find(job => job.key === district);
  assert.ok((await move(2020)).includes(district));
  assert.ok((await move(1980)).every(key => key !== district));
  assert.ok(parent.signal.aborted);
});

test('a brief gap cancels off-screen work and a longer absence forgets the split', async t => {
  const {jobs, children, move} = orbit(t);
  await move(1980);
  await move(2020, {away: true});
  assert.ok(jobs.filter(job => children.includes(job.key)).every(job => job.signal.aborted));
  assert.ok(!(await move(2020, {ms: 150})).includes(district));
  await move(2020, {away: true});
  assert.ok((await move(2020, {ms: 300})).includes(district));
});

test('a first view, a zoom and a pan select the normal level immediately', async t => {
  const {move} = orbit(t);
  assert.ok((await move(2020)).includes(district));
  await move(1980);
  assert.ok((await move(2020, {radius: 2200})).includes(district));
  await move(1980);
  assert.ok((await move(2020, {x: 2100})).includes(district));
});

test('a later turn can reuse prepared children until memory pressure releases them', async t => {
  const {manager, jobs, children, move} = orbit(t);
  await move(1980);
  for (const job of jobs) if (children.includes(job.key)) job.resolve();
  await flush();
  assert.ok(children.every(key => manager.records.get(key).displayed));
  await move(2020, {away: true});
  assert.ok(!(await move(2020, {ms: 1000})).includes(district));
  assert.ok(!jobs.some(job => job.key === district));
  manager.setBudget(100);
  assert.ok((await move(2020)).includes(district));
});

for (const options of [{ordered: true}, {ceilingBytes: 2 ** 30}, {keepRecentSelections: false}, {unbaked: 'L2:0,1'}]) {
  test(`overview turns keep the default split for ${JSON.stringify(options)}`, async t => {
    const {move} = orbit(t, options);
    await move(1980);
    assert.ok((await move(2020)).includes(district));
  });
}
