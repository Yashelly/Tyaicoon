import test from 'node:test';
import assert from 'node:assert/strict';
import {linkModel, vehicleAt, pieceWindow} from '../src/far-traffic.js';

// A one-link table: 2 lanes, 50 km/h. hour → [speed ratio 0..1, queue 0..1, density veh/lane-km, class].
function table(hours) {
  const L = 1, planes = {speedRatio: new Uint8Array(24), queue: new Uint8Array(24), density: new Uint8Array(24),
    congestion: new Uint8Array(24)};
  for (let h = 0; h < 24; h++) {
    const [ratio, queue, density, cls] = hours(h);
    planes.speedRatio[h] = Math.round(ratio * 255);
    planes.queue[h] = Math.round(queue * 255);
    planes.density[h] = Math.round(Math.sqrt(density / 153) * 255);
    planes.congestion[h] = cls;
  }
  return {links: L, lanes: new Uint8Array([2]), free: new Uint8Array([50]), kind: new Uint8Array([2]), planes,
    header: {classThresholds: [0.75, 0.5, 0.3]}};
}
const LENGTH = 600;
const positions = (model, t, phase = 0.37) => {
  const out = [];
  for (let offset = 0; offset < LENGTH; offset += 192) {
    for (let slot = 0; slot < 16; slot++) {
      const v = vehicleAt({...model.state(0, t)}, phase, LENGTH, offset, Math.min(192, LENGTH - offset), slot, t);
      if (!v) break;
      out.push(v);
    }
  }
  return out;
};

test('vehicles move continuously, also across an hour boundary where speed and density change', () => {
  const model = linkModel(table(h => h < 8 ? [1, 0, 8, 0] : [0.6, 0, 30, 1]), [0]);
  for (const t0 of [7 * 3600 + 1800, 8 * 3600 - 0.05]) {
    const a = positions(model, t0), b = positions(model, t0 + 0.1);
    assert.ok(a.length > 0 && b.length > 0);
    const speed = model.state(0, t0).speed;
    // Every vehicle at t0 + 0.1 s is within one step of travel from a vehicle at t0 (none jumps).
    for (const v of b) {
      const nearest = Math.min(...a.map(u => Math.abs(v.s - u.s - speed * 0.1)));
      assert.ok(nearest < 0.05 || v.s < speed * 0.1 + 0.05, `vehicle at ${v.s.toFixed(2)} jumped (${nearest.toFixed(3)} m)`);
    }
  }
});

test('the spacing follows the density, all lanes on one line', () => {
  const model = linkModel(table(() => [1, 0, 20, 0]), [0]);
  const s = model.state(0, 12 * 3600);
  assert.ok(Math.abs(s.spacing - 1000 / (20 * 2)) < 1.5, `spacing ${s.spacing}`);
  const v = positions(model, 12 * 3600);
  for (let i = 1; i < v.length; i++) if (!v[i].queued && !v[i - 1].queued)
    assert.ok(Math.abs(v[i].s - v[i - 1].s - s.spacing) < 1e-6 || v[i].s - v[i - 1].s > s.spacing - 1e-6);
});

test('a queue is packed from the downstream end and the moving part keeps its own spacing', () => {
  const model = linkModel(table(() => [0.3, 0.5, 70, 3]), [0]);
  const t = 17 * 3600, s = model.state(0, t), v = positions(model, t);
  const queued = v.filter(x => x.queued), moving = v.filter(x => !x.queued);
  assert.ok(queued.length > 0 && moving.length > 0);
  for (const x of queued) assert.ok(x.s >= LENGTH * (1 - s.queue) - 1e-6 && x.s <= LENGTH);
  for (const x of moving) assert.ok(x.s <= LENGTH * (1 - s.queue) + 1e-6);
  const gaps = queued.slice(1).map((x, i) => x.s - queued[i].s).filter(g => g < 50);
  for (const g of gaps) assert.ok(Math.abs(g - s.queueSpacing) < 1e-6);
});

test('an empty hour has no vehicles; a night floor gives a few, far apart', () => {
  const empty = linkModel(table(() => [1, 0, 0, 0]), [0]);
  assert.equal(positions(empty, 3 * 3600).length, 0);
  const night = linkModel(table(() => [1, 0, 0.5, 0]), [0]);  // 0.5 vehicles per lane-km
  const v = positions(night, 3 * 3600);
  assert.ok(v.length <= 1);
  assert.ok(night.state(0, 3 * 3600).spacing > 900);
});

test('the same city time gives the same vehicles (stateless)', () => {
  const model = linkModel(table(h => [0.7, h === 8 ? 0.2 : 0, 25, 1]), [0]);
  const t = 8 * 3600 + 123.4;
  positions(model, t + 999);
  assert.deepEqual(positions(model, t), positions(model, t));
});

