// SPDX-License-Identifier: GPL-3.0-or-later
// a scripted path over the centre, at the home height and low over the streets, out and back. Every frame records
// the drawn cars (road traffic snapshot) and scheduled transit vehicles (their drawn footprints) and checks:
//  - pops: a vehicle that is drawn, stays well inside the draw distance, and is missing in between (vanishes and
//    reappears);
//  - beyond the haze: a vehicle drawn farther (in view depth, as three.js applies the fog) than the far edge of the
//    haze, where it can only be the background colour;
//  - jumps: a drawn vehicle that moves between two frames by more than its speed times the frame time plus a
//    tolerance (hops back and forth, teleports between timelines).
// "Well inside" is in the middle 90 % of the frame and within --inner (0.8) of the draw distance the page reports
// (debug.traffic.drawDistance(kind), from the eye), or of --carRadius / --busRadius around the look-at point for
// builds that do not report one (the fixed 300 m / 280 m discs). Missing frames are judged on the straight line
// between where the vehicle vanished and where it reappeared.
// Usage: node game/scripts/check-vehicle-continuity.mjs --url <preview url with ?scene=...> [--profile low|high]
//   [--out result.json] [--video file.mp4] [--report-only] [--tolerance 0.75] [--speed 100] [--far]
// --far also checks the far traffic layer: its model swept over a day for jumps at hour marks, at midnight and elsewhere, and per tenth frame of the
// pan the vehicles per road-km just inside the near cars' draw distance (near cars, and the far model there) and just
// beyond it (as the layer draws them, through its near fade, and at full weight), so a gap or a doubling at the
// hand-over shows as a step in density, and how far from the eye 95 % of the near cars are (lib/far-handover.mjs). Reported, not asserted, except jumps at hour marks and
// midnight.
// --video records the page with a CDP screencast and assembles the frames with ffmpeg (on PATH or Homebrew).
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {launch, parseArgs, withParams} from './lib/browser.mjs';
import {loadFar, ringDensity, sweep} from './lib/far-handover.mjs';

const opts = parseArgs(process.argv.slice(2), {profile: 'low', inner: '0.8', carRadius: '300', busRadius: '280',
  tolerance: '0.75', speed: '100', leg: '1200', heights: '900,300', gpu: 'metal', browser: 'chrome'});
