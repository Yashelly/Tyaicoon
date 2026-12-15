import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {buildVegetation, drawnTrees, partTrees} from '../src/vegetation.js';
import {buildStreetSpace} from '../src/street-space.js';

const project = (p) => p;
const elevation = (x, z) => z * 0.05;
const tree = (id, x, z, props) => ({
  id,
  geometry: {type: 'Point', coordinates: [x, z]},
  properties: {kind: 'tree', ...props},
});
// One instanced part per group; the level a part shows is its per-tree flags (culling happens per camera).
const shown = (mesh) => partTrees(mesh);
function bounds(mesh) {
  const box = new THREE.Box3(),
    m = new THREE.Matrix4(),
    position = new THREE.Vector3();
  mesh.getMatrixAt(0, m);
  const a = mesh.geometry.attributes.position;
  for (let i = 0; i < a.count; i++) box.expandByPoint(position.fromBufferAttribute(a, i).applyMatrix4(m));
  return box;
}

test('one feature stays selectable across detail levels and hiding the layer disables picking', () => {
  const lime = tree('lime', 0, 0, {form: 'lime', height_m: 8, crown_diameter_m: 4, trunk_diameter_m: 0.2});
  const oak = tree('oak', 230, 0, {form: 'lime', height_m: 12});
  const {vegetation, updateVegetation, pickVegetation} = buildVegetation([lime, oak], project, elevation);
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(1, 2, -3);
  updateVegetation(camera);
  const overview = vegetation.getObjectByName('lime overview');
  const twigs = vegetation.getObjectByName('lime leaf sprays');
  assert.deepEqual(shown(overview), [oak]);
  assert.deepEqual(shown(twigs), [lime]);
  assert.equal(twigs.userData.featureAt({instanceId: 0}), lime);
  const closeBounds = bounds(twigs);
  assert.ok(closeBounds.max.y < 8.5 && closeBounds.max.y > 7.5);
  assert.ok(closeBounds.max.x < 2.6 && closeBounds.min.x < -1.6);
  vegetation.updateMatrixWorld(true);
  const ray = new THREE.Raycaster(new THREE.Vector3(0, 1, -6), new THREE.Vector3(0, 0, 1));
  assert.equal(pickVegetation(ray).object.userData.featureAt(pickVegetation(ray)), lime);
  camera.position.set(0, 800, 0);
  updateVegetation(camera);
  assert.deepEqual(shown(twigs), []);
  assert.deepEqual(shown(overview), [lime, oak]);
  // Instance order follows the history (lime joined last); every instance maps back to its tree.
  assert.deepEqual(new Set([0, 1].map((instanceId) => overview.userData.featureAt({instanceId}))), new Set([lime, oak]));
  vegetation.visible = false;
  assert.equal(pickVegetation(ray), undefined);
});

test('recorded dimensions, dead wood, terrain contact, and legacy tree points', () => {
  const stump = tree('stump', 1, 4, {form: 'stump', height_m: 0.45, trunk_diameter_m: 0.7});
  const dead = tree('dead', 3, 4, {form: 'dead', height_m: 6, trunk_diameter_m: 0.22});
  const legacy = tree('old', 12, 4, {});
  const paver = () => ({height: 0.71, radius: 0.9, from: [0, 0], to: [1, 0]});
  const {vegetation} = buildVegetation([stump, dead, legacy], project, elevation, paver);
  assert.equal(shown(vegetation.getObjectByName('Trunks')).length, 3);
  assert.equal(shown(vegetation.getObjectByName('Tree pits')).length, 3);
  assert.equal(shown(vegetation.getObjectByName('dead overview')).length, 1);
  assert.equal(shown(vegetation.getObjectByName('broadleaf overview')).length, 1);
  assert.equal(vegetation.getObjectByName('stump overview'), undefined);
  const mat = new THREE.Matrix4();
  vegetation.getObjectByName('Trunks').getMatrixAt(0, mat);
  const bottom = new THREE.Vector3(0, 0, 0).applyMatrix4(mat);
  const top = new THREE.Vector3(0, 1, 0).applyMatrix4(mat);
  assert.ok(bottom.y < elevation(1, 4) + 0.71);
  assert.ok(Math.abs(top.y - (elevation(1, 4) + 0.71 + 0.45)) < 0.0001);
  assert.equal(buildStreetSpace([legacy], project, elevation).children.length, 0);
});

test('crown silhouette, bark and leaf detail depend on botanical form and remain repeatable', () => {
  const a = tree('tree a', 0, 0, {form: 'lime', height_m: 7});
  const b = tree('tree b', 2, 3, {form: 'conifer', height_m: 7});
  const render = () => {
    const model = buildVegetation([a, b], project, elevation);
    model.updateVegetation(new THREE.PerspectiveCamera());
    return model.vegetation;
  };
  const group = render(),
    rebuilt = render();
  const first = group.getObjectByName('lime leaf sprays');
  const pine = group.getObjectByName('conifer leaf sprays');
  assert.notDeepEqual(
    first.geometry.attributes.position.array.slice(0, 24),
    pine.geometry.attributes.position.array.slice(0, 24),
  );
  assert.deepEqual(first.instanceMatrix.array, rebuilt.getObjectByName('lime leaf sprays').instanceMatrix.array);
  assert.notEqual(first.material.map, pine.material.map);
  assert.ok(first.material.map.image.data.some((value, filter) => filter % 4 === 3 && value === 0));
});

