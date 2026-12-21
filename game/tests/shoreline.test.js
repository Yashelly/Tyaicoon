import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {computeTile} from '../src/geometry.js';
import {mergeTiles, parentInfo} from '../src/hlod.js';
import {createSharedResources, tileInfo} from '../src/tile-build.js';
import {terrainParcels} from '../src/land-cover.js';
import {nightTone} from '../src/building-light.js';
import {WET_BANK_COLOR, cutShorelines} from '../src/shoreline.js';

const at = (x, z) => [x / 111320, -z / 111132];
const bbox = [...at(0, 16), ...at(32, 0)];
const groundY = (x, z) => 3 - x / 4 + z / 8;
const terrain = {bbox, columns: 5, rows: 3, elevations: Array.from({length: 15},
  (_, i) => 100 + groundY((i % 5) * 8, Math.floor(i / 5) * 8))};
const manifest = {origin: [0, 0], bbox, tile_size_m: 16, terrain: {datum_m: 100, lattices: [terrain]}};
const polygon = (...rings) => ({type: 'Polygon', coordinates: rings.map(r => r.map(([x, z]) => at(x, z)))});
const lake = polygon([[-4,-3],[36,-3],[36,15.5],[-4,.5],[-4,-3]], [[20,3],[24,3],[24,7],[20,7],[20,3]]);
const leaf = (column, water = lake) => ({column, row: 0, bbox, terrain, shorelines: [water]});
const vertices = (out, key) => out.items.find(m => m.material === key)?.geometry.attributes.position.array;
const close = (x, y) => Math.abs(x - y) < 1e-4;

test('a diagonal shore and island cut the exact dry area across tiles and overlapping parent halos', () => {
  const info = {...tileInfo(manifest), indexed: false};
  info.ground.raster = [2, 2];  // A single texel spans the island and both its banks.
  const leaves = [leaf(0), leaf(1)];
  assert.deepEqual(terrainParcels(leaves[0]), []);
  const parent = {level: 1, column: 0, row: 0, leaves};
  for (const tiles of [leaves.map(tile => computeTile(tile, info)),
    [computeTile(mergeTiles(leaves, parent), parentInfo(info, parent))]]) {
    let area = 0, length = 0;
    for (const out of tiles) {
      const offset = out.frame.offset[0];
      const land = vertices(out, 'tile:landcover'), bank = vertices(out, 'geo:bank');
      for (let i = 0; i < land.length; i += 9) {
        const [x,,z, u,,v, a,,b] = land.subarray(i, i + 9);
        area += ((a - x) * (v - z) - (b - z) * (u - x)) / 2;
      }
      for (let i = 0; i < bank.length; i += 18) {
        const [x,y,z, ,low,, u,h,v] = bank.subarray(i, i + 9);
        assert.ok(x >= 0 && u <= out.frame.width);
        assert.ok(close(y, groundY(x + offset, z)) && close(h, groundY(u + offset, v)));
        assert.ok(low < Math.min(y, h, 0));
        length += Math.hypot(u - x, v - z);
      }
    }
    assert.ok(close(area, 32 * 8 + 4 * 4), 'no raster holes and no ground in the lake');
    assert.ok(close(length, Math.hypot(32, 12) + 16), 'one wall per bank with no apron or tile seams');
  }
});

test('a bank on a shared edge belongs to the dry tile and the submerged tile has no ground', () => {
  const water = polygon([[-1,-1],[16,-1],[16,18],[-1,18],[-1,-1]]);
  const info = {...tileInfo(manifest), indexed: false};
  const wet = computeTile(leaf(0, water), info), dry = computeTile(leaf(1, water), info);
  assert.equal(vertices(wet, 'tile:landcover'), undefined);
  assert.equal(vertices(wet, 'geo:bank'), undefined);
  const bank = vertices(dry, 'geo:bank');
  assert.ok(bank.length > 0);
  for (let i = 0; i < bank.length; i += 3) assert.ok(close(bank[i], 0));
});

test('the tile bank uses lit, double-sided wet earth and follows the night tone', () => {
  const shared = createSharedResources(manifest);
  const material = shared.material('geo:bank');
  assert.ok(material.isMeshStandardMaterial);
  assert.equal(material.side, THREE.DoubleSide);
  assert.equal('#' + material.color.getHexString(), WET_BANK_COLOR);
  const shader = {uniforms: {}, fragmentShader: THREE.ShaderLib.standard.fragmentShader};
  material.onBeforeCompile(shader);
  assert.equal(shader.uniforms.nightTone, nightTone);
  shared.dispose();
});

