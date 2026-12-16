// SPDX-License-Identifier: GPL-3.0-or-later
// The camera pans over the centre at the home height and low over the streets, and zooms in and out at home, like
// check-vehicle-continuity.mjs. Every frame records what each drawn car was drawn as (debug.traffic.drawn(): full
// model, far box or speck; body model and paint; lane simulation or estimated flow) and checks:
//  - look changes: a car (one id) drawn with another body model or paint than in the frame before. A car's body and
//    paint are a function of its id, so this must never happen;
//  - swaps: a car well inside the view ends, and within --window-ms (750 ms) a car with another id starts within a
//    few metres of where it was (a re-seed of the lane simulation leaves the street empty for about 0.4 s). On screen that is one car changing its model (or, with the same look, jumping), by
//    seam: estimated flow to flow (a road's cars renumbered), flow to lane simulation (the edge of the lane network),
//    lane to lane;
//  - flicker: a car whose level of detail (model, box, speck) switches and switches back within one second.
// Level-of-detail switches are counted and reported: a switch changes the silhouette, never the body model's family.
// Usage: node game/scripts/check-vehicle-identity.mjs --url <preview url with ?scene=...> [--profile low|high]
//   [--out result.json] [--report-only] [--speed 100] [--leg 1200] [--heights 900,300] [--zoom 1400,120]
//   [--zoom-seconds 24] [--radius 6] [--hold seconds] [--jump-minutes n]
// --jump-minutes (self-test): halfway through --hold the clock is set n minutes ahead, which re-seeds the lane
// simulation; the check must then report a burst of swaps.
import {mkdirSync, writeFileSync} from 'node:fs';
import {launch, parseArgs, withParams} from './lib/browser.mjs';

const opts = parseArgs(process.argv.slice(2), {profile: 'low', speed: '100', leg: '1200', heights: '900,300',
  zoom: '1400,120', zoomSeconds: '24', radius: '6', hold: '0', jumpMinutes: '0', minPixels: '3', windowMs: '750', gpu: 'metal', browser: 'chrome'});
