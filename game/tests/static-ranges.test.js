import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {installStaticRanges, intersectRoof} from '../src/static-ranges.js';

const run = 128 * 3;
const full = {start: 0, count: Infinity};

function road(xs, indexed = false, tail = 0) {
  const positions = [], indices = [];
  for (const [i, x] of xs.entries()) {
    const n = i === xs.length - 1 && tail ? tail : 128;
    for (let j = 0; j < n; j++) {
      if (!indexed || !j) positions.push(x - .5, -.5, 0, x + .5, -.5, 0, x, .5, 0);
      if (indexed) indices.push(3 * i, 3 * i + 1, 3 * i + 2);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  if (indexed) geometry.setIndex(indices);
  return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({side: THREE.DoubleSide}));
}

function draw(mesh, x = 0, material = mesh.material) {
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .1, 100);
  camera.position.set(x, 0, 5);
  return drawWithCamera(mesh, camera, material);
}

function drawWithCamera(mesh, camera, material = mesh.material) {
  camera.updateMatrixWorld();
  const args = [null, null, camera, mesh.geometry, material, null];
  mesh.onBeforeRender(...args);
  const range = {...mesh.geometry.drawRange};
  mesh.onAfterRender(...args);
  return range;
}

// WebGLShadowMap passes the viewer and the light's camera in separate slots.
function shadow(mesh, x, depth = new THREE.MeshDepthMaterial(), group = null) {
  const eye = new THREE.OrthographicCamera(-1, 1, 1, -1, .1, 100);
  eye.position.set(0, 0, 5);
  eye.updateMatrixWorld();
  const light = eye.clone();
  light.position.x = x;
  light.updateMatrixWorld();
  const args = [null, mesh, eye, light, mesh.geometry, depth, group];
  mesh.onBeforeShadow(...args);
  const range = {...mesh.geometry.drawRange};
  mesh.onAfterShadow(...args);
  return range;
}

// Exercise the actual idle queue, including partial work and cancellation.
function idle(t) {
  const previous = globalThis.requestIdleCallback;
  const callbacks = [];
  globalThis.requestIdleCallback = cb => callbacks.push(cb);
  const step = () => callbacks.shift()({timeRemaining: () => 0});
  const drain = () => { while (callbacks.length) step(); };
  t.after(() => {
    drain();
    if (previous) globalThis.requestIdleCallback = previous;
    else delete globalThis.requestIdleCallback;
  });
  return {callbacks, step, drain};
}

test('roof probes finish partial idle work and preserve the original faces and render range', t => {
  const {step, drain} = idle(t);
  for (const indexed of [true,false]) {
    const xs = Array.from({length: 50}, (_,i) => i === 1 || i === 49 ? 0 : 20);
    const mesh = road(xs, indexed, 3);
    mesh.rotation.x = -Math.PI / 2;
    mesh.scale.set(2, 1, 3);
    mesh.position.set(6, 8, 2);
    mesh.updateMatrixWorld();
    const ray = new THREE.Raycaster(new THREE.Vector3(6, 20, 2), new THREE.Vector3(0, -1, 0), 0, 12);
    const original = mesh.geometry.drawRange;
    const compare = () => {
      const hits = [];
      intersectRoof(mesh, ray, hits);
      assert.equal(mesh.geometry.drawRange, original);
      const signature = hit => [hit.faceIndex,hit.distance];
      assert.deepEqual(hits.map(signature),ray.intersectObject(mesh, false).map(signature));
      return hits.length;
    };
    installStaticRanges(mesh);
    step();
    assert.equal(compare(), 131);
    drain();
    assert.equal(compare(), 131);
    ray.far = 11;
    assert.equal(compare(), 0);
    ray.far = 20;
    mesh.layers.set(1);
    assert.equal(compare(), 0);
    mesh.layers.set(0);
    mesh.geometry.setDrawRange(run,3);
    assert.equal(compare(), 1);
  }
});

test('changing a position invalidates the cached bounds for roof probes', () => {
  const mesh = road(Array(10).fill(20),true);
  const ray = new THREE.Raycaster(new THREE.Vector3(0,0,1), new THREE.Vector3(0,0,-1));
  const hits = [];
  intersectRoof(mesh,ray,hits);
  assert.equal(hits.length,0);
  mesh.geometry.translate(-20,0,0);
  intersectRoof(mesh,ray,hits);
  assert.equal(hits.length,1280);
});

