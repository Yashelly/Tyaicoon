import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {computeVegetation, drawnTrees, makeVegetation, packVegetation, partTrees, streamedVegetation, vegetationResources} from '../src/vegetation.js';

function grove() {
  // Five compact runs and a short tail in one tile.
  const trees = Array.from({length: 333}, (_, i) => ({
    id: 'lime' + i,
    geometry: {type: 'Point', coordinates: [100 * Math.floor(i / 64) + 3 * (i % 8), 3 * (Math.floor(i / 8) % 8)]},
    properties: {kind: 'tree', form: 'lime', height_m: 8 + i % 5},
  }));
  const cells = computeVegetation(trees, p => p, () => 0, undefined, {cellSize: 1000});
  const {vegetation, updateVegetation} = makeVegetation(cells);
  const scene = new THREE.Scene(), sun = new THREE.Group();
  sun.name = 'sun-cascades';
  sun.userData.beforeCascade = new Set();
  scene.add(vegetation, sun);
  function draw(view, shadow) {
    view.updateMatrixWorld();
    shadow.updateMatrixWorld();
    updateVegetation(view);
    scene.onBeforeRender(null, scene, view);
    for (const hook of sun.userData.beforeCascade) hook(0, shadow);
  }
  return {draw, entries: cells[0].entries, mesh: name => vegetation.getObjectByName('lime ' + name)};
}

// Scalar reference for the original per-tree pass. Keep the same exit margin,
// swap-removals and ordered joins so a picking ID must match in every slot.
function reference(spheres, order, camera) {
  const frustum = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  const joining = [];
  spheres.forEach(({center, radius}, id) => {
    const slot = order.indexOf(id);
    const visible = frustum.intersectsSphere(new THREE.Sphere(center, radius + (slot >= 0 ? 20 : 0)));
    if (visible && slot < 0) joining.push(id);
    if (!visible && slot >= 0) {
      order[slot] = order.at(-1);
      order.pop();
    }
  });
  order.push(...joining);
}

test('block culling matches per-tree visibility, order and picking for independent camera passes', () => {
  const {draw, entries, mesh} = grove();
  const view = new THREE.PerspectiveCamera(42, 1.4, 1, 1500);
  const shadow = new THREE.OrthographicCamera(-100, 100, 100, -100, 1, 1000);
  const spheres = entries.map(({matrix}) => {
    const s = mesh('overview').geometry.boundingSphere.clone().applyMatrix4(matrix);
    s.center.set(...s.center.toArray().map(Math.fround));
    s.radius = Math.fround(s.radius);
    return s;
  });
  const mainOrder = entries.map((_, i) => i), shadowOrder = [];
  for (const x of [70, 71, 83, 106, 170, 172, 300, 505, 9000, 508, 305, 110, 75]) {
    view.position.set(x, 140, 210);
    view.lookAt(x + 33, 5, 0);
    shadow.position.set(510 - x, 0, 300);
    draw(view, shadow);
    for (const [part, camera, order] of [[mesh('overview'), view, mainOrder], [mesh('overview shadow 0'), shadow, shadowOrder]]) {
      reference(spheres, order, camera);
      assert.deepEqual(drawnTrees(part), order);
      order.forEach((i, instanceId) => {
        assert.equal(part.userData.featureAt({instanceId}), entries[i].feature);
        assert.equal(part.instanceMatrix.array[instanceId * 16 + 12], entries[i].x);
      });
    }
  }
});

test('fully visible blocks track detail changes even with a stationary shadow camera', () => {
  const {draw, mesh} = grove();
  const view = new THREE.OrthographicCamera(-1000, 1000, 1000, -1000, 1, 2000);
  const shadow = view.clone();
  shadow.position.z = 300;
  for (const [x, z] of [[0, 300], [0, 55], [100, 55], [101, 55], [500, 300], [500, 55]]) {
    view.position.set(x, 5, z);
    draw(view, shadow);
    for (const name of ['overview', 'branches']) {
      if (!mesh(name)) continue;
      const expected = new Set(partTrees(mesh(name)));
      for (const part of [mesh(name), mesh(name + ' shadow 0')]) {
        assert.equal(part.count, expected.size);
        for (let instanceId = 0; instanceId < part.count; instanceId++) {
          assert.ok(expected.has(part.userData.featureAt({instanceId})));
        }
      }
    }
    if (z === 55) assert.ok(mesh('branches').count > 0);
  }
});

test('packed bounds use source precision at the frustum edge for interleaved tree forms', () => {
  const trees = Array.from({length: 16}, (_, i) => ({
    id: String(i),
    geometry: {type: 'Point', coordinates: [16000 + i * 7.387, 0]},
    properties: {kind: 'tree', form: i % 2 ? 'lime' : 'birch', height_m: 8 + i / 3},
  }));
  const cells = computeVegetation(trees, p => p, () => 0);
  const resources = vegetationResources();
  for (const precision of [Float64Array, Float32Array]) {
    const packed = packVegetation(cells, t => Number(t.id)).cells;
    packed[0].matrix = precision.from(packed[0].matrix);
    const steps = streamedVegetation(packed, i => trees[i], resources);
    let result = steps.next();
    while (!result.done) result = steps.next();
    const {vegetation, updateVegetation} = result.value;
    const scene = new THREE.Scene();
    scene.add(vegetation);
    const camera = new THREE.OrthographicCamera(-64, 64, 64, -64, 1, 1000);
    function draw(left) {
      camera.position.set(left + 64, 0, 300);
      camera.updateMatrixWorld();
      updateVegetation(camera);
      scene.onBeforeRender(null, scene, camera);
    }
    trees.forEach((tree, i) => {
      const mesh = vegetation.getObjectByName(tree.properties.form + ' overview');
      const matrix = new THREE.Matrix4().fromArray(packed[0].matrix, i * 16);
      const sphere = mesh.geometry.boundingSphere.clone().applyMatrix4(matrix);
      const edge = Math.fround(sphere.center.x) + Math.fround(sphere.radius);
      // Start outside to avoid the 20 m exit margin. A premature rounding of
      // the source transform shifts this edge even when the GPU matrix matches.
      draw(50000);
      draw(edge + 1e-8);
      assert.ok(!drawnTrees(mesh).includes(i >> 1));
      draw(edge - 1e-8);
      const instanceId = drawnTrees(mesh).indexOf(i >> 1);
      assert.ok(instanceId >= 0);
      assert.equal(mesh.userData.featureAt({instanceId}), tree);
      assert.deepEqual(mesh.instanceMatrix.array.slice(instanceId * 16, instanceId * 16 + 16), Float32Array.from(matrix.elements));
    });
  }
});