if (!opts.url) throw new Error('--url is required');
const phone = opts.profile !== 'high';
const viewport = phone ? {width: 393, height: 852} : {width: 1440, height: 900};
const {instance} = await launch(opts);
let result;
try {
  const context = await instance.newContext({viewport, deviceScaleFactor: phone ? 3 : 2, isMobile: phone, hasTouch: phone});
  const page = await context.newPage();
  let frameDir = null, frameCount = 0, cdp = null;
  async function startScreencast() {
    if (!opts.video) return;
    frameDir = mkdtempSync(join(tmpdir(), 'pan-frames-'));
    cdp = await context.newCDPSession(page);
    cdp.on('Page.screencastFrame', ({data, sessionId}) => {
      writeFileSync(join(frameDir, String(frameCount++).padStart(5, '0') + '.jpg'), Buffer.from(data, 'base64'));
      cdp.send('Page.screencastFrameAck', {sessionId}).catch(() => {});
    });
    await cdp.send('Page.startScreencast', {format: 'jpeg', quality: 70, maxWidth: phone ? 393 : 960, maxHeight: phone ? 852 : 600});
  }
  const errors = [];
  page.on('pageerror', e => errors.push(String(e).slice(0, 200)));
  await page.goto(withParams(opts.url, {survey: '0', perf: '1', profile: opts.profile}));
  await page.waitForFunction(() => window.__viewer?.debug?.traffic && window.__viewer.camera, null, {timeout: 240000});
  await page.waitForFunction(() => window.__viewer.debug.traffic.snapshot().length > 0 &&
    window.__viewer.debug.traffic.busFootprints().length > 0, null, {timeout: 180000}).catch(() => {});
  const legs = String(opts.heights).split(',').map(Number);
  let far = null, farOffset = null;
  if (opts.far) {
    far = await loadFar(new URL(new URL(opts.url).searchParams.get('scene') ?? 'scene.json', opts.url).href);
    farOffset = await page.evaluate(o => window.__viewer.debug.streaming.model.project(o), far.origin);
  }
  await startScreencast();
  const frames = await page.evaluate(async ({legs, leg, speed}) => {
    const {camera: cam, debug} = window.__viewer;
    const start = cam.pose(), home = {...start.target};
    const dir = {x: -Math.cos(0.35), z: -Math.sin(0.35)};  // west-north-west across the centre
    const out = [];
    const record = (t, target, distance) => {
      // The time each position was computed for, when the page reports it (lane cars and simulated trips: the
      // shown time of the snapshots; the estimated flow and other trips: the clock).
      const cars = debug.traffic.snapshot().map(c => [c.id, c.x, c.z, c.speed ?? 0, c.t]);
      const seen = new Set(), buses = [];
      for (const f of debug.traffic.busFootprints()) if (!seen.has(f.id)) { seen.add(f.id); buses.push([f.id, f.x, f.z, f.speed ?? 0, f.t]); }
      const draw = debug.traffic.drawDistance ? {car: debug.traffic.drawDistance('car'), bus: debug.traffic.drawDistance('bus')} : null;
      const camera = debug.camera;
      camera.updateMatrixWorld();
      const vp = new debug.THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
      const clock = debug.traffic.seconds(), shown = debug.traffic.simulation?.displayTime?.(null, clock) ?? clock;
      out.push({t, sim: shown, clock, target: [target.x, target.y, target.z], eye: cam.pose().position, vp: [...vp],
        camera: [camera.position.x, camera.position.y, camera.position.z],
        distance, cars, buses, draw, haze: debug.scene?.fog?.far ?? null});
    };
    for (const distance of legs) {
      await cam.flyTo({target: home, distance}, {instant: true});
      await new Promise(r => setTimeout(r, 1500));
      const duration = 2 * leg / speed * 1000;
      const t0 = performance.now();
      await new Promise(resolve => {
        const step = now => {
          const u = Math.min(1, (now - t0) / duration), s = (u < .5 ? u * 2 : 2 - u * 2) * leg;
          const target = {x: home.x + dir.x * s, y: home.y, z: home.z + dir.z * s};
          cam.flyTo({target, distance}, {instant: true});
          record(now, target, distance);
          if (u < 1) requestAnimationFrame(step); else resolve();
        };
        requestAnimationFrame(step);
      });
    }
    return out;
  }, {legs, leg: +opts.leg, speed: +opts.speed});

  // Analysis per kind.
  const inner = +opts.inner, tol = +opts.tolerance;
  function analyse(kind, fixedRadius) {
    const tracks = new Map();
    frames.forEach((f, i) => {
      for (const [id, x, z, v, t] of f[kind]) {
        if (!tracks.has(id)) tracks.set(id, []);
        tracks.get(id).push({i, x, z, v, t: t ?? f.sim});
      }
    });
    // A build that reports its draw distance measures it from the eye (3D); the fixed discs of the old build were
    // measured on the ground from the look-at point.
    // ... and in view: inside 90 % of the frame in both directions (the camera's view-projection of that frame).
    const inView = (p, f) => {
      const m = f.vp, y = f.target[1];
      const x = m[0] * p.x + m[4] * y + m[8] * p.z + m[12], yy = m[1] * p.x + m[5] * y + m[9] * p.z + m[13];
      const w = m[3] * p.x + m[7] * y + m[11] * p.z + m[15];
      return w > 0 && Math.abs(x / w) <= .9 && Math.abs(yy / w) <= .9;
    };
    const insideAt = (p, i) => {
      const f = frames[i];
      if (!inView(p, f)) return false;
      if (f.draw) return Math.hypot(p.x - f.eye[0], f.target[1] - f.eye[1], p.z - f.eye[2]) <= inner * f.draw[kind === 'cars' ? 'car' : 'bus'];
      return Math.hypot(p.x - f.target[0], p.z - f.target[2]) <= inner * fixedRadius;
    };
    const pops = [], jumps = [];
    // View depth of a point in a frame: the clip w of a perspective projection.
    const depthAt = (p, f) => { const m = f.vp, y = f.target[1]; return m[3] * p.x + m[7] * y + m[11] * p.z + m[15]; };
    let beyondHaze = 0, maxDepthOverHaze = -Infinity;
    frames.forEach(f => {
      if (!(f.haze < 1e8)) return;
      for (const [, x, z] of f[kind]) {
        const over = depthAt({x, z}, f) - f.haze;
        maxDepthOverHaze = Math.max(maxDepthOverHaze, over);
        if (over > 5) beyondHaze++;  // the vehicle's height above the look-at plane shifts its depth a few metres
      }
    });
    for (const [id, points] of tracks) {
      for (let k = 1; k < points.length; k++) {
        const a = points[k - 1], b = points[k];
        if (frames[a.i].distance !== frames[b.i].distance) continue;  // camera height changed between legs
        const dt = (frames[b.i].t - frames[a.i].t) / 1000 * (frames[b.i].sim - frames[a.i].sim > 0 ? 1 : 1);
        const simDt = Math.max(0, b.t - a.t);
        if (b.i - a.i > 1) {
          // Missing frames in between: a pop if the vehicle, moving straight from where it was to where it
          // reappears, would have stayed well inside the draw distance in every missing frame.
          let inside = insideAt(a, a.i) && insideAt(b, b.i);
          for (let j = a.i + 1; inside && j < b.i; j++) {
            const u = (j - a.i) / (b.i - a.i);
            inside = insideAt({x: a.x + (b.x - a.x) * u, z: a.z + (b.z - a.z) * u}, j);
          }
          if (inside) pops.push({id, missingFrames: b.i - a.i - 1, at: frames[a.i].t, xy: [a.x, a.z]});
          continue;
        }
        // Speed times the shown-time step, 10 % plus 2 m/s of speed change for longer steps, plus the tolerance.
        const moved = Math.hypot(b.x - a.x, b.z - a.z), allowed = (Math.max(a.v, b.v) * 1.1 + 2 * simDt) * simDt + tol;
        if (moved > allowed) jumps.push({id, moved: +moved.toFixed(2), allowed: +allowed.toFixed(2), simDt: +simDt.toFixed(3), wallDt: +dt.toFixed(3), at: frames[a.i].t});
      }
    }
    const perFrame = frames.map(f => f[kind].length);
    return {vehicles: tracks.size, drawnPerFrame: {min: Math.min(...perFrame), max: Math.max(...perFrame)},
      emptyFrames: perFrame.filter(n => n === 0).length, pops: pops.length, jumps: jumps.length, beyondHaze,
      maxDepthOverHazeMetres: Number.isFinite(maxDepthOverHaze) ? +maxDepthOverHaze.toFixed(1) : null,
      hazeFarMetres: (() => { const h = frames.map(f => f.haze).filter(h => h < 1e8); return h.length ? [Math.round(Math.min(...h)), Math.round(Math.max(...h))] : null; })(),
      examples: {pops: pops.slice(0, 8), jumps: jumps.sort((a, b) => b.moved - a.moved).slice(0, 8)}};
  }
  const intervals = frames.slice(1).map((f, i) => f.t - frames[i].t).sort((a, b) => a - b);
  result = {url: opts.url, profile: opts.profile, viewport, frames: frames.length,
    frameMs: {median: +intervals[intervals.length >> 1].toFixed(1), p95: +intervals[Math.floor(intervals.length * .95)].toFixed(1)},
    path: {heights: legs, legMetres: +opts.leg, speedMetresPerSecond: +opts.speed},
    cars: analyse('cars', +opts.carRadius), transit: analyse('buses', +opts.busRadius), errors};
  if (far) {
    // Hand-over rings, in fractions of the near cut: near cars inside it, the far layer beyond it.
    const median = a => { const b = a.filter(Number.isFinite).sort((x, y) => x - y); return b.length ? +b[b.length >> 1].toFixed(2) : null; };
    const rows = [];
    frames.forEach((f, i) => {
      if (i % 10 || !f.draw) return;
      const cut = f.draw.car, rings = [[0.7 * cut, cut], [cut, 1.3 * cut], [1.3 * cut, 1.6 * cut]];
      const r = ringDensity(far, {eye: f.camera, ground: f.target[1] + 4, clock: f.clock, cut, offset: farOffset}, rings);
      const ds = f.cars.map(([, x, z]) => Math.hypot(x - f.camera[0], f.target[1] - f.camera[1], z - f.camera[2])).sort((a, b) => a - b);
      const near = ds.filter(d => d >= rings[0][0] && d < cut).length;
      rows.push({distance: f.distance, cut, nearPerKm: near / r[0].roadKm, farModelInsidePerKm: r[0].far / r[0].roadKm,
        farDrawnInFadePerKm: r[1].farDrawn / r[1].roadKm, farModelInFadePerKm: r[1].far / r[1].roadKm,
        farDrawnBeyondPerKm: r[2].farDrawn / r[2].roadKm, roadKm: r.map(x => +x.roadKm.toFixed(2)),
        nearReach: ds.length ? ds[Math.floor(0.95 * (ds.length - 1))] : NaN});
    });
    const byHeight = {};
    for (const h of legs) {
      const sel = rows.filter(r => r.distance === h);
      byHeight[h] = {samples: sel.length, cutMetres: median(sel.map(r => r.cut)), nearCarsReachMetres: median(sel.map(r => r.nearReach)),
        perRoadKm: {nearCarsInside: median(sel.map(r => r.nearPerKm)), farModelInside: median(sel.map(r => r.farModelInsidePerKm)),
          farDrawnInFade: median(sel.map(r => r.farDrawnInFadePerKm)), farModelInFade: median(sel.map(r => r.farModelInFadePerKm)),
          farDrawnBeyond: median(sel.map(r => r.farDrawnBeyondPerKm))},
        roadKmInRings: sel[0]?.roadKm ?? null};
    }
    result.far = {sweep: sweep(far), handover: byHeight};
  }
  if (cdp) {
    await cdp.send('Page.stopScreencast').catch(() => {});
    const ffmpeg = ['ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].find(b => spawnSync(b, ['-version']).status === 0);
    const fps = Math.max(5, Math.round(frameCount / ((frames.at(-1).t - frames[0].t) / 1000 + 3 * legs.length)));
    if (ffmpeg && frameCount) {
      mkdirSync(opts.video.replace(/\/[^/]*$/, ''), {recursive: true});
      const r = spawnSync(ffmpeg, ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', join(frameDir, '%05d.jpg'),
        '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '30', opts.video]);
      result.video = r.status === 0 ? {file: opts.video, frames: frameCount, fps} : {error: String(r.stderr).slice(0, 300)};
    } else result.video = {error: 'ffmpeg not found', frames: frameCount};
    rmSync(frameDir, {recursive: true, force: true});
  }
  await context.close();
} finally {
  await instance.close();
}
if (opts.out) { mkdirSync(opts.out.replace(/\/[^/]*$/, ''), {recursive: true}); writeFileSync(opts.out, JSON.stringify(result, null, 1)); }
const line = kind => `${kind}: ${result[kind].vehicles} vehicles, drawn ${result[kind].drawnPerFrame.min}-${result[kind].drawnPerFrame.max} per frame, ` +
  `${result[kind].emptyFrames} empty frames, ${result[kind].pops} pops, ${result[kind].jumps} jumps, ${result[kind].beyondHaze} beyond the haze`;
console.log(`${result.profile} ${result.frames} frames (median ${result.frameMs.median} ms); ${line('cars')}; ${line('transit')}`);
if (result.far) {
  const s = result.far.sweep;
  console.log(`far: ${s.links} links; jumps at hour marks ${s.hour.jumps} of ${s.hour.pairs} (max ${s.hour.maxJump} m), at midnight ` +
    `${s.midnight.jumps} of ${s.midnight.pairs}, elsewhere ${s.other.jumps} of ${s.other.pairs}; ${s.earlyEnds} left the stream before the ` +
    `link end (${s.earlyEndsWithAQueue} where a queue stands)`);
  for (const [h, v] of Object.entries(result.far.handover))
    console.log(`far hand-over at ${h} m (cut ${v.cutMetres} m, 95 % of near cars within ${v.nearCarsReachMetres} m), vehicles per road-km: near cars inside ${v.perRoadKm.nearCarsInside}, ` +
      `far model inside ${v.perRoadKm.farModelInside}; beyond, far drawn ${v.perRoadKm.farDrawnInFade} of ${v.perRoadKm.farModelInFade} in the fade, ` +
      `${v.perRoadKm.farDrawnBeyond} past it`);
}
const farJumps = result.far ? result.far.sweep.midnight.jumps + result.far.sweep.hour.jumps : 0;
const failed = result.cars.pops + result.cars.jumps + result.transit.pops + result.transit.jumps +
  result.cars.beyondHaze + result.transit.beyondHaze + result.errors.length + farJumps;
if (failed && !opts.reportOnly) process.exit(1);