test('one draw per part: a group keeps one batch per part and form, however far apart its trees are', () => {
  const features = [];
  for (let i = 0; i < 40; i++) features.push(tree('t' + i, (i % 8) * 300, Math.floor(i / 8) * 300, {form: i % 2 ? 'lime' : 'birch', height_m: 9}));
  const {vegetation, updateVegetation} = buildVegetation(features, project, elevation, () => ({height: 0, radius: 0.6, from: [0, 0], to: [1, 0]}));
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 2, 0);
  updateVegetation(camera);
  const names = vegetation.children.map((mesh) => mesh.name).sort();
  // Near detail batches are created when a form first has a near tree (no lime is near here).
  assert.deepEqual(names, ['Tree pits', 'Trunks', 'birch branches', 'birch leaf sprays', 'birch overview', 'lime overview']);
  assert.ok(vegetation.children.every((mesh) => mesh.isInstancedMesh && !mesh.frustumCulled));
  // Near detail for the tree at the camera only; everything else stays at the mid level.
  assert.deepEqual(shown(vegetation.getObjectByName('birch leaf sprays')).map((f) => f.id), ['t0']);
  assert.equal(shown(vegetation.getObjectByName('birch overview')).length, 19);
});

test('each camera draws only the trees it can see, and each cascade gets its own culled shadow copy', async () => {
  const {createCascades} = await import('../src/cascades.js');
  const features = [];
  for (let i = 0; i < 20; i++) features.push(tree('c' + i, i * 100, 0, {form: 'lime', height_m: 10}));
  const {vegetation, updateVegetation} = buildVegetation(features, project, () => 0);
  const scene = new THREE.Scene();
  const renderer = {shadowMap: {autoUpdate: false, needsUpdate: false, render() {}}};
  const cascades = createCascades(renderer, scene, {});
  scene.add(vegetation);
  const camera = new THREE.PerspectiveCamera(42, 1, 1, 5000);
  camera.position.set(-50, 20, 0);
  camera.lookAt(1000, 0, 0); // looking along the row
  camera.updateMatrixWorld(); // the renderer does this before scene.onBeforeRender
  scene.updateMatrixWorld(true);
  updateVegetation(camera);
  const crowns = vegetation.getObjectByName('lime overview');
  const copies = [0, 1, 2].map((i) => vegetation.getObjectByName('lime overview shadow ' + i));
  assert.ok(copies.every((mesh) => mesh && mesh.castShadow && mesh.userData.shadowOnly) && !crowns.castShadow);
  scene.onBeforeRender(null, scene, camera);
  assert.equal(crowns.count, 19); // the tree at the camera (x = 0) is near detail
  camera.lookAt(-1000, 0, 0); // looking away: nothing behind
  camera.updateMatrixWorld();
  scene.onBeforeRender(null, scene, camera);
  assert.equal(crowns.count, 0);
  assert.equal(crowns.visible, false);
  // A cascade's shadow copy is filled just before that cascade renders, for its own box.
  const shadowCamera = new THREE.OrthographicCamera(-150, 150, 150, -150, 0, 2000);
  shadowCamera.position.set(500, 1000, 0);
  shadowCamera.lookAt(500, 0, 0);
  shadowCamera.updateMatrixWorld();
  for (const hook of cascades.group.userData.beforeCascade) hook(1, shadowCamera);
  assert.deepEqual(drawnTrees(copies[1]).sort(), [4, 5, 6]);
  // Removed groups unhook themselves.
  vegetation.removeFromParent();
  scene.onBeforeRender(null, scene, camera);
  for (const hook of cascades.group.userData.beforeCascade) hook(1, shadowCamera);
  assert.equal(cascades.group.userData.beforeCascade.size, 0);
});

test('culling updates only the changed instances and keeps a margin before dropping a tree', () => {
  const features = [];
  for (let i = 0; i < 50; i++) features.push(tree('u' + i, i * 40, 0, {form: 'birch', height_m: 8}));
  const {vegetation, updateVegetation} = buildVegetation(features, project, () => 0);
  const scene = new THREE.Scene();
  scene.add(vegetation);
  const camera = new THREE.PerspectiveCamera(42, 1, 1, 5000);
  const look = (x) => {
    camera.position.set(x, 30, 200);
    camera.lookAt(x, 0, 0);
    camera.updateMatrixWorld();
    scene.updateMatrixWorld(true);
    scene.onBeforeRender(null, scene, camera);
  };
  camera.position.set(1000, 30, 200);
  updateVegetation(camera);
  const crowns = vegetation.getObjectByName('birch overview');
  look(1000);
  const first = new Set(drawnTrees(crowns));
  crowns.instanceMatrix.clearUpdateRanges();
  look(1010); // a small pan: a few trees change, the rest keep their slots
  const second = drawnTrees(crowns);
  assert.ok(second.length >= first.size - 1 && second.length <= first.size + 2);
  const uploaded = crowns.instanceMatrix.updateRanges.reduce((sum, r) => sum + r.count, 0) / 16;
  assert.ok(uploaded <= 4, `uploaded ${uploaded} instances`);
  // Every drawn instance holds its tree's matrix.
  const m = new THREE.Matrix4();
  second.forEach((t, slot) => {
    crowns.getMatrixAt(slot, m);
    assert.ok(Math.abs(m.elements[12] - t * 40) < 1e-6);
  });
});
