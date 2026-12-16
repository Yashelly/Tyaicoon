// SPDX-License-Identifier: GPL-3.0-or-later
// The far traffic layer in a continuity check (the engine guide, F3; check-vehicle-continuity.mjs --far).
// The layer draws in the shader from a stateless model (far-traffic.js vehicleAt); the same model evaluated here gives
// every far vehicle's position at any city time, with an identity: a moving vehicle is at s = (E + id) * spacing,
// E the link's entered-vehicle count plus its phase, so id = j - floor(E) for slot index j.
//  - sweep(): over a day, the moving vehicles of every link one second apart; a jump is a vehicle that moved farther
//    than its speed allows, and an end is one that left the moving stream before the link end (it joined the queue
//    or the stream thinned). Hour boundaries, the midnight wrap and the queue tail are reported apart.
//  - handover(): per frame of the pan, vehicles per road-km just inside the near cars' draw distance (the near cars)
//    and just beyond it (the far vehicles, weighted by the layer's near fade), so a gap or a doubling at the cut shows
//    as a step in density.
import {decodeLines, decodeTable, linkModel} from '../../src/far-traffic.js';

const DAY = 86400;

export async function loadFar(sceneUrl) {
  const scene = await (await fetch(sceneUrl)).json();
  if (!scene.farTraffic) throw new Error('the scene carries no farTraffic files');
  const get = async ref => (await fetch(new URL(ref.file, sceneUrl))).arrayBuffer();
  const [tableBuffer, linesBuffer] = await Promise.all([get(scene.farTraffic.table), get(scene.farTraffic.lines)]);
  const table = decodeTable(tableBuffer), lines = decodeLines(linesBuffer);
  const N = lines.links.length, model = linkModel(table, lines.links), phases = new Float32Array(N);
  for (let n = 0; n < N; n++) phases[n] = hash01(lines.links[n]);
  // Pieces per link, in the files' frame (metres from the scene origin, z south).
  const byLink = Array.from({length: N}, () => []);
  for (let i = 0; i < lines.count; i++) byLink[lines.pieces.link[i]].push(i);
  return {scene, table, lines, model, phases, byLink, N, origin: scene.origin};
}

