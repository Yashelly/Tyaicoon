import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {installWater, pointInRings, tileBankSkirt} from '../src/hydrography.js';

test('island and shore use the same even-odd rule for map inspection and river height',()=>{
  const rings=[[[0,0],[4,0],[4,4],[0,4]],[[1,1],[2,1],[2,2],[1,2]]];
  assert.ok(pointInRings(.5,.5,rings));
  assert.equal(pointInRings(1.5,1.5,rings),false);
  assert.equal(pointInRings(5,3,rings),false);
});

// REPORT.md section 35: a wet-bank wall where a tile's ground stands above the water at a shoreline, none elsewhere.
test('tileBankSkirt closes the bank where the tile ground stands above the water, and only inside the tile', async () => {
  const {tileBankSkirt} = await import('../src/hydrography.js');
  const ring = [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]];
  const surfaces = [{rings: [ring], height: () => -20}];
  const square = [0, 0, 50, 50];
  assert.equal(tileBankSkirt(surfaces, square, () => -20.1), null, 'ground at the water: no wall');
  const mesh = tileBankSkirt(surfaces, square, () => -12, [10, 10]);
  assert.ok(mesh);
  const position = mesh.geometry.attributes.position;
  let minY = Infinity, maxY = -Infinity, minX = Infinity, maxX = -Infinity;
  for (let i = 0; i < position.count; i++) {
    minY = Math.min(minY, position.getY(i)); maxY = Math.max(maxY, position.getY(i));
    minX = Math.min(minX, position.getX(i) + 10); maxX = Math.max(maxX, position.getX(i) + 10);
  }
  assert.ok(Math.abs(minY - -20.75) < 1e-6 && Math.abs(maxY - -11.95) < 1e-6, `${minY} ${maxY}`);
  // Only the two shoreline edges inside the square, 50 m of each: no wall beyond the tile.
  assert.ok(minX >= 0 && maxX <= 51, `${minX} ${maxX}`);
  assert.equal(position.count, 2 * 17 * 6);  // 17 steps of about 3 m on each of the two edges, two triangles each
  mesh.geometry.dispose();
});

test('long river cuts close the gap to lower terrain without raising the surface', async () => {
  const {installWater} = await import('../src/hydrography.js');
  const model = {project: p => p, elevation: () => 0};
  function render(waterType, length) {
    const meshes = [];
    const polygon = {geometry: {coordinates: [[[0,0],[6,0],[6,length],[0,length],[0,0]]]},
      properties: {role: 'surface', waterType, level: {origin: [0,0], elevation: 0, east: 0, north: 0}}};
    const water = installWater({version: 1, features: [polygon]}, model, {add: m => meshes.push(m)}, 0, false);
    assert.equal(water.heightAt(2, 2), 0);
    const walls = meshes.find(m => !water.pickable.includes(m)).geometry.attributes.position;
    const minY = Math.min(...Array.from({length: walls.count}, (_, i) => walls.getY(i)));
    for (const mesh of meshes) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    return {minY, count: walls.count};
  }
  const river = render('river', 60);
  const pond = render('pond', 60);
  assert.equal(river.count, pond.count);
  assert.ok(river.minY <= -9);
  assert.equal(pond.minY, -.75);
  assert.equal(render('river', 12).minY, -.75);
});

test('provisional banks cannot rise to a remote hill before the base terrain arrives', async () => {
  const {installWater, installWaterSliced} = await import('../src/hydrography.js');
  const model = {project: p => p, elevation: () => 55};
  const layer = {version: 1, features: [{
    geometry: {coordinates: [[[0,0],[6,0],[6,25],[0,25],[0,0]]]},
    properties: {role: 'surface', waterType: 'river', level: {origin: [0,0], elevation: 80, east: 0, north: 0}},
  }]};
  for (const [install, options, lip] of [
    [installWater, {provisional: true}, -19.9],
    [installWaterSliced, {provisional: true}, -19.9],
    [installWaterSliced, {ground: () => -17}, -16.9],
  ]) {
    const meshes = [];
    const water = await install(layer, model, {add: m => meshes.push(m)}, 100, false, false, options);
    assert.equal(water.heightAt(2, 2), -20);
    const walls = meshes.find(m => !water.pickable.includes(m)).geometry.attributes.position;
    assert.ok(Math.abs(Math.max(...Array.from({length: walls.count}, (_, i) => walls.getY(i))) - lip) < .001);
    for (const mesh of meshes) { mesh.geometry.dispose(); mesh.material.dispose(); }
  }
});

