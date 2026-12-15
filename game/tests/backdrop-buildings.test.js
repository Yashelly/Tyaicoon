import test from 'node:test';
import assert from 'node:assert/strict';
import {buildBackdrop} from '../src/backdrop-buildings.js';

test('background mesh keeps a courtyard open, inclines wall bottoms and faces roofs upward', () => {
  const polygon = [
    [0, 0, 10, 0, 0, 10, -10, 0, 0, -10],
    [3, 3, 0, 4, 4, 0, 0, -4, -4, 0],
  ];
  const terrain = {columns: 2, rows: 2, step_m: 10};
  const geometry = buildBackdrop([[9, polygon]], terrain, new Float32Array([0, 2, 0, 2]));
  const roof = 10;
  let roofArea = 0;
  let bottom = Infinity;
  for (let i = 0; i < geometry.indices.length; i += 3) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = Array.from(geometry.indices.subarray(i, i + 3))
      .flatMap(index => Array.from(geometry.positions.subarray(index * 3, index * 3 + 3)));
    bottom = Math.min(bottom, ay, by, cy);
    if (ay !== roof || by !== roof || cy !== roof) continue;
    const normalY = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    assert.ok(normalY > 0);
    roofArea += normalY / 2;
  }
  assert.equal(roofArea, 84);
  assert.equal(bottom, -1);
});
