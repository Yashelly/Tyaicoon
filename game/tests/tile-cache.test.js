import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {canReuseUpload, createTileManager} from '../src/tiles.js';

test('only a quick, current overview upload can reuse a settled frame', () => {
  const record = {entry: {parent: true}, level: 2, wanted: true};
  assert.equal(canReuseUpload(record, 201, 200, 193, 20), true);
  assert.equal(canReuseUpload(record, 201, 200, 193, null), false);
  assert.equal(canReuseUpload(record, 201, 200, 193, 21), false);
  assert.equal(canReuseUpload(record, 201, 200, 192, 20), false);
  assert.equal(canReuseUpload(record, 202, 200, 195, 20), false);
  assert.equal(canReuseUpload({...record, wanted: false}, 201, 200, 193, 20), false);
  assert.equal(canReuseUpload({...record, level: 1}, 201, 200, 193, 20), false);
  const leaf = {entry: {}};
  assert.equal(canReuseUpload(leaf, 201, 200, 180, null), true);
  assert.equal(canReuseUpload(leaf, 202, 200, 180, null), false);
});

function fixture(options = {}) {
  const tiles = [0, 1].map(column => ({column, row: 0, file: column + '.json', bytes: column ? 300 : 10}));
  const manifest = {version: 3, kind: 'city-tiles', origin: [0,0], bbox: [-.01,-.01,.01,.01], tile_size_m: 500, tiles};
  const camera = new THREE.PerspectiveCamera(20, 1, 1, 200);
  let time = 0;
  const manager = createTileManager({manifest, now: () => time, budgetBytes: 12000,
    fetchJson: async () => ({version: 3, buildings: []}),
    builder: {
      async build(render, {entry}) { return {group: new THREE.Group(), bytes: entry.column ? 100 : 900}; },
      buildParent() { throw new Error('unexpected parent'); },
    }, ...options});
  async function move(x, ms) {
    time = ms;
    const target = new THREE.Vector3(x, 0, 250);
    camera.position.set(x, 100, 251);
    camera.lookAt(target);
    camera.updateMatrixWorld(true);
    manager.update(camera, target, 130);
    await manager.ready();
    assert.equal(manager.stats().failed, 0);
  }
  return {manager, move, left: manager.records.get('0,0')};
}

test('picking prefers the exact feature, then the most recently attached leaf still loaded', async () => {
  const {manager, move, left} = fixture();
  const right = manager.records.get('1,0');
  const a = {id: 'same'}, b = {id: 'same'}, common = {id: 'shared'};
  left.entry.render = {version: 3, vegetation: [a, common], geography: [{id: 'context', context: true}]};
  right.entry.render = {version: 3, buildings: [b, common], street_lighting: [{id: 0}]};
  await move(425, 0);
  await move(690, 100);
  assert.equal(manager.ownerOf(a), left);
  assert.equal(manager.ownerOf(b), right);
  assert.equal(manager.ownerOf(common), right);
  assert.equal(manager.ownerOf({...a}), right);
  assert.equal(manager.ownerOf({id: 0}), right);
  assert.equal(manager.ownerOf({id: 'context'}), undefined);
  await move(290, 200);
  await move(290, 20000);
  assert.equal(right.state, 'idle');
  assert.equal(manager.ownerOf({...b}), left);
  assert.equal(manager.ownerOf({id: 0}), undefined);
  await move(690, 20100);
  assert.equal(manager.ownerOf({...b}), right);
  manager.dispose();
  assert.equal(manager.ownerOf(a), undefined);
});

test('architecture details can resolve an owner without a picked feature', async () => {
  const spec = {target: 'arch'};
  const {manager, move, left} = fixture({
    fetchJson: async () => ({architecture: {arch: {name: 'Clock tower'}}}),
  });
  left.entry.render = {version: 3, architecture: [spec]};
  left.entry.props = 'properties.json';
  await move(425, 0);
  assert.equal(manager.detailsNow(null, spec), null);
  const details = await manager.details(null, spec);
  assert.equal(details.architecture.name, 'Clock tower');
  assert.deepEqual(manager.detailsNow(null, spec), details);
  manager.dispose();
});

