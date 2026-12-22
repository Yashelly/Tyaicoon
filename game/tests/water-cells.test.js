import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {installWater} from '../src/hydrography.js';
import {groupWaterSurfaces} from '../src/water-setup.js';

function pond(x, width = 8) {
  return {
    geometry: {type: 'Polygon', coordinates: [[[x, 0], [x + width, 0], [x + width, 8], [x, 8], [x, 0]]]},
    properties: {role: 'surface', waterType: 'lake', level: {origin: [0, 0], elevation: 0, east: 0, north: 0}},
  };
}

function view(scene, x, camera = new THREE.OrthographicCamera(-12, 12, 12, -12, 1, 150)) {
  camera.position.set(x, 100, 4);
  camera.lookAt(x, 0, 4);
  camera.updateMatrixWorld();
  scene.updateMatrixWorld();
  scene.onBeforeRender(null, scene, camera, null);
  return camera;
}

test('water cells follow the render camera, with original pick targets and intact pier and ferry transforms', () => {
  const scene = new THREE.Scene();
  scene.matrixAutoUpdate = false;
  const cameras = [];
  scene.onBeforeRender = function (_, root, camera) {
    assert.equal(this, scene);
    assert.equal(root, scene);
    cameras.push(camera);
  };
  const features = Array.from({length: 70}, (_, i) => pond(i * 500));
  features.push(pond(-3000, 2400),
    {properties: {role: 'pier'}, geometry: {type: 'Point', coordinates: [3, 3]}},
    {properties: {role: 'route'}, geometry: {type: 'LineString', coordinates: [[1, 2], [6, 2]]}});
  const model = {project: p => p, elevation: () => 0};
  const water = installWater({version: 1, features}, model, scene, 0, true);
  const ferry = scene.children.find(o => o.userData.inspectMoving);
  const [first, second, , , east] = water.pickable;
  const pier = water.pickable.at(-1), reach = water.pickable.at(-2);
  const original = [...water.pickable];
  groupWaterSurfaces(scene, water);
  assert.deepEqual(water.pickable, original);
  assert.equal(first.parent, second.parent);
  assert.notEqual(first.parent, east.parent);
  assert.equal(first.matrixAutoUpdate, false);
  assert.equal(reach.parent, scene);
  assert.equal(pier.parent, scene);
  assert.equal(ferry.parent, scene);
  const a = view(scene, 4);
  assert.equal(first.parent.visible, true);
  assert.equal(east.parent.visible, false);
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(), a);
  assert.equal(ray.intersectObject(first)[0].object.userData.feature, features[0]);
  water.tick(0, a);
  const start = ferry.position.clone();
  water.tick(250, a);
  assert.ok(start.distanceTo(ferry.position) > 0);
  const b = view(scene, 2004, new THREE.PerspectiveCamera(42, 1.5, 1, 200));
  assert.equal(first.parent.visible, false);
  assert.equal(east.parent.visible, true);
  scene.position.x = 2000;
  scene.updateMatrix();
  view(scene, 2004, a);
  assert.equal(first.parent.visible, true);
  assert.equal(east.parent.visible, false);
  assert.deepEqual(cameras, [a, b, a]);
});

test('a surface crossing a cell edge remains visible and tiny scenes keep their flat structure', () => {
  const scene = new THREE.Scene();
  const features = [pond(-100, 120), ...Array.from({length: 64}, (_, i) => pond(5000 + i * 50))];
  const water = installWater({version: 1, features}, {project: p => p, elevation: () => 0}, scene, 0, false);
  const [edge, caster] = water.pickable;
  caster.castShadow = true;
  const before = scene.onBeforeRender;
  groupWaterSurfaces(scene, null);
  groupWaterSurfaces(scene, {pickable: [edge]});
  assert.equal(before, scene.onBeforeRender);
  assert.equal(edge.parent, scene);
  groupWaterSurfaces(scene, water);
  view(scene, 25);
  assert.equal(edge.parent.visible, true);
  assert.equal(caster.parent, scene);
  view(scene, 50);
  assert.equal(edge.parent.visible, false);
});