test('street spans follow the camera, retaining disjoint runs, original hooks and picking faces', t => {
  const {drain} = idle(t);
  const mesh = road([-20, -20, 0, 20, -20, 0, 20, 20, 20], true, 3);
  const original = mesh.geometry.drawRange, events = [];
  mesh.onBeforeRender = function () { events.push(['before', this.geometry.drawRange]); };
  mesh.onAfterRender = function () { events.push(['after', this.geometry.drawRange]); };
  const shadow = mesh.onBeforeShadow;
  installStaticRanges(mesh);
  installStaticRanges(mesh);
  drain();
  assert.deepEqual(draw(mesh), {start: run * 2, count: run * 4});
  assert.deepEqual(events, [['before', full], ['after', full]]);
  assert.equal(mesh.geometry.drawRange, original);
  assert.equal(mesh.onBeforeShadow, shadow);
  assert.deepEqual(draw(mesh, 20), {start: run * 3, count: run * 5 + 9});
  assert.equal(draw(mesh, 100).count, 0);
  const ray = new THREE.Raycaster(new THREE.Vector3(-20, 0, 5), new THREE.Vector3(0, 0, -1));
  assert.equal(ray.intersectObject(mesh)[0].faceIndex, 0);
});

test('sun cascades retain off-screen casters and restore the original range before the next pass', t => {
  const {drain} = idle(t);
  const mesh = road([-20, -20, 0, 0, 0, 20, 20, 20, 20], true, 3);
  mesh.castShadow = true;
  const original = mesh.geometry.drawRange, events = [];
  mesh.onBeforeShadow = function (_, object, eye, light, shape) {
    assert.equal(this, object);
    assert.equal(shape.drawRange, original);
    events.push(['before', eye.position.x, light.position.x]);
  };
  mesh.onAfterShadow = function (_, object, eye, light, shape) {
    assert.equal(this, object);
    assert.equal(shape.drawRange, original);
    events.push(['after', eye.position.x, light.position.x]);
  };
  installStaticRanges(mesh);
  drain();
  assert.deepEqual(shadow(mesh, 20), {start: 5 * run, count: 3 * run + 9});
  assert.deepEqual(events, [['before', 0, 20], ['after', 0, 20]]);
  assert.deepEqual(draw(mesh), {start: 2 * run, count: 3 * run});
  assert.deepEqual(shadow(mesh, -20), {start: 0, count: 2 * run});
  assert.equal(shadow(mesh, 50).count, 0);
  assert.equal(mesh.geometry.drawRange, original);
});

test('shadow range trimming leaves custom passes, shared callbacks and edited geometry alone', t => {
  const {drain} = idle(t);
  const mesh = road(Array(8).fill(20));
  mesh.castShadow = true;
  installStaticRanges(mesh);
  drain();
  assert.equal(shadow(mesh, 0).count, 0);
  mesh.geometry.setDrawRange(6, 9);
  assert.deepEqual(shadow(mesh, 0), {start: 6, count: 9});
  mesh.geometry.setDrawRange(0, Infinity);
  assert.deepEqual(shadow(mesh, 0, undefined, {start: 0, count: run}), full);
  assert.deepEqual(shadow(mesh, 0, new THREE.MeshDistanceMaterial()), full);
  assert.deepEqual(shadow(mesh, 0, new THREE.MeshDepthMaterial({wireframe: true})), full);
  assert.deepEqual(shadow(mesh, 0, new THREE.MeshDepthMaterial({displacementMap: new THREE.Texture()})), full);
  const depth = new THREE.MeshDepthMaterial();
  depth.onBeforeCompile = () => {};
  assert.deepEqual(shadow(mesh, 0, depth), full);
  for (const key of ['customDepthMaterial', 'customDistanceMaterial']) {
    mesh[key] = new THREE.MeshDepthMaterial();
    assert.deepEqual(shadow(mesh, 0), full);
    mesh[key] = undefined;
  }
  const highlight = mesh.clone();
  highlight.onBeforeShadow = mesh.onBeforeShadow;
  highlight.onAfterShadow = mesh.onAfterShadow;
  assert.deepEqual(shadow(highlight, 0), full);
  mesh.material.userData.extraUnits = true;
  assert.deepEqual(shadow(mesh, 0), full);
  delete mesh.material.userData.extraUnits;
  mesh.geometry.attributes.position.needsUpdate = true;
  assert.deepEqual(shadow(mesh, 0), full);
});

