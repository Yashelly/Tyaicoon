import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {buildStreetLighting, kelvinRGB} from '../src/street-lighting.js';

test('a pole on a modeled bridge uses deck elevation and illuminates only its deck material', () => {
  const mesh = (material) => new THREE.Mesh(new THREE.PlaneGeometry(10, 10), material);
  const scene = new THREE.Scene();
  const base = new THREE.MeshStandardMaterial();
  const deck = mesh(base),
    ground = mesh(base),
    water = mesh(new THREE.MeshBasicMaterial());
  deck.userData.lightingReceiver = 'bridge';
  ground.userData.lightingReceiver = 'ground';
  scene.add(deck, ground, water);
  const data = {
    geography: {
      features: [
        {
          id: 'bridge',
          properties: {structure: 'deck-outline'},
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [-10, -10],
                [10, -10],
                [10, 10],
                [-10, 10],
                [-10, -10],
              ],
            ],
          },
        },
      ],
    },
    street_lighting: {
      features: [
        {
          id: 'pole',
          geometry: {coordinates: [0, 0]},
          properties: {
            style: 'bowl',
            height: 4,
            streetBearing: 0,
            heads: [{role: 'path', kelvin: 2700, bearing: 0}],
          },
        },
      ],
    },
  };
  const lighting = buildStreetLighting(
    data,
    {
      project: (p) => p,
      elevation: () => 0,
      width: 40,
      depth: 40,
      roadDecks: new Map([['bridge', () => 9]]),
      monumentDecks: new Map(),
      streetSpace: new THREE.Group(),
      lightingDecks: [],
    },
    scene,
  );
  assert.notEqual(deck.material, base);
  assert.equal(ground.material, base);
  assert.equal(water.material.isMeshBasicMaterial, true);
  const shaft = lighting.meshes.find((m) => m.name === 'Lighting pole');
  const matrix = new THREE.Matrix4();
  shaft.getMatrixAt(0, matrix);
  assert.ok(matrix.elements[13] > 10);
  const shader = {uniforms: {}, vertexShader: '', fragmentShader: ''};
  deck.material.onBeforeCompile(shader);
  const field = shader.uniforms.streetIrradiance.value.image.data;
  assert.ok(field.some((channel) => channel > 120));
  assert.equal(shader.uniforms.streetPower.value, 0);
  lighting.setIntensity(1);
  assert.equal(shader.uniforms.streetPower.value, 1);
  assert.equal(shaft.userData.featureAt({instanceId: 0}).id, 'pole');
});
test('warmer fixtures carry less blue light', () => {
  assert.ok(kelvinRGB(2700)[2] < kelvinRGB(4000)[2]);
});

test('a dense run of railing lights adds lenses without shafts and unresolved positions add no mesh', () => {
  const lamps = Array.from({length: 24}, (_, i) => ({
    id: 'rail-' + i, geometry: {coordinates: [i - 12, 0]},
    properties: {style: 'railing', height: 1, streetBearing: 0, heads: [{bearing: 0, role: 'path', kelvin: 2700}]},
  }));
  lamps.push({id: 'unknown', geometry: {coordinates: [0, 0]},
    properties: {style: 'unresolved-mount', heads: [], height: null}});
  const model = {project: p => p, elevation: () => 0, width: 40, depth: 40, roadDecks: new Map(),
    monumentDecks: new Map(), streetSpace: new THREE.Group(), lightingDecks: []};
  const {meshes} = buildStreetLighting({street_lighting: {features: lamps}}, model, new THREE.Scene());
  assert.deepEqual([...new Set(meshes.map(m => m.name))], ['Lighting lens']);
  assert.equal(meshes.reduce((sum, mesh) => sum + mesh.count, 0), 24);
});
