// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createAirfieldNetwork, poseAt, HEADING_WINDOW_M} from '../src/airfield-network.js';

const vectors = JSON.parse(readFileSync(new URL('../../tests/fixtures/airfield-network-vectors.json', import.meta.url)));
const networks = Object.fromEntries(vectors.block.airfields.map(f => [f.id, createAirfieldNetwork(vectors.block, {airfield: f.id})]));
const pairs = flat => Array.from({length: flat.length / 2}, (_, i) => [flat[2 * i], flat[2 * i + 1]]);

test('the shared vectors give the same routes, lengths, nodes and poses as the harness', () => {
  for (const q of vectors.queries) {
    const net = networks[q.airfield];
    const route = net.route(q.from, q.to);
    if (!q.ok) {
      assert.equal(route, null, JSON.stringify(q));
      assert.ok(net.reason.length > 0);
      assert.equal(net.reason, q.reason, 'reason text is shared');
      continue;
    }
    assert.ok(route, `${JSON.stringify(q.from)} to ${JSON.stringify(q.to)}: ${net.reason}`);
    assert.ok(Math.abs(route.length - q.length) < 0.011, `${route.length} vs ${q.length}`);
    assert.equal(route.backtrack, q.backtrack);
    assert.deepEqual(Array.from(route.nodes), q.nodes);
    assert.deepEqual(Array.from(route.edges), q.edges);
    q.poses.forEach((expect, k) => {
      const pose = poseAt(route, route.length * k / 4);
      assert.ok(Math.abs(pose.x - expect[0]) < 0.02 && Math.abs(pose.z - expect[1]) < 0.02, `pose ${k}`);
      assert.ok(Math.abs(((pose.heading - expect[2] + 540) % 360) - 180) < 0.1, `heading ${k}: ${pose.heading} vs ${expect[2]}`);
    });
  }
});

test('holdFor, exitsFor and pushback follow the shared vectors', () => {
  for (const v of vectors.holdFor) {
    assert.equal(networks[v.airfield].holdFor(v.runway, v.end, v.stand ?? undefined).id, v.id);
  }
  for (const v of vectors.exitsFor) {
    assert.deepEqual(networks[v.airfield].exitsFor(v.runway, v.end).map(x => x.id), v.ids);
  }
  for (const v of vectors.pushback) {
    const push = networks[v.airfield].pushback(v.stand, v.to);
    assert.ok(Math.abs(push.length - v.length) < 0.011);
    assert.equal(push.headingStart, v.headingStart);
    assert.ok(Math.abs(push.headingAfter - v.headingAfter) < 0.11);
    assert.equal(push.node, v.node);
    assert.equal(push.status, 'Synthetic');
    assert.deepEqual(pairs(push.points).map(p => p.map(n => Math.round(n * 100) / 100)), v.points);
  }
});

test('a route is Float32Array pairs, cached, and a route to itself is empty', () => {
  const net = networks.APRN;
  const a = net.route({stand: 'w120'}, {stand: 'w125'});
  assert.ok(a.points instanceof Float32Array);
  assert.equal(a.points.length % 2, 0);
  assert.equal(net.route({stand: 'w120'}, {stand: 'w125'}), a);
  const same = net.route('w120', 'w120');
  assert.equal(same.length, 0);
  assert.equal(same.points.length, 2);
});

test('exit to stand, stand to stand and stand to hold avoid runways and other stands lead-ins', () => {
  const net = networks.APRN;
  const kinds = route => Array.from(route.edges, i => net.edges[i][2]);
  const exit = net.exitsFor('w101', '27').find(x => x.ref === 'B2');
  const toStand = net.route({exit}, {stand: 'w125'});
  assert.equal(toStand.backtrack, false);
  assert.deepEqual(kinds(toStand).filter(k => k === 'runway'), []);
  assert.equal(kinds(toStand).filter(k => k === 'lead_in').length, 1);
  const between = net.route({stand: 'w122'}, {stand: 'w125'});
  assert.equal(kinds(between).filter(k => k === 'lead_in').length, 2);
  const hold = net.holdFor('w101', '09', 'w120');
  assert.equal(hold.ref, 'B1');
  const toHold = net.route({stand: 'w120'}, {hold});
  assert.equal(toHold.nodes.at(-1), hold.node);
  assert.equal(net.stand('w120').bridge, true);
});