test('panning and tilting a perspective camera retains every intersecting triangle', t => {
  const {drain} = idle(t);
  const mesh = road(Array.from({length: 50}, (_, i) => (i - 25) * 5), true);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(1230, 40, -200);
  mesh.updateMatrixWorld();
  installStaticRanges(mesh);
  drain();
  const camera = new THREE.PerspectiveCamera(42, 2200 / 1200, 1, 5000);
  const triangle = new THREE.Triangle();
  const frustum = new THREE.Frustum(), clip = new THREE.Matrix4();
  const position = mesh.geometry.attributes.position;
  let visible = 0, trimmed = 0;
  for (let x = 1100; x <= 1360; x += 10) {
    camera.position.set(x, 45 + (x % 41), -175);
    camera.lookAt(x, 40, -200);
    const range = drawWithCamera(mesh, camera);
    frustum.setFromProjectionMatrix(clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    if (range.count < mesh.geometry.index.count) trimmed++;
    // Each run in this fixture repeats one indexed triangle.
    for (let i = 0; i < 50; i++) {
      triangle.setFromAttributeAndIndices(position, i * 3, i * 3 + 1, i * 3 + 2);
      const box = new THREE.Box3().setFromPoints([triangle.a, triangle.b, triangle.c]).applyMatrix4(mesh.matrixWorld);
      if (!frustum.intersectsBox(box)) continue;
      visible++;
      assert.ok(i * run >= range.start && (i + 1) * run <= range.start + range.count);
    }
  }
  assert.ok(visible > 0 && trimmed > 0);
});

test('tile transforms and triangles crossing the view with all vertices outside are conservative', t => {
  const {drain} = idle(t);
  const mesh = road(Array(8).fill(20));
  const p = mesh.geometry.attributes.position;
  p.setXYZ(3 * run, -4, -4, 0);
  p.setXYZ(3 * run + 1, 4, -4, 0);
  p.setXYZ(3 * run + 2, 0, 4, 0);
  const tile = new THREE.Group();
  tile.add(mesh);
  tile.rotation.z = Math.PI / 2;
  tile.position.x = 100;
  tile.updateMatrixWorld();
  installStaticRanges(tile);
  drain();
  assert.deepEqual(draw(mesh, 100), {start: run * 3, count: run});
  assert.equal(draw(mesh, 0).count, 0);
});

test('temporary upload ranges, replacement materials, copied hooks and edited buffers are respected', t => {
  const {drain} = idle(t);
  const mesh = road(Array(8).fill(20), true);
  installStaticRanges(mesh);
  drain();
  assert.equal(draw(mesh).count, 0);
  mesh.geometry.setDrawRange(0, 0);
  assert.deepEqual(draw(mesh), {start: 0, count: 0});
  mesh.geometry.setDrawRange(9, 60);
  assert.deepEqual(draw(mesh), {start: 9, count: 60});
  mesh.geometry.setDrawRange(0, Infinity);
  assert.deepEqual(draw(mesh, 0, new THREE.ShaderMaterial()), full);
  const highlight = mesh.clone();
  highlight.onBeforeRender = mesh.onBeforeRender;
  assert.deepEqual(draw(highlight), full);
  mesh.geometry.index.needsUpdate = true;
  assert.deepEqual(draw(mesh), full);
});

test('one shared idle queue leaves incomplete and evicted tiles untouched', t => {
  const {callbacks, step, drain} = idle(t);
  const large = road(Array(48).fill(20)), other = road(Array(8).fill(20));
  installStaticRanges(large);
  installStaticRanges(other);
  assert.equal(callbacks.length, 1);
  step();
  assert.deepEqual(draw(large), full);
  large.geometry.dispose();
  drain();
  assert.deepEqual(draw(large), full);
  assert.equal(draw(other).count, 0);
  other.geometry.attributes.position.needsUpdate = true;
  assert.deepEqual(draw(other), full);
});

test('deformed, instanced, dynamic and small geometry never enters the queue', t => {
  const {callbacks} = idle(t);
  const group = new THREE.Group();
  const make = () => road(Array(8).fill(20));
  const land = make(), displaced = make(), morph = make(), moving = make();
  land.material.userData.extraUnits = false;
  displaced.material.displacementMap = new THREE.Texture();
  morph.geometry.morphAttributes.position = [morph.geometry.attributes.position.clone()];
  moving.geometry.attributes.position.setUsage(THREE.DynamicDrawUsage);
  group.add(land, displaced, morph, moving, new THREE.InstancedMesh(make().geometry, moving.material, 1), road([0]));
  installStaticRanges(group);
  assert.equal(callbacks.length, 0);
});
