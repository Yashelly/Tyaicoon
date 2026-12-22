import test from 'node:test';
import assert from 'node:assert/strict';
import {PerspectiveCamera, Scene, Vector3} from 'three';
import {loadMassing} from '../src/massing.js';

// One block, seen first as a merged silhouette, then from inside its near layer.
async function view(t) {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const index = {kind: 'city-massing', version: 1, chunk_size_m: 500, chunks: [{
    key: '4,0', column: 4, row: 0, m1: {file: 'near'}, m2: {file: 'far', geometric_error_m: 5}, canopy: {file: 'trees'},
  }]};
  t.mock.method(globalThis, 'fetch', async () => ({ok: true, json: async () => index}));
  const pending = [], previous = {Worker: globalThis.Worker, location: globalThis.location};
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  globalThis.location = {href: 'http://localhost/'};
  globalThis.Worker = class {
    postMessage({id}) {
      pending.push(() => this.onmessage({data: {id, ok: true, timing: {}, built: {
        positions: new Int16Array([0,0,0, 1,0,0, 0,1,0]), colors: new Uint8Array(12), index: new Uint16Array([0,1,2]),
        vertices: 3, triangles: 1, bytes: 36, bounds: [[0,0,0], [1,1,0]],
      }}}));
    }
    terminate() {}
  };
  const mass = await loadMassing({
    manifest: {massing: {file: 'index.json'}}, baseUrl: '/scene.json', frame: {center: [0,0]},
    manager: {loaded: () => []}, renderer: {domElement: {height: 1000}}, scene: new Scene(), render() {},
    profile: {massing: {mergeBlock: 1, mergeDistance: 1300, radiusMin: 2000}},
  });
  t.after(() => mass.dispose());
  const camera = new PerspectiveCamera(45), target = new Vector3();
  function draw(x = camera.position.x) {
    camera.position.set(x, 100, 250);
    mass.frame(camera, target.set(x, 0, 250));
  }
  draw(350);
  const deliver = () => pending.splice(0).forEach(send => send());
  deliver();
  // At most one of the two kinds merges per selection.
  draw(); draw(); draw();
  const chunk = mass.chunk('4,0');
  assert.equal(chunk.shown, 'm2');
  assert.equal(mass.stats().merged.meshes, 2);
  return {mass, chunk, draw, deliver, at(ms) { now = ms; }};
}

test('one idle wake retires hidden layers and merged blocks after their last use', async t => {
  const {mass, chunk, draw, deliver, at} = await view(t);
  at(1000);
  draw(2200);
  assert.equal(chunk.shown, 'm2', 'the fallback remains visible while the near layer loads');
  const disposed = [];
  for (const slot of [chunk.layers.m2, ...Object.values(chunk.block.kinds)]) {
    slot.mesh.geometry.addEventListener('dispose', () => disposed.push(slot.mesh.name));
  }
  at(1100);
  deliver();
  draw();
  assert.equal(chunk.shown, 'm1');
  at(15999);
  assert.equal(mass.animating(), false);
  assert.deepEqual(disposed, []);
  at(16000);
  assert.equal(mass.animating(), true);
  assert.equal(mass.animating(), false, 'a deferred draw does not keep requesting frames');
  draw();
  assert.equal(disposed.length, 3);
  assert.equal(mass.stats().merged.meshes, 0);
  assert.equal(chunk.layers.m2, undefined);
  assert.ok(chunk.layers.m1.mesh.visible && chunk.layers.canopy.mesh.visible);
  at(90000);
  assert.equal(mass.animating(), false);
});

test('a return to the far view keeps the merged meshes and their hidden source geometry', async t => {
  const {mass, chunk, draw, deliver, at} = await view(t);
  const far = chunk.block.kinds.far, source = chunk.layers.m2;
  at(1000);
  draw(2200);
  deliver();
  draw();
  at(14000);
  draw(350);
  assert.ok(far.mesh.visible && !source.mesh.visible);
  at(17000);
  draw();
  assert.equal(chunk.layers.m1, undefined);
  assert.equal(chunk.layers.m2, source);
  assert.equal(chunk.block.kinds.far, far);
  assert.ok(far.mesh.visible);
  assert.equal(mass.animating(), false);
});
