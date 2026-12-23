import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as flush} from 'node:timers/promises';
import * as THREE from 'three';
import {createTileManager} from '../src/tiles.js';

const edge = 'L2:0,0', centre = 'L2:-1,0';

// Two adjacent 2 km squares. The camera looks straight down at the western
// one. The eastern one can leave either by crossing a side plane or by
// reaching the distance at which its four children replace it.
function fixture(t, {split = false, covered = false, ...options} = {}) {
  const tiles = [];
  for (let column = -4; column < 4; column++) {
    for (let row = 0; row < 4; row++) tiles.push({column, row, file: `${column}-${row}.json`});
  }
  const camera = new THREE.PerspectiveCamera(split ? 60 : 90, 1, 1, 5000);
  camera.userData.viewportHeight = split ? 1820 : 2000;
  const jobs = new Map(), assembled = [];
  t.mock.timers.enable({apis: ['setTimeout']});
  let now = 0;
  const advance = ms => { now += ms; t.mock.timers.tick(ms); };
  const hlod = covered ? {parents: {[centre]: {file: 'centre.bin', bounds: [-2000,0,0,0,400,2000]}}} : null;
  const manager = createTileManager({
    manifest: {version: 3, kind: 'city-tiles', origin: [0,0], bbox: [-.02,-.02,.02,.02], tile_size_m: 500, tiles, hlod},
    predictOverview: true, now: () => now, ...options,
    builder: {
      canUseBake: () => true,
      async buildParent({level, column, row}, {signal, beforeRead, before, onPosted}) {
        const key = `L${level}:${column},${row}`;
        const {promise, resolve} = Promise.withResolvers();
        jobs.set(key, {reply: resolve, onPosted});
        onPosted(true);
        signal.addEventListener('abort', resolve, {once: true});
        await promise;
        await beforeRead?.();
        await before?.();
        signal.throwIfAborted();
        assembled.push(key);
        return {group: new THREE.Group(), bytes: 100};
      },
    },
  });
  t.after(() => manager.dispose());
  function move(x, height = 1800) {
    advance(40);
    const target = new THREE.Vector3(x, 0, 1000);
    camera.position.set(x, height, 1001);
    camera.lookAt(target);
    camera.updateMatrixWorld(true);
    manager.update(camera, target, 5000);
  }
  async function reply(key) {
    jobs.get(key).reply();
    await flush();
  }
  if (covered) move(-1000, 1300);
  else for (const x of split ? [-1120, -1080, -1040, -1000, -960] : [-1500, -1550, -1600, -1650, -1700]) move(x);
  return {manager, jobs, move, advance, assembled, reply};
}

test('a peripheral reply stays wanted and resumes on reversal without another worker request', async t => {
  const {manager, jobs, move, assembled, reply} = fixture(t);
  const original = jobs.get(edge);
  await reply(edge);
  assert.deepEqual(assembled, []);
  assert.ok(manager.wanted().some(r => r.key === edge));
  move(-1600);
  await flush();
  assert.deepEqual(assembled, [edge]);
  assert.equal(jobs.get(edge), original);
});

test('a parent approaching a split resumes when the camera stops without another frame', async t => {
  const {manager, advance, assembled, reply} = fixture(t, {split: true});
  await reply(edge);
  assert.deepEqual(assembled, []);
  advance(300);
  await flush();
  assert.deepEqual(assembled, [edge]);
  assert.equal(manager.records.get(edge).prepared, true);
});

test('a peripheral reply resumes as soon as the last competing job completes', async t => {
  const {manager, assembled, reply} = fixture(t);
  await reply(edge);
  assert.deepEqual(assembled, []);
  await reply(centre);
  assert.deepEqual(assembled, [centre, edge]);
  assert.equal(manager.settled(), true);
});

test('one jump after a pause does not establish a new direction', async t => {
  const {move, advance, assembled, reply} = fixture(t);
  advance(300);
  move(-1600);
  move(-1820);
  await reply(edge);
  assert.deepEqual(assembled, [edge]);
});

test('slow drift toward the edge does not defer a reply', async t => {
  const {move, advance, assembled, reply} = fixture(t);
  advance(300);
  for (const x of [-1940, -1941, -1942, -1943]) move(x);
  await reply(edge);
  assert.deepEqual(assembled, [edge]);
});

test('continuous motion cannot postpone a wanted reply indefinitely', async t => {
  const {move, assembled, reply} = fixture(t);
  await reply(edge);
  for (let i = 1; i <= 16; i++) move(-1700 - 7 * i);
  await flush();
  assert.deepEqual(assembled, []);
  for (let i = 17; i <= 30; i++) move(-1700 - 7 * i);
  await flush();
  assert.deepEqual(assembled, [edge]);
});