// far-traffic.js hash01 (not exported there).
function hash01(n) {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

// The moving vehicles of link n at a city time: Map id -> s (metres along the link), and the speed and spacing.
function moving(far, n, seconds) {
  // Past midnight the model counts from 0 again; the day's whole count keeps the identities (far-traffic.js `whole`).
  const days = Math.floor(seconds / DAY), dayCount = days ? Math.round(far.model.state(n, DAY - 1e-3).entered) : 0;
  const st = far.model.state(n, seconds), len = far.lines.lengths[n];
  const E = st.entered + days * dayCount + far.phases[n], sp = st.spacing, end = len * (1 - st.queue), out = new Map();
  const base = Math.floor(E), phi = (E - base) * sp;
  for (let j = 0, s = phi; s <= end; j++, s = phi + j * sp) out.set(j - base, s);
  // The standing queue at the link end (vehicleAt): spacing queueSpacing, crawling at QUEUE_KMH.
  const queued = [], qs = st.queueSpacing, qphi = ((5 / 3.6 * seconds + far.phases[n] * qs) % qs + qs) % qs;
  if (end < len) for (let k = Math.ceil((end - qphi) / qs), q = qphi + k * qs; q <= len; k++, q = qphi + k * qs) queued.push(q);
  return {vehicles: out, queued, speed: st.speed, spacing: sp, end, length: len, queue: st.queue};
}

// Jumps and early ends over a day, one second apart, at each hour boundary, at midnight and at `samples` other times.
export function sweep(far, {samples = 48, tolerance = 1} = {}) {
  const kinds = {hour: {pairs: 0, jumps: 0, maxJump: 0}, midnight: {pairs: 0, jumps: 0, maxJump: 0},
    other: {pairs: 0, jumps: 0, maxJump: 0}};
  let ends = 0, endsAtQueue = 0, checked = 0;
  const times = [];
  for (let h = 1; h < 24; h++) times.push(['hour', 3600 * h - 0.5]);
  times.push(['midnight', DAY - 0.5]);
  for (let k = 0; k < samples; k++) times.push(['other', 1800 + k * (DAY / samples) + 0.37 * k]);
  for (const [kind, t] of times) {
    const r = kinds[kind];
    for (let n = 0; n < far.N; n++) {
      const a = moving(far, n, t), b = moving(far, n, t + 1);
      for (const [id, s] of a.vehicles) {
        checked++;
        const s2 = b.vehicles.get(id);
        if (s2 === undefined) {
          // Left the stream: past the link end is normal; before it, at the queue tail or by a spacing change.
          if (s + Math.max(a.speed, b.speed) * 1.2 + tolerance < a.length) { ends++; if (b.queue > 0) endsAtQueue++; }
          continue;
        }
        r.pairs++;
        // The model moves a vehicle by its speed and, where the density changes, by s times the change of spacing
        // (s = (E + id) * spacing): on a nearly empty link whose density differs a lot between two hours that is
        // metres a second. That is the model's motion, reported apart; a jump is anything beyond both.
        const stretch = s * Math.abs(b.spacing - a.spacing) / a.spacing;
        r.maxStretch = Math.max(r.maxStretch ?? 0, +stretch.toFixed(1));
        const jump = Math.abs(s2 - s) - Math.max(a.speed, b.speed) * 1.1 - stretch - tolerance;
        if (jump > 0) { r.jumps++; r.maxJump = Math.max(r.maxJump, +jump.toFixed(1)); }
      }
    }
  }
  return {links: far.N, vehiclePairsChecked: checked, ...kinds, earlyEnds: ends, earlyEndsWithAQueue: endsAtQueue};
}

// Far vehicles per road-km in rings around the near cut, for one frame of the pan: all of the model's vehicles
// (far) and as the layer draws them, weighted by its near fade (farDrawn).
// frame: {eye: [x, y, z] world, clock seconds, cut: near draw distance, offset: [ox, oz] world position of the origin}
export function ringDensity(far, frame, rings) {
  const [ex, ey, ez] = frame.eye, [ox, oz] = frame.offset, reach = Math.max(...rings.map(r => r[1]));
  const roadKm = rings.map(() => 0), weighted = rings.map(() => 0), all = rings.map(() => 0);
  const p = far.lines.pieces, cut = frame.cut;
  const fade = d => { const u = Math.min(1, Math.max(0, (d - cut) / (0.3 * cut))); return u * u * (3 - 2 * u); };
  const dist = (x, z) => Math.hypot(x - ex, ey - frame.ground, z - ez);
  const ringOf = d => rings.findIndex(([lo, hi]) => d >= lo && d < hi);
  for (let n = 0; n < far.N; n++) {
    const pieces = far.byLink[n];
    // Quick reject: a link wholly beyond the outer ring.
    let near = false;
    for (const i of pieces) {
      if (Math.min(dist(p.x0[i] + ox, p.z0[i] + oz), dist(p.x1[i] + ox, p.z1[i] + oz)) < reach + 200) { near = true; break; }
    }
    if (!near) continue;
    const m = moving(far, n, frame.clock);
    for (const i of pieces) {
      const x0 = p.x0[i] + ox, z0 = p.z0[i] + oz, x1 = p.x1[i] + ox, z1 = p.z1[i] + oz, lp = Math.hypot(x1 - x0, z1 - z0);
      if (lp < 0.1) continue;
      for (let u = 0.125; u < 1; u += 0.25) {
        const r = ringOf(dist(x0 + (x1 - x0) * u, z0 + (z1 - z0) * u));
        if (r >= 0) roadKm[r] += lp / 4 / 1000;
      }
      const offset = p.offset[i];
      for (const s of [...m.vehicles.values(), ...m.queued]) {
        if (s < offset || s >= offset + lp) continue;
        const u = (s - offset) / lp, d = dist(x0 + (x1 - x0) * u, z0 + (z1 - z0) * u), r = ringOf(d);
        if (r >= 0) { weighted[r] += fade(d); all[r]++; }
      }
    }
  }
  return rings.map((_, k) => ({roadKm: roadKm[k], far: all[k], farDrawn: weighted[k]}));
}