test('a bank on a coarse terrain triangle ignores a high survey sample omitted from that mesh', () => {
  const size = 48, bounds = [...at(0, size), ...at(size, 0)];
  const grid = {bbox: bounds, columns: 13, rows: 13, elevations: Array(169).fill(100)};
  grid.elevations[5 * grid.columns + 6] = 125;
  const input = {origin: [0, 0], bbox: bounds, tile_size_m: size, terrain: {datum_m: 100, lattices: [grid]}};
  const info = tileInfo(input);
  info.ground.renderStride = 4;
  const tile = {column: 0, row: 0, terrain: grid, bbox: bounds,
    shorelines: [polygon([[-1,-1],[24,-1],[24,49],[-1,49],[-1,-1]])]};
  const out = computeTile(tile, info);
  const bank = vertices(out, 'geo:bank');
  assert.ok(bank.length > 0);
  for (let i = 1; i < bank.length; i += 3) assert.ok(bank[i] <= 0);
});

// A flat 20 x 20 m ground of two triangles per 4 m cell at height 2, wound like the terrain (upwards).
function plate() {
  const positions = [], normals = [], uvs = [], indices = [], n = 6;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    positions.push(i * 4, 2, j * 4); normals.push(0, 1, 0); uvs.push(i / (n - 1), 1 - j / (n - 1));
    if (i < n - 1 && j < n - 1) {
      const k = j * n + i;
      indices.push(k, k + n, k + 1, k + 1, k + n, k + n + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return geometry;
}
const local = point => point;  // Shorelines given in local metres.
function dryArea(ground) {
  const p = ground.attributes.position.array;
  let area = 0;
  for (let i = 0; i < p.length; i += 9) area += Math.abs((p[i+3] - p[i]) * (p[i+8] - p[i+2]) - (p[i+6] - p[i]) * (p[i+5] - p[i+2])) / 2;
  return area;
}
function walls(bank) {
  const p = bank.attributes.position.array, out = [];
  for (let i = 0; i < p.length; i += 18) out.push({a: [p[i], p[i+1], p[i+2]], low: p[i+4], b: [p[i+6], p[i+7], p[i+8]]});
  return out;
}

test('without shorelines the ground is returned untouched and has no bank', () => {
  const geometry = plate();
  const out = cutShorelines(geometry, [], local, -10);
  assert.equal(out.ground, geometry);
  assert.equal(out.bank, undefined);
});

test('a pond with an island and a separate multipolygon part leave exactly the dry ground', () => {
  const pond = {type: 'MultiPolygon', coordinates: [
    [[[2, 2], [14, 2], [14, 14], [2, 14], [2, 2]], [[6, 6], [9, 6], [9, 9], [6, 9], [6, 6]]],
    [[[16.5, 16.5], [30, 16.5], [30, 30], [16.5, 30], [16.5, 16.5]]],
  ]};
  const {ground, bank} = cutShorelines(plate(), [pond], local, -10);
  assert.ok(close(dryArea(ground), 400 - (144 - 9) - 3.5 * 3.5));
  // Every ground vertex is outside the water or on its edge, and keeps its interpolated height and texture.
  const p = ground.attributes.position, uv = ground.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    assert.equal(p.getY(i), 2);
    assert.ok(close(uv.getX(i), p.getX(i) / 20) && close(uv.getY(i), 1 - p.getZ(i) / 20));
  }
  // Walls run along the pond (48 m), around the island (12 m) and along the corner part inside the plate (7 m),
  // from the ground edge down to the floor, and never along the plate's own border.
  let length = 0;
  for (const {a, low, b} of walls(bank)) {
    assert.equal(a[1], 2);
    assert.equal(b[1], 2);
    assert.equal(low, -10);
    assert.ok(!(a[0] === b[0] && (a[0] === 0 || a[0] === 20)) && !(a[2] === b[2] && (a[2] === 0 || a[2] === 20)));
    length += Math.hypot(b[0] - a[0], b[2] - a[2]);
  }
  assert.ok(close(length, 48 + 12 + 7));
});

test('a bank face on a low ground reaches at least a metre under that ground', () => {
  const geometry = plate();
  geometry.attributes.position.array.forEach((value, i, array) => { if (i % 3 === 1) array[i] = -15; });
  const {bank} = cutShorelines(geometry, [{type: 'Polygon', coordinates: [[[-1, -1], [10, -1], [10, 21], [-1, 21], [-1, -1]]]}], local, -10);
  const faces = walls(bank);
  assert.ok(faces.length > 0);
  for (const {a, low, b} of faces) {
    assert.equal(a[0], 10);
    assert.equal(b[0], 10);
    assert.equal(low, -16);
  }
});

test('a tile entirely under water has no ground and no bank', () => {
  const {ground, bank} = cutShorelines(plate(), [{type: 'Polygon', coordinates: [[[-1, -1], [21, -1], [21, 21], [-1, 21], [-1, -1]]]}], local, -10);
  assert.equal(ground.attributes.position.count, 0);
  assert.equal(bank, undefined);
});
