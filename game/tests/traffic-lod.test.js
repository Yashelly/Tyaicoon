import assert from 'node:assert/strict';
import test from 'node:test';
import {Matrix4, PerspectiveCamera, Scene, Vector3} from 'three';
import {createTrafficLod, projectedTrafficLength, trafficLodFamily, trafficLodGeometry} from '../src/traffic-lod.js';
import {coachwork} from '../src/fleet-body.js';

test('distant body generations retain their silhouettes and a single material batch each', () => {
  const bodies = ['hatchback', 'sedan', 'liftback', 'estate', 'crossover', 'van', 'truck'];
  const shapes = new Set();
  for (const body of bodies) {
    const key = trafficLodFamily({body});
    const g = trafficLodGeometry(key);
    const positions = g.getAttribute('position');
    shapes.add(Array.from(positions.array).join());
    assert.ok(positions.count / 3 <= 260);
    assert.deepEqual(new Set(g.getAttribute('trafficPanel').array), new Set([0, 1, 2, 3, 4, 5, 6]));
    assert.equal(g.groups.length, 0);
    assert.ok(g.boundingBox.min.x < -.5 && g.boundingBox.max.x > .48);
    g.dispose();
  }
  assert.equal(new Set(bodies.map(body => trafficLodFamily({body}))).size, 7);
  // Trucks, wagons and ordinary short bodies include different roofs, not just paint. The crossover has the
  // hatchback's profile in the full model too (fleet-body.js), taller: in unit dimensions the two boxes are one shape.
  assert.equal(shapes.size, 6);
});

test('a far car box shows paint and glass in the full model\'s proportions from the gameplay camera', () => {
  // The visible area towards a camera 58 degrees from the vertical (the auto tilt around 300 m), over eight headings.
  // The far box of 9b97dfc had a cabin of its own and read as a dark-blue car whatever its paint (REPORT.md
  // section 30); the box now follows the model's profile.
  const views = Array.from({length: 8}, (_, k) => [Math.sin(1.012) * Math.cos(k * Math.PI / 4), Math.cos(1.012), Math.sin(1.012) * Math.sin(k * Math.PI / 4)]);
  const seen = (a, b, c) => {
    const u = b.map((x, i) => x - a[i]), w = c.map((x, i) => x - a[i]);
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    return views.reduce((s, d) => s + Math.max(0, n[0] * d[0] + n[1] * d[1] + n[2] * d[2]) / 2, 0);
  };
  const dims = {hatchback: [4.17, 1.48, 1.77], sedan: [4.74, 1.48, 1.81], liftback: [4.46, 1.49, 1.745], estate: [4.69, 1.48, 1.81],
    crossover: [4.45, 1.68, 1.84], van: [5.35, 2.48, 2.02]};
  for (const [body, [length, height, width]] of Object.entries(dims)) {
    const model = {paint: 0, glass: 0};
    coachwork({body, length, height, width, shape: body === 'liftback' ? 'hybrid-wedge' : undefined}, .32, false, (g, key) => {
      if (key !== 'paint' && key !== '#304854') return;
      const p = g.getAttribute('position'), v = k => [p.getX(k), p.getY(k), p.getZ(k)];
      for (let t = 0; t < p.count; t += 3) model[key === 'paint' ? 'paint' : 'glass'] += seen(v(t), v(t + 1), v(t + 2));
    }, () => {});
    const g = trafficLodGeometry(trafficLodFamily({body}));
    const p = g.getAttribute('position'), code = g.getAttribute('trafficPanel'), far = {0: 0, 1: 0};
    const v = k => [p.getX(k) * length, p.getY(k) * height, p.getZ(k) * width];
    for (let t = 0; t < p.count; t += 3) if (code.getX(t) in far) far[code.getX(t)] += seen(v(t), v(t + 1), v(t + 2));
    const share = {model: model.glass / (model.paint + model.glass), far: far[1] / (far[0] + far[1])};
    assert.ok(Math.abs(share.far - share.model) < .05, `${body}: glass ${share.far.toFixed(2)} far, ${share.model.toFixed(2)} model`);
    g.dispose();
  }
});