test('priming an explicit view bypasses peripheral priority', async t => {
  const {manager, assembled, reply} = fixture(t);
  manager.pin([edge]);
  await reply(edge);
  assert.deepEqual(assembled, [edge]);
});

test('leaving the view cancels a waiting reply before assembly', async t => {
  const {manager, move, advance, assembled, reply} = fixture(t);
  await reply(edge);
  assert.deepEqual(assembled, []);
  move(-2200);
  await flush();
  assert.equal(manager.records.get(edge).state, 'idle');
  advance(2000);
  await flush();
  assert.deepEqual(assembled, []);
});

test('disposal releases a waiting reply even without another camera update', async t => {
  const {manager, assembled, reply} = fixture(t);
  await reply(edge);
  assert.deepEqual(assembled, []);
  manager.dispose();
  await flush();
  assert.equal(manager.records.get(edge).state, 'idle');
  assert.deepEqual(assembled, []);
});

test('a live merge replacing a failed bake starts immediately', async t => {
  const {jobs, assembled, reply} = fixture(t);
  jobs.get(edge).onPosted(false);
  await reply(edge);
  assert.deepEqual(assembled, [edge]);
});

test('a central parent starts immediately even when approaching a split', async t => {
  const {move, assembled, reply} = fixture(t);
  for (const y of [1750, 1700, 1650, 1600]) move(-1500, y);
  await reply(centre);
  assert.deepEqual(assembled, [centre]);
});

async function zoomPastChildren(t, count = 4) {
  const view = fixture(t, {covered: true});
  const children = view.manager.records.get(centre).node.children;
  for (const key of children.slice(0, count)) await view.reply(key);
  view.move(-1000, 1350);
  view.move(-1000, 1750);
  return view;
}

test('a zoom reversal skips a covered overview request entirely', async t => {
  const {manager, jobs, move, advance} = await zoomPastChildren(t);
  assert.ok(manager.wanted().some(r => r.key === centre));
  assert.ok(!jobs.has(centre));
  move(-1000, 1300);
  advance(300);
  assert.ok(!jobs.has(centre));
  assert.ok(manager.records.get(centre).node.children.every(key => manager.records.get(key).displayed));
});

test('a zoom stop starts the covered overview without another frame', async t => {
  const {jobs, move, advance, reply, manager} = await zoomPastChildren(t);
  move(-1000, 1800);
  advance(99);
  assert.ok(!jobs.has(centre));
  advance(1);
  assert.ok(jobs.has(centre));
  await reply(centre);
  assert.ok(manager.records.get(centre).displayed);
});

test('the first missing child prevents a zoom hold', async t => {
  const {jobs} = await zoomPastChildren(t, 3);
  assert.ok(jobs.has(centre));
});

test('a pinned district can start during a zoom hold', async t => {
  const {jobs, manager, move} = await zoomPastChildren(t);
  assert.ok(!jobs.has(centre));
  manager.pin([centre]);
  move(-1000, 1800);
  assert.ok(jobs.has(centre));
});

test('closing a scene with a zoom hold cannot start a late download', async t => {
  const {jobs, manager, advance} = await zoomPastChildren(t);
  manager.dispose();
  advance(1000);
  assert.ok(!jobs.has(centre));
});

test('continuous zoom cannot starve the covered parent', async t => {
  const {jobs, move} = await zoomPastChildren(t);
  for (let i = 0; i < 80; i++) move(-1000, 1751 + i);
  assert.ok(jobs.has(centre));
});

for (const complete of [true, false]) {
  test(`a central overview only waits behind missing coverage with all four children visible (complete=${complete})`, async t => {
    const {manager, move, assembled, reply} = fixture(t, {covered: true});
    const children = manager.records.get(centre).node.children;
    for (const key of children.slice(0, complete ? 4 : 3)) await reply(key);
    assert.equal(children.filter(k => manager.records.get(k).displayed).length, complete ? 4 : 3);
    move(-1000, 1750);
    move(-1000, 1800);
    await reply(centre);
    assert.equal(assembled.includes(centre), !complete);
    await reply(edge);
    assert.ok(assembled.includes(centre));
    if (complete) assert.ok(assembled.indexOf(edge) < assembled.indexOf(centre));
  });
}

for (const options of [{ordered: true}, {ceilingBytes: 2 ** 30}, {predictOverview: false}, {keepRecentSelections: false}]) {
  test(`prediction preserves normal assembly with ${Object.keys(options)[0]}`, async t => {
    const {manager, jobs, assembled} = fixture(t, options);
    for (const job of jobs.values()) job.reply();
    await flush();
    assert.ok(assembled.includes(edge));
    assert.equal(manager.settled(), true);
  });
}
