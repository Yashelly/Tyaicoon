// SPDX-License-Identifier: GPL-3.0-or-later
import {checkProfile} from './lib/check-profile.mjs';
const {host, required} = checkProfile('far-traffic-motion');
// Far traffic F3b: jumps of the far layer (?farTraffic=1), measured on screenshots of the canvas.
//  zoom:   clock paused; the camera zooms out over the centre in steps of 3 % from --from to --to metres. Per step,
//          the bright pixels of the layer (flag on minus flag off is not needed: the clock is paused, so only the
//          layer's thinning changes them) are counted; a pop is a step where the count changes by more than the
//          zoom alone explains. Reports the largest step-to-step change of the count relative to its trend.
//  joints: camera still at --distance, clock at speed 1; frames --ms apart. A pop is a bright pixel with no bright
//          pixel within 3 px in the previous frame (at 6 km a dash moves well under 1 px between frames, so
//          appearing pixels are dashes that start or end, mostly at link joints). Reports pops per frame.
// Usage: node game/scripts/check-far-traffic-motion.mjs --url <preview url> --mode zoom|joints [--time 08:00]
//        [--from 6000] [--to 30000] [--distance 6000] [--frames 30] [--ms 200] [--out file.json]
import {writeFileSync} from 'node:fs';
import {PNG} from 'pngjs';
import {launch, parseArgs, withParams} from './lib/browser.mjs';

const o = parseArgs(process.argv.slice(2), {mode: 'zoom', time: '08:00', from: '6000', to: '30000', distance: '6000',
  frames: '30', ms: '200'});
const {instance} = await launch({});
const ctx = await instance.newContext({viewport: {width: 1440, height: 900}, deviceScaleFactor: 1});
await ctx.addInitScript(() => localStorage.setItem('control-goals-v1', '["move","zoom","select","select-transit"]'));
const page = await ctx.newPage();
await page.goto(withParams(String(o.url), {survey: '0', perf: 'loop', time: o.time, speed: o.mode === 'zoom' ? '0' : '1',
  farTraffic: '1'}));
await page.waitForFunction(() => window.__sceneReady && window.__viewer?.debug, null, {timeout: 400000, polling: 500});
await page.evaluate(() => window.__sceneReady);
await page.waitForFunction(() => window.__viewer.debug.scene.getObjectByName('Far traffic'), null, {timeout: 120000});
await page.addStyleTag({content: 'pre[aria-hidden="true"]{display:none!important}'});
const centre = required(o, 'center').split(',').map(Number);
const fly = d => page.evaluate(async ([ll, d]) => {
  const cam = window.__viewer.camera, [x, z] = window.__viewer.debug.streaming.model.project(ll);
  await cam.flyTo({target: {x, y: cam.elevation(x, z), z}, distance: d}, {instant: true});
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
}, [centre, d]);
const shot = async () => PNG.sync.read(await page.locator('#viewport canvas').screenshot({caret: 'hide'}));
// Bright: well above the dark map, at night the lights; by day the light specks (luma > 200) and dark ones are not
// separated from roads, so these checks run at night (08:00 on the scene's December day).
const brightMask = png => {
  const out = new Uint8Array(png.width * png.height);
  for (let i = 0; i < out.length; i++) {
    const r = png.data[4 * i], g = png.data[4 * i + 1], b = png.data[4 * i + 2];
    out[i] = (0.3 * r + 0.59 * g + 0.11 * b > 170 || (r > 200 && g < 90)) ? 1 : 0;
  }
  return out;
};
const result = {mode: o.mode, url: o.url, time: o.time};
if (o.mode === 'zoom') {
  const counts = [];
  for (let d = +o.from; d <= +o.to; d *= 1.03) {
    await fly(d);
    await page.waitForTimeout(250);
    counts.push({d: Math.round(d), bright: brightMask(await shot()).reduce((a, b) => a + b, 0)});
  }
  // Relative change of the count from step to step, against the median change (the zoom's own trend).
  const steps = counts.slice(1).map((c, i) => Math.abs(Math.log((c.bright + 1) / (counts[i].bright + 1))));
  const sorted = [...steps].sort((a, b) => a - b), median = sorted[sorted.length >> 1];
  Object.assign(result, {counts, maxStep: +Math.max(...steps).toFixed(3), medianStep: +median.toFixed(3),
    popSteps: steps.filter(s => s > 4 * median + 0.02).length});
} else {
  await fly(+o.distance);
  await page.waitForTimeout(3000);
  let previous = brightMask(await shot()), w = 1440, h = 900;
  const pops = [];
  for (let f = 0; f < +o.frames; f++) {
    await page.waitForTimeout(+o.ms);
    const now = brightMask(await shot());
    let n = 0;
    for (let y = 3; y < h - 3; y++) for (let x = 3; x < w - 3; x++) {
      if (!now[y * w + x]) continue;
      let near = false;
      for (let dy = -3; dy <= 3 && !near; dy++) for (let dx = -3; dx <= 3; dx++) if (previous[(y + dy) * w + x + dx]) { near = true; break; }
      if (!near) n++;
    }
    pops.push(n);
    previous = now;
  }
  const bright = previous.reduce((a, b) => a + b, 0);
  Object.assign(result, {pops, meanPops: +(pops.reduce((a, b) => a + b, 0) / pops.length).toFixed(1), bright,
    popShare: +(pops.reduce((a, b) => a + b, 0) / pops.length / Math.max(1, bright)).toFixed(4)});
}
console.log(JSON.stringify({...result, counts: undefined}));
if (o.out) writeFileSync(String(o.out), JSON.stringify(result, null, 1));
await instance.close();