test('a rapid exit is listed for the direction it points only', () => {
  const net = networks.APRN;
  assert.ok(net.exitsFor('w101', '09').some(x => x.ref === 'E1' && x.kind === 'rapid'));
  assert.ok(!net.exitsFor('w101', '27').some(x => x.ref === 'E1'));
  assert.ok(net.exitsFor('w101', 1, {all: true}).some(x => x.ref === 'E1' && !x.usable));
});

test('a stand reachable only along the runway gets a backtrack route', () => {
  const net = networks.STUB;
  const exit = net.exitsFor('w1', '27').find(x => x.ref === 'T2');
  const route = net.route({exit}, {stand: net.data.stands[0].id});
  assert.ok(route);
  assert.equal(route.backtrack, true);
});

test('no route returns null with a reason', () => {
  const net = networks.APRN;
  assert.equal(net.route({stand: 'nope'}, {stand: 'w120'}), null);
  assert.match(net.reason, /unknown stand/);
  assert.equal(net.route({node: 1e6}, {node: 0}), null);
  assert.match(net.reason, /unknown node/);
  assert.equal(net.holdFor('w101', '18'), null);
  assert.match(net.reason, /unknown runway end/);
  const island = structuredClone(vectors.block);
  const f = island.airfields[0];
  f.nodes.push([5000, 5000], [5100, 5000]);
  f.edges.push([f.nodes.length - 2, f.nodes.length - 1, 'taxiway', 'Z', 100, 0, [], 'w999']);
  const lone = createAirfieldNetwork(island, {airfield: 'APRN'});
  assert.equal(lone.route({node: f.nodes.length - 1}, {stand: 'w120'}), null);
  assert.match(lone.reason, /separate parts/);
});

test('the pose is continuous: the heading never turns faster than 8 degrees per metre, even through corners and arcs', () => {
  const net = networks.APRN;
  const exit = net.exitsFor('w101', '27').find(x => x.ref === 'B2');
  for (const to of ['w120', 'w125', 'w122']) {
    const route = net.route({exit}, {stand: to});
    const step = 0.5;
    let last = null;
    for (let d = 0; d <= route.length; d += step) {
      const pose = poseAt(route, d);
      if (last !== null) {
        const jump = Math.abs((pose.heading - last + 540) % 360 - 180);
        assert.ok(jump / step < 8, `jump ${jump.toFixed(1)} degrees at ${d} m of ${to}`);
      }
      last = pose.heading;
    }
    assert.ok(HEADING_WINDOW_M > 0);
  }
});

test('poseAt: headings run clockwise from north with z south, positions clamp to the route', () => {
  const route = pts => {
    const points = Float32Array.from(pts.flat());
    const cum = new Float64Array(pts.length);
    for (let i = 1; i < pts.length; i++) cum[i] = cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return {points, cum};
  };
  const near = (a, b) => Math.abs(((a - b + 540) % 360) - 180) < 1e-4;
  assert.ok(near(poseAt(route([[0, 0], [0, -100]]), 50).heading, 0));
  assert.ok(near(poseAt(route([[0, 0], [100, 0]]), 50).heading, 90));
  assert.ok(near(poseAt(route([[0, 0], [0, 100]]), 50).heading, 180));
  assert.ok(near(poseAt(route([[0, 0], [-100, 0]]), 50).heading, 270));
  const r = route([[0, 0], [100, 0]]);
  assert.equal(poseAt(r, 1e9).x, 100);
  assert.equal(poseAt(r, -5).x, 0);
});

test('nothing but the debug view imports the network: the normal entry loads it only by a dynamic import behind the flag', async () => {
  const {readdirSync, readFileSync: read} = await import('node:fs');
  const dir = new URL('../src/', import.meta.url);
  const importers = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.js')) continue;
    const source = read(new URL(name, dir), 'utf8');
    if (/from\s+['"]\.\/airfield-network(-debug)?\.js['"]/.test(source) || /import\(\s*['"]\.\/airfield-network(-debug)?\.js['"]\s*\)/.test(source)) importers.push(name);
  }
  assert.deepEqual(importers.sort(), ['airfield-network-debug.js', 'main.js']);
  const main = read(new URL('main.js', dir), 'utf8');
  assert.ok(!/^import .*airfield-network/m.test(main), 'main.js must not import it statically');
  assert.match(main, /params\.get\('airfieldNetwork'\) === '1'[^\n]*import\('\.\/airfield-network-debug\.js'\)/);
});