const model = {
  project: ([x, z]) => [x, z],
  elevation: () => 3,
};
const water = level => installWater({version: 1, features: [{
  id: 'river',
  geometry: {type: 'Polygon', coordinates: [[
    [-2, -2], [62, -2], [62, 62], [58, 62], [58, 2], [-2, 2], [-2, -2],
  ]]},
  properties: {level, role: 'surface', waterType: 'river'},
}]}, model, new THREE.Scene(), 100, false, true);

test('a water profile follows the grade through a bend and across the full width', () => {
  const river = water({profile: [[0, 0, 110], [60, 0, 106], [60, 60, 104]]});
  assert.equal(river.heightAt(30, 0), 8);
  assert.equal(river.heightAt(30, 1), 8);
  assert.equal(river.heightAt(59, 30), 5);
  assert.equal(river.heightAt(61, 30), 5);
  assert.equal(river.heightAt(-1, 0), 10);
  assert.equal(river.heightAt(60, 61), 4);
  assert.equal(river.heightAt(30, 30), undefined);

  const vertices = river.pickable[0].geometry.attributes.position;
  let interior = false;
  for (let i = 0; i < vertices.count; i++) {
    const x = vertices.getX(i), y = vertices.getY(i), z = vertices.getZ(i);
    if (z > 20 && z < 40) {
      interior = true;
      assert.ok(Math.abs(y - (6 - z / 30)) < 1e-5);
    }
    const sampled = river.heightAt(x, z);
    if (sampled !== undefined) assert.ok(Math.abs(y - sampled) < 1e-5);
  }
  assert.ok(interior, 'the mesh samples the grade between shoreline vertices');
});

test('planar water and terrain-relative fallback keep their existing heights', () => {
  assert.equal(water({origin: [0, 0], elevation: 104, east: .1, north: -.2}).heightAt(30, 0), 7);
  assert.equal(water().heightAt(30, 0), 3.22);
});

test('a profiled shoreline covers the raster fringe toward dry ground', () => {
  const outer = [[0, 0], [20, 0], [20, 20], [0, 20], [0, 0]];
  const island = [[5, 5], [15, 5], [15, 15], [5, 15], [5, 5]];
  const record = {rings: [outer, island], height: () => 0, bankApron: true};
  const geometry = tileBankSkirt([record], [-2, -2, 22, 22], (x, z) => 2 + x / 10 + z / 10).geometry;
  const positions = geometry.attributes.position;
  const covers = (x, z) => Array.from({length: positions.count}, (_, i) =>
    Math.abs(positions.getX(i) - x) < .001 &&
    Math.abs(positions.getZ(i) - z) < .001 &&
    Math.abs(positions.getY(i) - (2.05 + x / 10 + z / 10)) < .001).some(Boolean);
  assert.ok(covers(-1, -1), 'the outer apron ends landward and follows the terrain');
  assert.ok(covers(6, 6), 'the apron around an island points into the island');
  geometry.dispose();
});

test('a bed sample on the vector bank still joins the profiled shore to dry ground', () => {
  const ring = [[0,0],[10,0],[10,10],[0,10],[0,0]];
  const mesh = tileBankSkirt([{rings:[ring],height:()=>2,bankApron:true}], [-2,-2,12,12], ()=>1);
  assert.ok(mesh?.geometry.attributes.position.count > 0);
});
