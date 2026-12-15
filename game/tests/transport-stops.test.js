import assert from 'node:assert/strict';
import test from 'node:test';
import {curbFrame, drawStop} from '../src/transport-stops.js';

test('opposite platforms open toward the carriageway and keep curb clearance', () => {
  const street = [{a: [-20, 0], b: [20, 0], p: {kind: 'road', width: 8}}];
  for (const z of [-2, 2]) {
    const frame = curbFrame([0, z], street);
    assert.ok(Math.sign(Math.sin(frame.theta)) === Math.sign(z));
    assert.ok(Math.abs(frame.z) >= 5.5);
  }
});

test('planned displays, unlit panels and paired shelter outlines use independent parts', () => {
  const parts = [];
  const outline = (x) => ({
    width: 1.6,
    length: 4,
    center: [x, 0],
    ring: [
      [x, 0],
      [x, 4],
      [x + 1.6, 4],
      [x + 1.6, 0],
      [x, 0],
    ],
  });
  const f = {
    id: 'mapped',
    geometry: {coordinates: [0, 0]},
    properties: {
      shelterOutlines: [outline(0), outline(6)],
      equipment: {shelter: 'yes', lighting: 'no', display: 'planned'},
      adPanels: [{code: 'example', lit: false, xy: [6, 0]}],
    },
  };
  drawStop(f, {
    project: (xy) => xy,
    frameAt: ([x, z]) => ({x, z, theta: 0}),
    elevation: () => 0,
    instance: (kind) => parts.push(kind),
    face: (kind) => parts.push(kind),
  });
  assert.equal(parts.filter((k) => k === 'stopIcon').length, 1);
  assert.equal(parts.filter((k) => k === 'shelterRoof').length, 2);
  assert.ok(parts.some((k) => /^poster\d$/.test(k)));
  assert.ok(!parts.some((k) => k === 'stopDisplay' || k === 'stopGlow' || k.startsWith('posterLit')));
});
