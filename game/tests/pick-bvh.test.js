import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {buildPickBVH} from '../src/pick-bvh.js';

// A merged batch: many boxes in one indexed geometry, two material groups, like a fabric or landmark batch.
function batch() {
  const parts = [];
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 300; i++) {
    const box = new THREE.BoxGeometry(2 + random() * 8, 3 + random() * 30, 2 + random() * 8);
    box.translate(random() * 400 - 200, 0, random() * 400 - 200);
    parts.push(box);
  }
  const positions = [], indices = [];
  for (const part of parts) {
    const base = positions.length / 3;
    positions.push(...part.attributes.position.array);
    indices.push(...[...part.index.array].map(i => i + base));
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.addGroup(0, indices.length / 2, 0);
  geometry.addGroup(indices.length / 2, indices.length / 2, 1);
  return geometry;
}

test('BVH raycast gives the same hits as three.js and leaves the index untouched', () => {
  const geometry = batch();
  const before = geometry.index.array.slice();
  const mesh = new THREE.Mesh(geometry, [new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial({side: THREE.DoubleSide})]);
  mesh.position.set(10, 0, -5);
  mesh.updateMatrixWorld(true);
  const ray = new THREE.Raycaster();
  const rays = [];
  for (let i = 0; i < 200; i++) rays.push([new THREE.Vector3(-300 + i * 3, 40, -260), new THREE.Vector3(0.2, -0.15, 1).normalize()]);
  const cast = () => rays.map(([origin, direction]) => {
    ray.set(origin, direction);
    return ray.intersectObject(mesh, false).map(h => [h.faceIndex, h.distance, h.point.toArray(), h.face.materialIndex]);
  });
  const plain = cast();
  buildPickBVH(geometry);
  const accelerated = cast();
  assert.deepEqual(geometry.index.array, before);
  assert.equal(plain.flat().length > 50, true);
  assert.deepEqual(accelerated.map(hits => hits.map(h => h[0])), plain.map(hits => hits.map(h => h[0])));
  accelerated.forEach((hits, i) => hits.forEach((h, j) => {
    assert.ok(Math.abs(h[1] - plain[i][j][1]) < 1e-9);
    assert.equal(h[3], plain[i][j][3]);
  }));
});

test('a geometry changed after the build falls back to three.js', () => {
  const geometry = batch();
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  buildPickBVH(geometry);
  geometry.attributes.position.array.fill(0);
  geometry.attributes.position.needsUpdate = true;
  const ray = new THREE.Raycaster(new THREE.Vector3(0, 40, -260), new THREE.Vector3(0, -0.15, 1).normalize());
  assert.equal(ray.intersectObject(mesh, false).length, 0);
});