if (!opts.url) throw new Error('--url is required');
const phone = opts.profile !== 'high';
const viewport = phone ? {width: 393, height: 852} : {width: 1440, height: 900};
const {instance} = await launch(opts);
let result;
try {
  const context = await instance.newContext({viewport, deviceScaleFactor: phone ? 3 : 2, isMobile: phone, hasTouch: phone});
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e).slice(0, 200)));
  await page.goto(withParams(opts.url, {survey: '0', perf: '1', profile: opts.profile}));
  await page.waitForFunction(() => window.__viewer?.debug?.traffic?.recordDrawn && window.__viewer.camera, null, {timeout: 240000});
  // --hold: the camera stays at home from the first frame for that many seconds (the start-up: the first cars, the
  // timetable reaching the worker), before the camera moves.
  const held = +opts.hold > 0 ? await page.evaluate(async ([seconds, jump]) => {
    const {camera: cam, debug} = window.__viewer, out = [], t0 = performance.now(), target = {...cam.pose().target};
    let jumped = !jump;
    debug.traffic.recordDrawn(true);
    await new Promise(resolve => {
      const step = now => {
        debug.traffic.recordDrawn(true);
        const camera = debug.camera;
        camera.updateMatrixWorld();
        const vp = new debug.THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
        out.push({t: now, leg: 'hold', distance: 0, target: [target.x, target.y, target.z], vp: [...vp], drawn: debug.traffic.drawn(),
          loadMs: now});
        if (!jumped && now - t0 >= seconds * 500) {
          jumped = true;
          const at = new Date((debug.traffic.seconds() + jump * 60) * 1000), input = document.getElementById('city-time');
          input.value = String(at.getUTCHours()).padStart(2, '0') + ':' + String(at.getUTCMinutes()).padStart(2, '0');
          input.dispatchEvent(new Event('change'));
          const speed = document.getElementById('clock-speed');
          speed.value = '1';
          speed.dispatchEvent(new Event('change'));
        }
        if (now - t0 < seconds * 1000) requestAnimationFrame(step); else resolve();
      };
      requestAnimationFrame(step);
    });
    return out;
  }, [+opts.hold, +opts.jumpMinutes]) : [];
  await page.waitForFunction(() => window.__viewer.debug.traffic.snapshot().length > 0, null, {timeout: 180000}).catch(() => {});
  const legs = String(opts.heights).split(',').map(Number), [zoomFar, zoomNear] = String(opts.zoom).split(',').map(Number);
  const frames = await page.evaluate(async ({legs, leg, speed, zoomFar, zoomNear, zoomSeconds}) => {
    const {camera: cam, debug} = window.__viewer;
    const start = cam.pose(), home = {...start.target};
    const dir = {x: -Math.cos(0.35), z: -Math.sin(0.35)};
    const out = [];
    const record = (t, target, distance, leg) => {
      debug.traffic.recordDrawn(true);  // again each frame: a rebuilt traffic layer starts without the record
      const camera = debug.camera;
      camera.updateMatrixWorld();
      const vp = new debug.THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
      out.push({t, leg, distance, target: [target.x, target.y, target.z], vp: [...vp], drawn: debug.traffic.drawn()});
    };
    const run = (duration, at) => new Promise(resolve => {
      const t0 = performance.now();
      const step = now => {
        const u = Math.min(1, (now - t0) / duration);
        at(u, now);
        if (u < 1) requestAnimationFrame(step); else resolve();
      };
      requestAnimationFrame(step);
    });
    debug.traffic.recordDrawn(true);
    for (const distance of legs) {
      await cam.flyTo({target: home, distance}, {instant: true});
      await new Promise(r => setTimeout(r, 1500));
      await run(2 * leg / speed * 1000, (u, now) => {
        const s = (u < .5 ? u * 2 : 2 - u * 2) * leg;
        const target = {x: home.x + dir.x * s, y: home.y, z: home.z + dir.z * s};
        cam.flyTo({target, distance}, {instant: true});
        record(now, target, distance, 'pan ' + distance);
      });
    }
    await cam.flyTo({target: home, distance: zoomFar}, {instant: true});
    await new Promise(r => setTimeout(r, 1500));
    await run(zoomSeconds * 1000, (u, now) => {
      // Geometric in distance: in, then out.
      const v = u < .5 ? u * 2 : 2 - u * 2, distance = zoomFar * (zoomNear / zoomFar) ** v;
      cam.flyTo({target: home, distance}, {instant: true});
      record(now, home, distance, 'zoom');
    });
    debug.traffic.recordDrawn(false);
    return out;
  }, {legs, leg: +opts.leg, speed: +opts.speed, zoomFar, zoomNear, zoomSeconds: +opts.zoomSeconds});

  frames.unshift(...held);
  if (opts.framesOut) writeFileSync(opts.framesOut, JSON.stringify(frames));
  const radius = +opts.radius;
  const screen = (x, z, f) => {
    const m = f.vp, y = f.target[1];
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    return w > 0 ? [(m[0] * x + m[4] * y + m[8] * z + m[12]) / w, (m[1] * x + m[5] * y + m[9] * z + m[13]) / w] : null;
  };
  const inner = (x, z, f) => { const p = screen(x, z, f); return p && Math.abs(p[0]) <= .8 && Math.abs(p[1]) <= .8; };
  const lookChanges = [], swaps = [], flicker = [], bursts = [], switches = {}, layers = {};
  const last = new Map();  // id -> {i, layer, look, paint, source, x, z, pixels, switchedAt}
  const ids = frames.map(f => new Set(f.drawn.map(d => d[0])));
  frames.forEach((f, i) => {
    const here = ids[i];
    for (const [id, layer, look, paint, source, x, z, pixels] of f.drawn) {
      layers[layer] = (layers[layer] ?? 0) + 1;
      const prev = last.get(id);
      if (prev && prev.i === i - 1) {
        if (prev.look.replace('/older', '') !== look.replace('/older', '') || prev.paint !== paint ||
          (prev.layer === 'model' && layer === 'model' && prev.look !== look))
          lookChanges.push({id, leg: f.leg, from: [prev.look, prev.paint], to: [look, paint]});
        if (prev.layer !== layer) {
          const key = prev.layer + '>' + layer;
          switches[key] = (switches[key] ?? 0) + 1;
          if (prev.switchedFrom === layer && f.t - prev.switchedAt < 1000)
            flicker.push({id, leg: f.leg, layers: [layer, prev.layer, layer], ms: Math.round(f.t - prev.switchedAt), pixels: +pixels.toFixed(1)});
          last.set(id, {i, layer, look, paint, source, x, z, pixels, switchedAt: f.t, switchedFrom: prev.layer});
          continue;
        }
      }
      last.set(id, {i, layer, look, paint, source, x, z, pixels, switchedAt: prev?.switchedAt ?? -Infinity, switchedFrom: prev?.switchedFrom});
    }
    // Cars that ended in the frame before, well inside the view and at least --min-pixels (3 CSS px) long: a new car near the same spot?
    if (i === 0) return;
    const before = frames[i - 1], swapsBefore = swaps.length;
    for (const [id, layer, look, paint, source, x, z, pixels] of before.drawn) {
      if (here.has(id) || pixels < +opts.minPixels || !inner(x, z, before) || before.leg !== f.leg) continue;
      let best = null;
      for (let j = i; j < frames.length && frames[j].t - f.t <= +opts.windowMs && frames[j].leg === f.leg; j++) {
        for (const d of frames[j].drawn) {
          // A car that starts: not drawn in the frame before this one.
          if (d[0] === id || ids[j - 1].has(d[0])) continue;
          const gap = Math.hypot(d[5] - x, d[6] - z);
          if (gap <= radius && (!best || gap < best.gap)) best = {d, gap, frames: j - i + 1};
        }
        if (best) break;
      }
      if (!best) continue;
      const [nid, nlayer, nlook, npaint, nsource] = best.d;
      swaps.push({leg: f.leg, seam: source + '>' + nsource, changed: look.replace('/older', '') !== nlook.replace('/older', '') || paint !== npaint,
        from: {id, layer, look, paint}, to: {id: nid, layer: nlayer, look: nlook, paint: npaint}, gapMetres: +best.gap.toFixed(1),
        frames: best.frames, pixels: +pixels.toFixed(1), at: Math.round(f.t)});
    }
    // Many swaps in one frame: the world was placed again (a re-seed), every car on screen at once.
    const inFrame = swaps.length - swapsBefore;
    if (inFrame >= 5) bursts.push({leg: f.leg, at: Math.round(f.t), swaps: inFrame, drawn: f.drawn.length});
  });
  const seams = {};
  for (const s of swaps) { const k = s.seam + (s.changed ? ' (look changed)' : ' (same look)'); seams[k] = (seams[k] ?? 0) + 1; }
  const legsSeen = [...new Set(frames.map(f => f.leg))];
  const perLeg = Object.fromEntries(legsSeen.map(leg => {
    const fs = frames.filter(f => f.leg === leg);
    return [leg, {frames: fs.length, seconds: +((fs.at(-1).t - fs[0].t) / 1000).toFixed(1),
      carsPerFrame: Math.round(fs.reduce((a, f) => a + f.drawn.length, 0) / fs.length),
      swapsWithLookChange: swaps.filter(s => s.leg === leg && s.changed).length, flicker: flicker.filter(s => s.leg === leg).length}];
  }));
  const seconds = (frames.at(-1).t - frames[0].t) / 1000;
  result = {url: opts.url, profile: opts.profile, viewport, frames: frames.length, seconds: +seconds.toFixed(1),
    drawnByLayer: layers, lodSwitches: switches, lookChanges: lookChanges.length, swaps: swaps.length,
    swapsWithLookChange: swaps.filter(s => s.changed).length, seams, bursts, flicker: flicker.length, perLeg,
    examples: {lookChanges: lookChanges.slice(0, 8), swaps: swaps.filter(s => s.changed).slice(0, 12), flicker: flicker.slice(0, 8)}, errors};
  await context.close();
} finally {
  await instance.close();
}
if (opts.out) { mkdirSync(opts.out.replace(/\/[^/]*$/, ''), {recursive: true}); writeFileSync(opts.out, JSON.stringify(result, null, 1)); }
console.log(`${result.profile} ${result.frames} frames over ${result.seconds} s: ${result.lookChanges} look changes, ` +
  `${result.swapsWithLookChange} swaps with another look (${result.swaps} swaps in all: ${JSON.stringify(result.seams)}), ` +
  `${result.flicker} flickers; LOD switches ${JSON.stringify(result.lodSwitches)}`);
if ((result.lookChanges + result.swapsWithLookChange + result.flicker + result.errors.length) && !opts.reportOnly) process.exit(1);
