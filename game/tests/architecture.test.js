import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {assembleLandmark, landmarkMaterial, setLandmarkHighlight, LANDMARK_HIGHLIGHT_EMISSIVE} from '../src/architecture.js';

// The shell material builds a canvas texture; Node has no DOM, so provide a minimal canvas.
globalThis.document ??= {
  createElement: () => ({width: 0, height: 0, getContext: () => new Proxy({}, {get: () => () => {}, set: () => true})}),
};
const {shellMaterial, frontageMaterial} = await import('../src/roof-plans.js');

const project = ([x, z]) => [x, z];
const spec = (target, origin) => ({target, origin, parts: [
  {kind: 'box', size: [4, 6, 4], center: [0, 3, 0], color: '#a05040'},
  {kind: 'cylinder', top: 1, bottom: 1.5, height: 3, sides: 8, center: [0, 7.5, 0], color: '#406080'},
]});

test('two landmarks share one material with unchanged parameters', () => {
  const a = assembleLandmark(spec('a', [0, 0]), project, () => 0);
  const b = assembleLandmark(spec('b', [20, 5]), project, () => 2);
  assert.equal(a.material, b.material);
  assert.equal(a.material, landmarkMaterial());
  assert.ok(a.material instanceof THREE.MeshStandardMaterial);
  assert.equal(a.material.vertexColors, true);
  assert.equal(a.material.roughness, 0.78);
  assert.equal(a.material.side, THREE.DoubleSide);
  assert.equal(a.material.emissive.getHex(), 0);
});

test('highlight swaps the selected mesh to a shared clone and restores the original', () => {
  const a = assembleLandmark(spec('a', [0, 0]), project, () => 0);
  const b = assembleLandmark(spec('b', [20, 5]), project, () => 0);
  const base = a.material;
  setLandmarkHighlight(a, true);
  assert.notEqual(a.material, base);
  assert.equal(a.material.emissive.getHex(), LANDMARK_HIGHLIGHT_EMISSIVE);
  assert.equal(LANDMARK_HIGHLIGHT_EMISSIVE, 0x1a2924);
  assert.equal(a.material.roughness, base.roughness);
  assert.equal(a.material.vertexColors, base.vertexColors);
  assert.equal(a.material.side, base.side);
  assert.equal(b.material, base, 'other landmarks keep the shared material');
  assert.equal(base.emissive.getHex(), 0, 'the shared material is never tinted');
  setLandmarkHighlight(a, true);
  assert.equal(a.material.emissive.getHex(), LANDMARK_HIGHLIGHT_EMISSIVE, 'double highlight is idempotent');
  const highlight = a.material;
  setLandmarkHighlight(b, true);
  assert.equal(b.material, highlight, 'one highlight clone per base material');
  setLandmarkHighlight(a, false);
  setLandmarkHighlight(b, false);
  assert.equal(a.material, base);
  assert.equal(b.material, base);
  assert.equal(a.userData.unhighlightedMaterial, undefined);
  setLandmarkHighlight(a, false);
  assert.equal(a.material, base, 'unhighlighting an unselected mesh is a no-op');
});

test('overlay shells share one material per roof finish and keep body colour in vertices', () => {
  assert.equal(shellMaterial('metal'), shellMaterial('metal'));
  assert.notEqual(shellMaterial('metal'), shellMaterial('felt'));
  const shell = body => {
    const g = new THREE.BoxGeometry(4, 4, 4).toNonIndexed();
    return {g, m: frontageMaterial(g, body, null, {roof_shape: 'gabled'}, project)};
  };
  const red = shell('#aa3322'), blue = shell('#2233aa');
  assert.equal(red.m, blue.m, 'different body colours share the shell material');
  assert.equal(red.m, shellMaterial('metal'));
  assert.equal(red.m.roughness, 0.88);
  assert.equal(red.m.vertexColors, true);
  assert.equal(red.m.side, THREE.DoubleSide);
  assert.notDeepEqual([...red.g.attributes.color.array], [...blue.g.attributes.color.array]);
  const shellMesh = new THREE.Mesh(red.g, red.m);
  setLandmarkHighlight(shellMesh, true);
  assert.equal(shellMesh.material.map, red.m.map, 'shell highlight keeps the roof texture');
  assert.equal(shellMesh.material.emissive.getHex(), LANDMARK_HIGHLIGHT_EMISSIVE);
  assert.equal(red.m.emissive.getHex(), 0);
  setLandmarkHighlight(shellMesh, false);
  assert.equal(shellMesh.material, red.m);
});