test('the entered count is continuous at every hour mark and the day count is whole, also with queues and clamps', () => {
  // Hours whose density, queue and speed change a lot from one to the next, so the integrand is far from a
  // polynomial (the clamps of the moving density act): Simpson's rule over the elapsed part of an hour differed from
  // the hourly sums by up to a vehicle and could run backwards (check-vehicle-continuity.mjs --far).
  const model = linkModel(table(h => [0.25 + 0.7 * ((h * 7) % 10) / 10, ((h * 3) % 5) / 6, 1 + (h * 37) % 120, h % 4]), [0]);
  for (let h = 1; h < 24; h++) {
    const before = model.state(0, 3600 * h - 1e-3).entered, flow = model.state(0, 3600 * h).flow;
    const after = model.state(0, 3600 * h + 1e-3).entered;
    assert.ok(Math.abs(after - before - flow * 2e-3) < 1e-3, `hour ${h}: ${before} -> ${after}`);
  }
  // The count grows at the flow: one second apart, never backwards and never faster (vehicles keep their speed).
  for (let t = 1800; t < 86400 - 2; t += 977.3) {
    const a = model.state(0, t).entered, flow = model.state(0, t).flow, b = model.state(0, t + 1).entered;
    assert.ok(b >= a && Math.abs(b - a - flow) < 0.02 * flow + 1e-6, `at ${t}: ${b - a} against a flow of ${flow}`);
  }
  const day = model.state(0, 86400 - 1e-3).entered;
  assert.ok(Math.abs(day - Math.round(day)) < 1e-3, `day count ${day}`);
});

test('vehicles do not move at midnight, when the count starts again', () => {
  const model = linkModel(table(h => [0.8, 0, 6 + h, 0]), [0]);
  const a = positions(model, 86400 - 0.05), b = positions(model, 0.05), speed = model.state(0, 0.05).speed;
  assert.ok(a.length > 0);
  for (const v of b) {
    const nearest = Math.min(...a.map(u => Math.abs(v.s - u.s - speed * 0.1)));
    assert.ok(nearest < 0.05 || v.s < speed * 0.1 + 0.05, `vehicle at ${v.s.toFixed(2)} moved ${nearest.toFixed(3)} m at midnight`);
  }
});

test('far window caps work and revisits a cell with stable identities',()=>{
  const x0=[0,5,8,9000,9002], z0=x0.map(()=>0);
  const select=pieceWindow({count:x0.length,pieces:{x0,z0,x1:x0,z1:z0}},100,100,2);
  assert.deepEqual(select(105,100),[0,1]);
  assert.equal(select(106,120),null);
  assert.deepEqual(select(9100,100),[3,4]);
  assert.deepEqual(select(100,100),[0,1]);
  assert.deepEqual(select(-15000,100),[]);
});

test('traffic table uses one transfer and yields independent simulator and renderer buffers', async () => {
  const {trafficTable,prefetchTable} = await import('../src/traffic-table.js');
  const {gzipSync} = await import('node:zlib');
  const bytes = new TextEncoder().encode('VTFT'.repeat(200));
  const compressed = gzipSync(bytes);
  const ref = {file:'raw.bin',bytes:bytes.length,gzip:{file:'packed.bin',bytes:compressed.length}};
  const root = 'https://example.org/city/';
  const urls = [];
  const request = async url => {
    urls.push(url);
    return new Response(url.endsWith('/packed.bin') ? compressed : bytes);
  };
  prefetchTable(ref,root,request);
  const first = await trafficTable(ref,root,request);
  structuredClone(first,{transfer:[first]});
  const second = await trafficTable(ref,root,request);
  assert.deepEqual(new Uint8Array(second),bytes);
  assert.deepEqual(urls,[root+'packed.bin']);
  const plain = await trafficTable({...ref,gzip:null},root,request);
  assert.deepEqual(new Uint8Array(plain),bytes);
  assert.equal(urls.at(-1),root+'raw.bin');
  const fallback = await trafficTable({...ref,gzip:{file:'missing.bin'}},root,
    url => url.endsWith('/missing.bin') ? new Response(null,{status:404}) : request(url));
  assert.deepEqual(new Uint8Array(fallback),bytes);
  const {createHash} = await import('node:crypto');
  const expected = createHash('sha256').update(bytes).digest('hex');
  const wrong = gzipSync(new Uint8Array(bytes.length));
  const recovered = await trafficTable({...ref,sha256:expected,gzip:{file:'wrong.bin',bytes:wrong.length}},root,
    url => url.endsWith('/wrong.bin') ? new Response(wrong) : request(url));
  assert.deepEqual(new Uint8Array(recovered),bytes);
});