test('buses and trolleybuses get a bus box with a window band and a grey roof, not a truck', () => {
  assert.equal(trafficLodFamily({body: 'transit'}), 'bus');
  assert.equal(trafficLodFamily({body: 'transit', trolley: true}), 'trolleybus');
  for (const family of ['bus', 'trolleybus']) {
    const g = trafficLodGeometry(family);
    assert.deepEqual(new Set(g.getAttribute('trafficPanel').array), new Set([0, 1, 2, 3, 4, 5, 6, 7, 8]));
    assert.ok(g.getAttribute('position').count / 3 <= 260);
    // From above, a trolleybus shows mostly its crown-coloured roof pod; a bus mostly a grey roof.
    const p = g.getAttribute('position'), code = g.getAttribute('trafficPanel'), top = {7: 0, 8: 0};
    for (let t = 0; t < p.count; t += 3) {
      if (!(code.getX(t) in top) || p.getY(t) < .999 || p.getY(t + 1) < .999 || p.getY(t + 2) < .999) continue;
      const u = [p.getX(t + 1) - p.getX(t), p.getZ(t + 1) - p.getZ(t)], w = [p.getX(t + 2) - p.getX(t), p.getZ(t + 2) - p.getZ(t)];
      top[code.getX(t)] += Math.abs(u[0] * w[1] - u[1] * w[0]) / 2;
    }
    if (family === 'trolleybus') assert.ok(top[8] > top[7]); else assert.equal(top[8], 0);
    g.dispose();
  }
});

test('one dynamic mesh batches paint and lamps, preserving per-ID inspection across slot changes', () => {
  const scene = new Scene();
  const cars = new Map([['a', {id: 'a'}], ['b', {id: 'b'}]]);
  const lod = createTrafficLod({scene, capacity: 4, inspect: id => cars.get(id)});
  const spec = {body: 'sedan', length: 4.7, width: 1.8, height: 1.5};
  const item = {spec, matrix: new Matrix4().makeTranslation(12, .43, 2), seconds: 0};
  lod.begin();
  lod.place({...item, id: 'a', paint: '#f00', night: true, braking: false, indicator: 'right'});
  lod.place({...item, id: 'b', paint: '#00f', night: false, braking: true, indicator: 'left'});
  lod.end();
  const [mesh] = scene.children;
  assert.equal(scene.children.length, 1);
  assert.equal(mesh.count, 2);
  assert.deepEqual(Array.from(mesh.geometry.getAttribute('trafficLights').array.slice(0, 8)), [1,0,0,1, 0,1,1,0]);
  assert.deepEqual(Array.from(mesh.instanceColor.array.slice(0, 6)), [1,0,0, 0,0,1]);
  const matrix = new Matrix4();
  mesh.getMatrixAt(0, matrix);
  assert.deepEqual(new Vector3().setFromMatrixPosition(matrix).toArray().map(n => Math.round(n * 100) / 100), [12,0,2]);
  const old = mesh.userData.inspectMoving({instanceId: 0});
  lod.begin();
  lod.place({...item, id: 'b', paint: '#00f'});
  lod.end();
  assert.equal(old.read().id, 'a');
  assert.equal(mesh.userData.inspectMoving({instanceId: 0}).read().id, 'b');
  cars.delete('a');
  assert.equal(old.read(), null);
  lod.dispose();
  assert.equal(scene.children.length, 0);
});

test('projected vehicle length halves as perspective depth doubles', () => {
  const camera = new PerspectiveCamera(50, 16 / 9, .1, 1000);
  camera.updateMatrixWorld();
  const near = projectedTrafficLength(camera, new Vector3(0, 0, -50), 4.5, 1080);
  const far = projectedTrafficLength(camera, new Vector3(0, 0, -100), 4.5, 1080);
  assert.ok(near > 80);
  assert.equal(far, near / 2);
  assert.equal(projectedTrafficLength(camera, new Vector3(0, 0, 50), 4.5, 1080), 0);
});
