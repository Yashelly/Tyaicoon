// The binary routing graph (harness/routing_binary.py) must route exactly like the JSON graph. The fixture is
// encoded by the harness itself; the test is skipped where the project's Python is not available.
import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {binaryNetwork, network} from '../src/street-routing.js';
import {seededRandom} from '../src/perf.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
const python = ['.venv/bin/python', 'python3'].map(p => p.startsWith('.') ? root + p : p).find(p => !p.includes('/') || existsSync(p));

function encoded() {
  const script = 'import json,sys\nfrom tests.test_routing_binary import grid_graph\nfrom harness.routing_binary import encode\n' +
    'g=grid_graph()\nsys.stdout.write(json.dumps(g)+"\\n")\nsys.stdout.flush()\nsys.stdout.buffer.write(encode(g).hex().encode())';
  const out = execFileSync(python, ['-c', script], {cwd: root, maxBuffer: 1 << 26}).toString();
  const [json, hex] = out.split('\n');
  return {graph: JSON.parse(json), buffer: Uint8Array.from(hex.match(/../g), h => parseInt(h, 16)).buffer};
}

test('binary and JSON routing graphs give identical routes and errors', {skip: !python}, () => {
  const {graph, buffer} = encoded();
  const fromJson = network(graph), fromBinary = binaryNetwork(buffer);
  const random = seededRandom(5);
  const points = graph.vertices.map(v => v[1]);
  let routed = 0;
  for (let i = 0; i < 400; i++) {
    const a = points[Math.floor(random() * points.length)], b = points[Math.floor(random() * points.length)];
    const jitter = () => (random() - 0.5) * 0.0006;
    const from = [a[0] + jitter(), a[1] + jitter()], to = [b[0] + jitter(), b[1] + jitter()];
    const mode = [1, 2, 4][i % 3];
    let r1, r2;
    try { r1 = fromJson.route(from, to, mode); } catch (e) { r1 = e.message; }
    try { r2 = fromBinary.route(from, to, mode); } catch (e) { r2 = e.message; }
    assert.deepEqual(r2, r1);
    if (typeof r1 === 'object') routed++;
  }
  assert.ok(routed > 200, String(routed));
});
