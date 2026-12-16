import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {appendOrdinaryBuilding, batchMesh, compactHeightColors, createBuildingBatches, expandHeightColors, featureOutlineGeometries,
  ordinaryBuilding} from '../src/building-fabric.js';
import {entryIndexAt, entryTriangles} from '../src/feature-ranges.js';
import {fabricLayers} from '../src/fabric-materials.js';

const shapeOf = coords => new THREE.Shape(coords.map(([x, y]) => new THREE.Vector2(x, y)));
const footprints = [
  shapeOf([[0, 0], [24, 0], [24, 16], [0, 16]]),
  shapeOf([[30, 0], [50, 0], [50, 8], [40, 8], [40, 20], [30, 20]]),
  shapeOf([[0, 30], [9, 30], [11, 41], [-2, 44]]),
];
const ground = (x, z) => 1.5 + 0.01 * x - 0.02 * z;
const wall = new THREE.MeshBasicMaterial(), roof = new THREE.MeshBasicMaterial();
const height = new THREE.MeshBasicMaterial({vertexColors: true});
const materials = () => [wall, roof];
const buildings = [
  [{id: 'a', properties: {height_m: 14, fabric: {family: 'plaster', roof: 'hipped'}}}, footprints[0]],
  [{id: 'b', properties: {height_m: 22, floors: 7, fabric: {family: 'panel', roof: 'flat'}}}, footprints[1]],
  [{id: 'c', properties: {height_m: 9, fabric: {family: 'brick', roof: 'gabled'}}}, footprints[2]],
  [{id: 'd', properties: {height_m: 11, fabric: {family: 'timber', roof: 'hipped'}}}, footprints[1]],
];

function batched({colors = () => new THREE.Color('#c4b38a'), records = false} = {}) {
  const batches = createBuildingBatches();
  const out = {positions: [], uvs: [], colors: []};
  const parts = [];
  for (const [feature, shape] of buildings) {
    out.positions.length = out.uvs.length = out.colors.length = 0;
    const part = appendOrdinaryBuilding(feature, shape, 3, ground, out);
    const entry = {feature, modeledRoof: part.modeledRoof};
    const options = {normals: part.surfaceNormals, normalsStart: part.surfaceStart, heightColor: colors(feature)};
    batches.add(batches.batchFor('wall', wall, {assumed: true, role: 0, heightMaterial: height}), entry, out, part.start, part.wallEnd, options);
    batches.add(batches.batchFor('roof', roof, {assumed: true, role: 1, heightMaterial: height}), entry, out, part.wallEnd, part.end, options);
    parts.push({entry, walls: part.wallEnd - part.start, roof: part.end - part.wallEnd});
  }
  return records ? {records: batches.finishGeometries(), parts} : {meshes: batches.finish(), parts};
}

test('the entry search returns the entry whose cumulative triangle range holds the face', () => {
  const ends = [2, 5, 5, 9];
  const expected = [0, 0, 1, 1, 1, 3, 3, 3, 3];
  expected.forEach((index, face) => assert.equal(entryIndexAt(ends, face), index, `face ${face}`));
  assert.equal(entryIndexAt(ends, 9), 4);
  assert.deepEqual(entryTriangles(ends, 0), [0, 2]);
  assert.deepEqual(entryTriangles(ends, 3), [5, 9]);
});

test('every triangle of a merged batch resolves to the building that wrote it', () => {
  const {meshes, parts} = batched();
  const [walls, roofs] = meshes;
  for (const [mesh, key] of [[walls, 'walls'], [roofs, 'roof']]) {
    let face = 0;
    for (const part of parts) {
      const triangles = part[key] / 3;
      for (const probe of [face, face + triangles - 1]) {
        assert.equal(mesh.userData.featureAt({faceIndex: probe}), part.entry.feature);
        assert.equal(mesh.userData.entryAt({faceIndex: probe}), part.entry);
      }
      face += triangles;
    }
    assert.equal(mesh.geometry.getAttribute('position').count / 3, face);
    assert.ok(mesh.geometry.boundingSphere, 'bounds are computed at build time');
    assert.equal(mesh.matrixAutoUpdate, false);
  }
  const hit = new THREE.Raycaster(new THREE.Vector3(12, 100, -8), new THREE.Vector3(0, -1, 0)).intersectObject(roofs)[0];
  assert.equal(roofs.userData.featureAt(hit), buildings[0][0]);
});

test('merged batches carry the same vertices, normals and colours as single meshes', () => {
  const {meshes} = batched();
  const singles = buildings.map(([feature, shape]) => ordinaryBuilding(feature, shape, 3, ground, materials));
  for (const [role, mesh] of meshes.entries()) {
    const expected = {position: [], normal: [], uv: [], color: []};
    for (const single of singles) {
      const {start, count} = single.geometry.groups[role];
      for (const [name, values] of Object.entries(expected)) {
        const attribute = single.geometry.getAttribute(name);
        values.push(...attribute.array.subarray(start * attribute.itemSize, (start + count) * attribute.itemSize));
      }
    }
    for (const [name, values] of Object.entries(expected)) {
      assert.deepEqual([...mesh.geometry.getAttribute(name).array], values, `${role} ${name}`);
    }
    const height = mesh.userData.colorAttributes.height;
    assert.equal(height.count, mesh.geometry.getAttribute('position').count);
  }
});

