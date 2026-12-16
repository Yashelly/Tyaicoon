// SPDX-License-Identifier: GPL-3.0-or-later
import {checkProfile} from './lib/check-profile.mjs';
const {host} = checkProfile('view-pops');
// Compare each vehicle track with the effective draw distance. a car that ends (or starts) well inside the view is classified as at the render
// cut (within 30 m of the effective draw distance) or elsewhere (lane-network edge, path end, ...).
// usage: node game/scripts/check-view-pops.mjs <url with ?scene=...> <out.json> [profile=low] [lon,lat,dist] [warm s] [seconds]
import {writeFileSync} from 'node:fs';
import {launch} from './lib/browser.mjs';
const [url, out, profile = 'low', view = host.view, warm = '60', seconds = '30'] = process.argv.slice(2);
if (!view) throw Error('Supply URL, output, profile and lon,lat,distance');
const [lon, lat, dist] = view.split(',').map(Number);
const {instance} = await launch({});
const ctx = await instance.newContext({viewport: {width: 393, height: 852}, deviceScaleFactor: 2, isMobile: true, hasTouch: true});
const page = await ctx.newPage();
await page.goto(url + (url.includes('?') ? '&' : '?') + 'profile=' + profile + '&survey=0&perf=1');
await page.waitForFunction(() => window.__viewer?.debug?.traffic?.snapshot?.().length > 0, null, {timeout: 240000});
const m = await page.evaluate(ll => window.__viewer.debug.streaming.model.project(ll), [lon, lat]);
await page.evaluate(([x, z, distance]) => window.__viewer.camera.flyTo({target: {x, z}, distance}), [...m, dist]);
await page.waitForTimeout(+warm * 1000);
await page.screenshot({path: out.replace(/\.json$/, '.png')});
const result = await page.evaluate(async seconds => {
  const {debug} = window.__viewer, cam = debug.camera, THREE = debug.THREE, v = new THREE.Vector3();
  debug.traffic.recordDrawn(true);
  const frames = [], events = {end: [], start: []}; let prev = new Map(), counts = [];
  const t0 = performance.now();
  while (performance.now() - t0 < seconds * 1000) {
    await new Promise(r => requestAnimationFrame(r));
    const cut = (debug.drawDistance ?? debug.traffic.drawDistance)('car'), cur = new Map();
    for (const [id, layer, spec, paint, src, x, z, pixels] of debug.traffic.drawn()) {
      v.set(x, (debug.streaming.model.elevation?.(x, z) ?? 0) + .4, z); const d = v.distanceTo(cam.position); v.project(cam);
      cur.set(id, {x: v.x, y: v.y, d, src, layer, pixels});
    }
    const inside = p => Math.abs(p.x) < .8 && Math.abs(p.y) < .8;
    for (const [id, p] of prev) if (!cur.has(id) && inside(p)) events.end.push({t: performance.now() - t0, id: String(id), src: p.src, d: +p.d.toFixed(1), cut: +cut.toFixed(1), atCut: p.d > cut - 30, ndc: [+p.x.toFixed(2), +p.y.toFixed(2)], layer: p.layer, px: +p.pixels.toFixed(1)});
    for (const [id, p] of cur) if (!prev.has(id) && prev.size && inside(p)) events.start.push({t: performance.now() - t0, id: String(id), src: p.src, d: +p.d.toFixed(1), cut: +cut.toFixed(1), atCut: p.d > cut - 30, ndc: [+p.x.toFixed(2), +p.y.toFixed(2)], layer: p.layer, px: +p.pixels.toFixed(1)});
    counts.push([cur.size, +cut.toFixed(0)]);
    prev = cur;
  }
  return {frames: counts.length, drawnMin: Math.min(...counts.map(c => c[0])), drawnMax: Math.max(...counts.map(c => c[0])), cutMin: Math.min(...counts.map(c => c[1])), cutMax: Math.max(...counts.map(c => c[1])), events};
}, +seconds);
const sum = list => ({total: list.length, atCut: list.filter(e => e.atCut).length, flow: list.filter(e => e.src === 'flow').length});
console.log(JSON.stringify({profile, view, frames: result.frames, drawn: [result.drawnMin, result.drawnMax], cut: [result.cutMin, result.cutMax], ends: sum(result.events.end), starts: sum(result.events.start)}));
writeFileSync(out, JSON.stringify(result, null, 1));
await instance.close();
