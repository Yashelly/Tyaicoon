import assert from 'node:assert/strict';
import test from 'node:test';
import {fieldLattice, lightField} from '../src/street-lighting.js';
import {latticeWindow, sceneLattice} from '../src/tile-lighting.js';

test('a tile light field is a window of the whole-scene field: equal texels, same world rectangle', () => {
  const width = 1660, depth = 1612;
  const lattice = fieldLattice(width, depth);
  const whole = lightField(width, depth);
  const window = latticeWindow(lattice, [-200, -150, 300, 350]);
  const part = lightField(width, depth, lattice, window);
  const pools = [[10, 20, 0.4, 19.6, 9.4, [1, 0.8, 0.6], 0.86], [-180, 330, 2.1, 12, 10, [0.9, 0.9, 1], 1], [290, -140, 1, 30, 14, [1, 1, 1], 0.86]];
  for (const pool of pools) { whole.paint(...pool); part.paint(...pool); }
  const [i0, j0, i1, j1] = window;
  const wx = i1 - i0;
  let lit = 0;
  for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) for (let c = 0; c < 4; c++) {
    const a = whole.texture.image.data[(j * lattice.nx + i) * 4 + c], b = part.texture.image.data[((j - j0) * wx + (i - i0)) * 4 + c];
    assert.equal(b, a);
    if (a) lit++;
  }
  assert.ok(lit > 1000);
  // The window rectangle maps texel edges to world metres like the whole field (texel i centre at
  // ((i + 0.5) / nx - 0.5) * width).
  const [x0, z0, sx, sz] = part.rect;
  assert.ok(Math.abs(x0 - (i0 / lattice.nx - 0.5) * width) < 1e-9 && Math.abs(sx - wx / lattice.nx * width) < 1e-9);
  assert.ok(Math.abs(z0 - (j0 / lattice.nz - 0.5) * depth) < 1e-9 && sz > 0);
  assert.deepEqual(whole.rect, [-width / 2, -depth / 2, width, depth]);
});

test('scene lattice: version 1 density for single districts, 1.25 texels per metre for the city', () => {
  const district = sceneLattice({width: 1660, depth: 1612}, {origin_kind: 'scene'});
  assert.deepEqual(district, fieldLattice(1660, 1612));
  const city = sceneLattice({width: 30000, depth: 31000}, {origin_kind: 'city'});
  assert.equal(city.nx, Math.ceil(30000 * 1.25));
});