test('height colours are kept per entry, expanded bit for bit on first use and released after upload', () => {
  const palette = {a: '#c4b38a', b: '#4a7fb5', c: '#d94f3d', d: '#c4b38a'};
  const {records} = batched({colors: feature => new THREE.Color(palette[feature.id]), records: true});
  for (const record of records) {
    const full = Float32Array.from(record.heightColors.array);
    const compact = compactHeightColors(full, record.ends);
    assert.equal(compact.length, record.ends.length * 3);
    assert.deepEqual(expandHeightColors(compact, record.ends), full);
    const released = [];
    const onUpload = function () { released.push(this); };
    const mesh = batchMesh({...record, onUpload});
    const colors = mesh.userData.colorAttributes;
    // Only the per-entry colours until height mode reads them; heapBytes (tiles.js) sees the enumerable fields.
    assert.deepEqual(Object.keys(colors).sort(), ['fabric', 'perEntry']);
    assert.equal(colors.fabric.onUploadCallback, onUpload);
    const height = colors.height;
    assert.equal(colors.height, height, 'expanded once');
    assert.deepEqual(height.array, full);
    assert.equal(height.count, mesh.geometry.getAttribute('position').count);
    assert.equal(height.onUploadCallback, onUpload);
    assert.deepEqual(Object.keys(colors).sort(), ['expanded', 'fabric', 'perEntry']);
  }
  // Colours that differ within an entry are kept per vertex.
  const ends = [1];
  const mixed = new Float32Array(9).fill(0.5);
  mixed[8] = 0.25;
  assert.equal(compactHeightColors(mixed, ends), null);
});

test('the selection outline of a merged building matches the outline of its single mesh', () => {
  const {meshes} = batched();
  for (const [feature, shape] of buildings) {
    const single = ordinaryBuilding(feature, shape, 3, ground, materials);
    const [geometry, ...rest] = featureOutlineGeometries(meshes, feature);
    assert.equal(rest.length, 0);
    assert.deepEqual([...geometry.getAttribute('position').array], [...single.geometry.getAttribute('position').array]);
    const merged = new THREE.EdgesGeometry(geometry, 30).getAttribute('position').array;
    const original = new THREE.EdgesGeometry(single.geometry, 30).getAttribute('position').array;
    assert.ok(merged.length > 0);
    assert.deepEqual([...merged], [...original], feature.id);
  }
  assert.deepEqual(featureOutlineGeometries(meshes, {id: 'unknown'}), []);
});

test('layered batches give every vertex of a footprint part its texture array layer', () => {
  const batches = createBuildingBatches();
  const out = {positions: [], uvs: [], colors: []};
  const counts = [];
  buildings.forEach(([feature, shape], index) => {
    out.positions.length = out.uvs.length = out.colors.length = 0;
    const part = appendOrdinaryBuilding(feature, shape, 3, ground, out);
    const options = {heightColor: new THREE.Color('#c4b38a'), layer: index * 2 + 1};
    batches.add(batches.batchFor('wall', wall, {assumed: false, role: 0, heightMaterial: height, layered: true}),
      {feature}, out, part.start, part.wallEnd, options);
    counts.push(part.wallEnd - part.start);
  });
  const [mesh] = batches.finish();
  const layers = mesh.geometry.getAttribute('fabricLayer');
  assert.ok(layers.array instanceof Uint16Array);
  assert.equal(layers.count, mesh.geometry.getAttribute('position').count);
  assert.deepEqual([...layers.array], counts.flatMap((count, index) => Array(count).fill(index * 2 + 1)));
});

test('all fabric shares one wall and one roof material that sample texture array layers', () => {
  const fabric = fabricLayers();
  const [plaster, tile] = fabric.layers('plaster', 0, 'tile', '#aabbcc');
  assert.deepEqual([plaster, tile], [0, 0]);
  assert.deepEqual(fabric.layers('plaster', 7, 'tile', '#AABBCC'), [0, 0], 'same family and wall colour');
  assert.deepEqual(fabric.layers('brick', 0, 'felt', 'not a colour'), [1, 1]);
  assert.deepEqual(fabric.layers('plaster', 0, 'metal', '#aabbcd'), [2, 2]);
  for (const material of [fabric.wall, fabric.roof]) {
    assert.equal(material.map, null, 'the 2D map is replaced by the array sampler');
    assert.equal(material.vertexColors, true);
    assert.equal(material.roughness, 0.88);
    assert.equal(material.side, THREE.DoubleSide);
    assert.equal(material.alphaTest, 0, 'shadow and depth passes keep the shared depth material');
    assert.equal(material.customProgramCacheKey(), material === fabric.wall ? 'fabric-windows-5' : 'fabric-layers-1');
    const shader = {
      uniforms: {},
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
    };
    material.onBeforeCompile(shader);
    assert.ok(shader.uniforms.fabricMap);
    assert.match(shader.vertexShader, /vFabricLayer = fabricLayer;/);
    assert.match(shader.fragmentShader, /texture\( fabricMap, vec3\( vFabricUv, vFabricLayer \) \)/);
    assert.doesNotMatch(shader.fragmentShader, /#include <map_fragment>/);
  }
  assert.notEqual(fabric.wall.customProgramCacheKey(), fabric.roof.customProgramCacheKey(), 'only walls sample the window mask');
  assert.ok(fabric.roof.id < fabric.wall.id, 'roof first keeps the per-colour tie-break order closest');
});