test('a short reversal reuses the prepared mesh without a second upload, then releases it on expiry', async () => {
  const {manager, move, left} = fixture();
  await move(425, 0);
  const mesh = left.result.group;
  await move(690, 100);
  assert.equal(left.displayed, false);
  await move(425, 8300);
  assert.equal(left.result.group, mesh);
  assert.equal(manager.stats().preparedReturns, 1);
  assert.equal(manager.stats().rebuilt, 0);
  await move(690, 8400);
  await move(690, 20300);
  assert.equal(left.state, 'idle');
  manager.dispose();
});

test('independent desktop GPU and heap budgets protect complementary tiles and respond to pressure', async () => {
  const {manager, move, left} = fixture({unloadFactor: 100, budgetBytes: 1050});
  await move(425, 0);
  await move(690, 5000);
  assert.equal(manager.stats().gpuBytes, 1000);
  assert.equal(manager.stats().heapBytes, 930);
  assert.equal(manager.totalBytes(), 1000);
  manager.setBudget(690);
  assert.equal(left.state, 'idle');
  assert.equal(manager.totalBytes(), 900);
  manager.dispose();
});

// Each close-up shows one leaf. Keep the others in range to isolate
// memory pressure and the idle wake from distance-based eviction.
function street(t, options = {}) {
  const tiles = [0,1,2,3].map(column => ({column, row: 0, file: column + '.json'}));
  const manifest = {version: 3, kind: 'city-tiles', origin: [0,0], bbox: [-.01,-.01,.01,.01], tile_size_m: 500, tiles};
  let now = 0;
  const {manager, move} = fixture({manifest, now: () => now, unloadFactor: 100, budgetBytes: 4000,
    builder: {
      async build() { return {group: new THREE.Group(), bytes: 900}; },
      buildParent() { throw new Error('unexpected parent'); },
    }, ...options});
  t.after(() => manager.dispose());
  const view = async (column, ms) => {
    now = ms;
    await move(250 + column * 500, ms);
    manager.tickFades(ms + 500);
  };
  const due = ms => { now = ms; return manager.releaseDue(); };
  const keys = () => manager.loaded().map(r => r.column).sort();
  return {manager, view, due, keys};
}

test('a rest starts at the last camera move and releases only one spare tile per wake', async t => {
  const {manager, view, due, keys} = street(t);
  await view(0, 0);
  await view(1, 90000);
  await view(2, 98000);
  await view(2, 110000);
  assert.deepEqual(keys(), [0,1,2]);
  assert.equal(due(117999), false);
  assert.equal(due(118000), true);
  await view(2, 118000);
  assert.deepEqual(keys(), [1,2]);
  assert.equal(due(118099), false);
  assert.equal(due(118100), true);
  await view(2, 118100);
  assert.deepEqual(keys(), [2]);
  assert.equal(due(250000), false);
  assert.equal(manager.records.get('2,0').displayed, true);
});

test('pinning a hidden tile postpones trimming until it is released', async t => {
  const {manager, view, due, keys} = street(t);
  await view(0, 0);
  manager.pin(['0,0']);
  await view(1, 1000);
  await view(1, 31000);
  assert.deepEqual(keys(), [0,1]);
  assert.equal(due(32000), false);
  manager.unpin();
  assert.equal(due(32000), true);
  await view(1, 32000);
  assert.deepEqual(keys(), [1]);
});

test('a small spare fits the idle reserve and other cache policies keep their original idle rules', async t => {
  for (const options of [{budgetBytes: 4500}, {ordered: true}, {ceilingBytes: 5000}, {keepRecentSelections: false},
    {trimAtRest: false}, {trimAtRest: true, idleUnloadMs: 120000}, {trimAtRest: true, panRelease: true}]) {
    const {view, due, keys} = street(t, options);
    await view(0, 0);
    await view(1, 500);
    await view(1, 30500);
    assert.deepEqual(keys(), [0,1]);
    assert.equal(due(90000), false);
  }
});

test('idle trimming works independently of the desktop turn cache on browsers without a RAM signal', async t => {
  const {view, due, keys} = street(t, {keepRecentSelections: false, trimAtRest: true});
  await view(0, 0);
  await view(1, 1000);
  assert.deepEqual(keys(), [0,1]);
  assert.equal(due(20999), false);
  assert.equal(due(21000), true);
  await view(1, 21000);
  assert.deepEqual(keys(), [1]);
});

test('the idle reserve keeps a neighbouring street over a more recent distant one', async t => {
  const {manager, view, due, keys} = street(t, {budgetBytes: 8000});
  await view(1, 0);
  const group = manager.records.get('1,0').result.group;
  await view(3, 1000);
  await view(0, 2000);
  assert.equal(due(22000), true);
  await view(0, 22000);
  assert.deepEqual(keys(), [0,1]);
  assert.equal(due(60000), false);
  await view(1, 61000);
  assert.equal(manager.records.get('1,0').result.group, group);
  assert.equal(manager.stats().rebuilt, 0);
  assert.equal(manager.stats().preparedReturns, 1);
});

test('resuming a pan cancels the next idle release and reuses the hidden tile', async t => {
  const {manager, view, due, keys} = street(t);
  await view(0, 0);
  await view(1, 1000);
  await view(2, 2000);
  await view(2, 22000);
  assert.deepEqual(keys(), [1,2]);
  await view(1, 22050);
  assert.equal(due(22100), false);
  assert.equal(manager.stats().preparedReturns, 1);
  assert.equal(due(42050), true);
});

test('a late fade cannot swallow the last idle release wake', async t => {
  const {manager, view, due, keys} = street(t);
  await view(0, 0);
  const old = globalThis.__hlodFadeSeconds;
  t.after(() => {
    if (old === undefined) delete globalThis.__hlodFadeSeconds;
    else globalThis.__hlodFadeSeconds = old;
  });
  globalThis.__hlodFadeSeconds = 21;
  await view(1, 1000);
  assert.equal(manager.records.get('0,0').fadingOn, true);
  await view(1, 21000);
  assert.deepEqual(keys(), [0,1]);
  assert.equal(due(21100), true);
  manager.tickFades(22000);
  await view(1, 22100);
  assert.deepEqual(keys(), [1]);
  assert.equal(due(22200), false);
});

test('a long move, a finite ceiling, deterministic captures and disabled retention release distant tiles immediately', async () => {
  for (const options of [{}, {ceilingBytes: 100000}, {ordered: true}, {keepRecentSelections: false}]) {
    const {manager, move, left} = fixture(options);
    await move(425, 0);
    await move(Object.keys(options).length ? 690 : 940, 100);
    assert.equal(left.state, 'idle');
    manager.dispose();
  }
});

test('a late upload rejection cannot evict the replacement after a turn', async () => {
  let fail;
  const {manager, move, left} = fixture({
    prepare(record) {
      if (!record.column && !fail) return new Promise((resolve, reject) => { fail = reject; });
    },
  });
  const first = move(425, 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(left.prepared, false);
  await move(940, 100);
  await first;
  assert.equal(left.state, 'idle');
  await move(425, 200);
  const current = left.result;
  fail(new DOMException('Stale upload', 'AbortError'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(left.result, current);
  assert.equal(left.prepared, true);
  assert.equal(manager.stats().rebuilt, 1);
  manager.dispose();
});

test('an attached texture and fixed light field count toward the GPU budget after upload', async () => {
  const {manager, move} = fixture({
    builder: {
      async build() { return {group: new THREE.Group(), lightField: {pixels: new Uint8Array(64)}}; },
      buildParent() { throw new Error('unexpected parent'); },
    },
    onChange({type, record}) {
      if (type !== 'added') return;
      const map = new THREE.DataTexture(new Uint8Array(256), 8, 8);
      record.result.group.add(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({map})));
      record.result.lightField.pixels = null;
    },
    prepare(record) { record.result.group.children[0].material.map.image.data = null; },
  });
  await move(425, 0);
  assert.equal(manager.stats().gpuBytes, 320);
  assert.equal(manager.stats().heapBytes, 30);
  manager.dispose();
});

test('turning away cancels posted downloads but preserves runtime merges', async () => {
  for (const baked of [false, true]) {
    const tiles = Array.from({length: 6}, (_, column) => ({column, row: 0, file: column + '.json'}));
    const manifest = {version: 3, kind: 'city-tiles', origin: [0,0], bbox: [-.01,-.01,.01,.01], tile_size_m: 500, tiles};
    let active, finish;
    const manager = createTileManager({manifest, builder: {
      buildParent(spec, {signal, onPosted}) {
        active = signal;
        onPosted(baked);
        return new Promise(resolve => { finish = resolve; });
      },
    }});
    const camera = new THREE.PerspectiveCamera(20, 1, 1, 1400);
    camera.userData.viewportHeight = 1;
    const point = x => {
      const target = new THREE.Vector3(x, 0, 250);
      camera.position.set(x, 900, 251);
      camera.lookAt(target);
      camera.updateMatrixWorld(true);
      manager.update(camera, target, 1200);
    };
    assert.equal(manager.parentView(), false);
    point(500);
    assert.equal(manager.parentView(), true);
    assert.equal(active.aborted, false);
    point(-2500);
    assert.equal(manager.parentView(), false);
    assert.equal(active.aborted, baked);
    finish({group: new THREE.Group()});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(manager.stats().built, Number(!baked));
    manager.dispose();
  }
});

test('a known destination prioritizes six nearby blocks without changing the displayed view', async () => {
  const tiles = Array.from({length: 9}, (_, i) => ({column: i % 3, row: Math.floor(i / 3), file: i + '.json'}));
  const manifest = {version: 3, kind: 'city-tiles', origin: [0,0], bbox: [-.01,-.01,.01,.01], tile_size_m: 500, tiles};
  const camera = new THREE.PerspectiveCamera(90, 1, 1, 1600);
  camera.userData.viewportHeight = 3000;
  const target = new THREE.Vector3(250, 0, 250);
  camera.position.set(250, 80, 251);
  camera.lookAt(target);
  camera.updateMatrixWorld(true);
  const goal = {target: {x: 750, y: 0, z: 750}, distance: 650, polar: .01, azimuth: 0};
  for (const [options, expected] of [[{}, 6], [{keepRecentSelections: false}, 4], [{ordered: true}, 0]]) {
    const {manager} = fixture({manifest, ...options});
    manager.update(camera, target, 100, goal);
    await manager.ready();
    assert.equal(manager.parentView(), false);
    assert.deepEqual(manager.wanted().map(record => record.key), ['0,0']);
    const priority = [...manager.records.values()].filter(record => manager.uploadPriority(record) < 0);
    assert.equal(priority.length, expected);
    assert.ok(priority.every(record => !record.entry.parent));
    manager.dispose();
  }
});

test('a tile dropped twice by a weak connection still arrives, and a missing one is not asked for forever', async () => {
  for (const [failures, built, requests] of [[2, 1, 3], [Infinity, 0, 7]]) {
    let asked = 0;
    const errors = console.error;
    console.error = () => {};
    const {manager} = fixture({retryFailedMs: 1, fetchJson: async () => {
      if (asked++ < failures) throw new TypeError('Failed to fetch');
      return {version: 3, buildings: []};
    }});
    try {
      const camera = new THREE.PerspectiveCamera(20, 1, 1, 200), target = new THREE.Vector3(250, 0, 250);
      camera.position.set(250, 100, 251);
      camera.lookAt(target);
      camera.updateMatrixWorld(true);
      manager.update(camera, target, 130);
      // Six retries wait 1 + 2 + ... + 32 ms; leave room for a seventh that must not come.
      await new Promise(resolve => setTimeout(resolve, 400));
      assert.equal(manager.stats().built, built);
      assert.equal(asked, requests);
    } finally {
      console.error = errors;
      manager.dispose();
    }
  }
});

test('a disposed manager asks for nothing more', async () => {
  let asked = 0;
  const errors = console.error;
  console.error = () => {};
  const {manager} = fixture({retryFailedMs: 1, fetchJson: async () => { asked++; throw new TypeError('Failed to fetch'); }});
  try {
    const camera = new THREE.PerspectiveCamera(20, 1, 1, 200), target = new THREE.Vector3(250, 0, 250);
    camera.position.set(250, 100, 251);
    camera.lookAt(target);
    camera.updateMatrixWorld(true);
    manager.update(camera, target, 130);
    await manager.ready();
    manager.dispose();
    assert.equal(asked, 1);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(asked, 1);
  } finally {
    console.error = errors;
  }
});

test('a tile that arrived has all its tries again on the next visit', async () => {
  let asked = 0, time = 0;
  const errors = console.error;
  console.error = () => {};
  // Requests 1 to 6 and the first one of the second visit are dropped.
  const {manager, left} = fixture({retryFailedMs: 1, keepRecentSelections: false, now: () => time, fetchJson: async url => {
    if (url.endsWith('0.json') && (++asked < 7 || asked === 8)) throw new TypeError('Failed to fetch');
    return {version: 3, buildings: []};
  }});
  const camera = new THREE.PerspectiveCamera(20, 1, 1, 200);
  const look = (x, ms) => {
    time = ms;
    const target = new THREE.Vector3(x, 0, 250);
    camera.position.set(x, 100, 251);
    camera.lookAt(target);
    camera.updateMatrixWorld(true);
    manager.update(camera, target, 130);
  };
  const until = async done => {
    for (let k = 0; k < 400 && !done(); k++) await new Promise(resolve => setTimeout(resolve, 5));
  };
  try {
    look(250, 0);
    await until(() => left.state === 'built');
    assert.equal(asked, 7);
    look(850, 60000);
    await manager.ready();
    assert.equal(left.state, 'idle');
    look(250, 120000);
    await until(() => asked >= 9 && left.state === 'built');
    assert.equal(asked, 9);
    assert.equal(left.state, 'built');
    assert.equal(manager.stats().retried, 7);
  } finally {
    console.error = errors;
    manager.dispose();
  }
});

test('a tile counts from where its content reaches, not only from its square', async () => {
  const tiles = [0, 1].map(column => ({column, row: 0, file: column + '.json', bytes: 10}));
  // A street of the second tile (x 500..1000) runs back to about x 220, into the view of a camera over the first.
  tiles[1].content_bounds = [.002, -.0045, .009, 0];
  for (const [content_bounds, expected] of [[undefined, 1], [tiles[1].content_bounds, 2]]) {
    const {manager, move} = fixture({manifest: {version: 3, kind: 'city-tiles', origin: [0,0], bbox: [-.01,-.01,.01,.01],
      tile_size_m: 500, tiles: [tiles[0], {...tiles[1], content_bounds}]}});
    await move(250, 0);
    assert.equal(manager.stats().built, expected);
    assert.deepEqual(manager.records.get('1,0').square, [500, 0, 1000, 500]);
    manager.dispose();
  }
});

// The last 1 km merge completes after the camera has zoomed out to
// its 2 km district. An older street was visible before the zoom.
async function lateNeighbourhood(t, {holdDistrict = false, focus = 250} = {}) {
  const tiles = Array.from({length: 16}, (_, i) => ({column: i % 4, row: i >> 2, file: i + '.json'}));
  tiles.push({column: 16, row: 0, file: 'remote.json'});
  const manifest = {version: 3, kind: 'city-tiles', origin: [0,0], bbox: [-.01,-.01,.01,.01], tile_size_m: 500, tiles};
  const camera = new THREE.PerspectiveCamera(90, 1, 1, 5000);
  camera.userData.viewportHeight = 2000;
  let time = 0, finish;
  const delayed = new Promise(resolve => { finish = resolve; });
  const district = Promise.withResolvers();
  const build = () => ({group: new THREE.Group(), bytes: 100});
  const {manager} = fixture({manifest, now: () => time, predictOverview: true, builder: {
    build,
    async buildParent({level, column, row}, {onPosted}) {
      onPosted(false);
      if (level === 1 && column === 1 && row === 1) await delayed;
      if (level === 2 && holdDistrict) await district.promise;
      return build();
    },
  }});
  t.after(() => manager.dispose());
  function move(x, height, ms) {
    time = ms;
    const target = new THREE.Vector3(x, 0, x);
    camera.position.set(x, height, x + 1);
    camera.lookAt(target);
    camera.updateMatrixWorld(true);
    manager.update(camera, target, height === 100 ? 180 : 3500);
  }
  move(focus, 100, 0);
  await manager.ready();
  const street = manager.records.get('0,0');
  if (!holdDistrict) assert.ok(street.displayed);
  move(1000, 1200, 2700);
  await new Promise(resolve => setImmediate(resolve));
  const late = manager.records.get('L1:1,1');
  assert.ok(late.merging);
  move(1000, 1650, 2900);
  if (!holdDistrict) {
    await manager.ready();
    assert.ok(manager.records.get('L2:0,0').displayed);
  }
  finish();
  await new Promise(resolve => setImmediate(resolve));
  if (holdDistrict) return {manager, late, release: district.resolve};
  assert.ok(late.prepared && !late.everShown);
  assert.equal(manager.totalBytes(), 600);
  return {manager, move, street, late};
}

test('a late intermediate level only replaces streets if their coverage is incomplete', async t => {
  for (const focus of [1500, 1250]) {
    const {manager, late, release} = await lateNeighbourhood(t, {holdDistrict: true, focus});
    const complete = focus === 1500;
    assert.ok(late.prepared);
    assert.equal(Boolean(late.displayed), !complete);
    assert.equal(late.node.children.every(key => manager.records.get(key).displayed), complete);
    release();
    await manager.ready();
    assert.ok(manager.records.get('L2:0,0').displayed);
    assert.ok(!late.displayed);
  }
});

test('under pressure a late merge behind a displayed district yields before a street on the return path', async t => {
  const {manager, move, street, late} = await lateNeighbourhood(t);
  const original = street.result;
  move(1000, 1650, 4200);
  manager.setBudget(480); // The turn allowance still fits all six groups.
  assert.equal(late.state, 'built');
  manager.setBudget(420);
  assert.equal(late.state, 'idle');
  assert.equal(manager.totalBytes(), 500);
  move(250, 100, 4300);
  await manager.ready();
  assert.equal(street.result, original);
  assert.equal(manager.stats().rebuilt, 0);
});

test('a pinned late merge stays in the cache even when a coarser district is displayed', async t => {
  const {manager, move, late} = await lateNeighbourhood(t);
  move(1000, 1650, 4200);
  manager.pin([late.key]);
  manager.setBudget(420);
  assert.equal(late.state, 'built');
  assert.equal(manager.totalBytes(), 500);
});

// Four adjacent leaves, plus a remote fifth tile so the quadtree has a parent.
// The parent finishes uploading during the return towards the same four leaves.
async function zoomReturn(t, options = {}, partial = false) {
  const tiles = [[0,0], [1,0], [0,1], [1,1], [12,12]].map(([column, row]) =>
    ({column, row, file: column + '-' + row + '.json', bytes: 10}));
  const camera = new THREE.PerspectiveCamera(90, 1, 1, 3000);
  camera.userData.viewportHeight = 2000;
  const target = new THREE.Vector3(500, 0, 500);
  let time = 0, release;
  const delayed = new Promise(resolve => { release = resolve; });
  const build = async () => ({group: new THREE.Group(), bytes: 100});
  const {manager} = fixture({
    manifest: {version: 3, kind: 'city-tiles', origin: [0,0], bbox: [-.01,-.01,.01,.01], tile_size_m: 500, tiles},
    builder: {build, buildParent: build},
    prepare: record => record.entry.parent ? delayed : undefined,
    budgetBytes: 512 * 1024 ** 2, now: () => time, ...options,
  });
  t.after(() => manager.dispose());
  function move(height, ms) {
    time = ms;
    camera.position.copy(target);
    camera.position.y = height;
    camera.position.z++;
    camera.lookAt(target);
    camera.updateMatrixWorld(true);
    manager.update(camera, target, 2500);
  }
  if (partial) target.set(150, 0, 150);
  move(90, 0);
  await manager.ready();
  manager.tickFades(500);
  const shown = () => manager.loaded().filter(r => r.displayed).map(r => r.key).sort();
  const detail = shown();
  assert.equal(detail.length, partial ? 1 : 4);
  target.set(500, 0, 500);
  move(1600, 600);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(manager.wanted().map(r => r.key), ['L1:0,0']);
  move(1400, 700);
  release();
  await manager.ready();
  assert.equal(manager.records.get('L1:0,0').prepared, true);
  return {manager, move, shown, detail};
}

test('zooming back keeps complete detail when a late parent would immediately fade out again', async t => {
  const {manager, move, shown, detail} = await zoomReturn(t);
  assert.deepEqual(shown(), detail);
  assert.equal(manager.tickFades(750), true);
  move(90, 800);
  assert.equal(manager.tickFades(810), false);
  assert.deepEqual(shown(), detail);
  assert.equal(manager.records.get('L1:0,0').everShown, undefined);
});

test('a stopped camera releases a deferred parent without another update', async t => {
  const {manager, shown, detail} = await zoomReturn(t);
  assert.equal(manager.tickFades(879), true);
  assert.deepEqual(shown(), detail);
  assert.equal(manager.tickFades(880), true);
  assert.deepEqual(shown(), ['L1:0,0']);
  assert.equal(manager.tickFades(1250), false);
  assert.equal(manager.fadingBoxes().length, 5);
});

test('an outward reversal and incomplete coverage allow the parent immediately', async t => {
  const full = await zoomReturn(t);
  full.move(1500, 730);
  assert.deepEqual(full.shown(), ['L1:0,0']);
  const partial = await zoomReturn(t, {}, true);
  assert.deepEqual(partial.shown(), ['L1:0,0']);
});

test('ordered and memory-limited views keep their normal handoff', async t => {
  for (const options of [{ordered: true}, {ceilingBytes: 1024 ** 3}, {keepRecentSelections: false}]) {
    const {shown} = await zoomReturn(t, options);
    assert.deepEqual(shown(), ['L1:0,0']);
  }
});

test('a parent that may not be drawn still opens for a child that reaches near', () => {
  const tiles = [0, 1, 2, 3, 4].map(column => ({column, row: 0, file: column + '.json', bytes: 10}));
  tiles[2].content_bounds = [.002, -.0045, .014, 0];
  const camera = new THREE.PerspectiveCamera(42, 1, 1, 5000), target = new THREE.Vector3(250, 0, 250);
  camera.position.set(250, 100, 251);
  camera.lookAt(target);
  camera.updateMatrixWorld(true);
  camera.userData.viewportHeight = 1000;
  for (const maxParentLevel of [0, 1]) {
    const {manager} = fixture({maxParentLevel, ceilingBytes: 192 * 2 ** 20,
      manifest: {version: 3, kind: 'city-tiles', origin: [0,0], bbox: [-.02,-.02,.02,.02], tile_size_m: 500, tiles},
      builder: {prefetch() {}, build() {}, buildParent() {}}});
    assert.deepEqual(manager.prefetchFor(camera, target, 700), ['0,0', '2,0']);
    manager.dispose();
  }
});
