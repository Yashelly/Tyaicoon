// SPDX-License-Identifier: GPL-3.0-or-later
import {checkProfile} from './lib/check-profile.mjs';
const {host, required} = checkProfile('far-traffic-view');
// Far traffic F3: pictures, recordings and cost of the whole-city traffic layer (?farTraffic=1).
// For each hour, it opens the scene with the clock at that hour (time= with speed=), with the flag on or off, and for
// each view it:
//  - flies there and waits;
//  - reads draw calls and triangles (main pass), renderer memory, the JS heap and the frame interval p50/p95 over
//    a window of continuous rendering (perf=loop);
//  - saves a PNG of the canvas;
//  - with --record, saves a sequence of frames for a GIF (assembled by the caller with ffmpeg).
// Views: top (the whole-city view, 0.95 of the maximum distance), 10km (oblique over the centre), centre (6 km over
// the centre). --uncapped lifts the frame-rate cap, so frame intervals measure cost, not vsync.
// Usage: node game/scripts/check-far-traffic-view.mjs --url <preview url with ?scene=...> --out <dir>
//        [--profile high|low] [--times 02:00,08:00] [--views top,10km,centre] [--flag on|off|both] [--speed 1]
//        [--record view:frames:ms] [--warm 6] [--timeout 400]
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {launch, parseArgs, withParams} from './lib/browser.mjs';

const opts = parseArgs(process.argv.slice(2), {profile: 'high', times: '08:00', views: 'top,10km,centre', flag: 'both',
  speed: '1', warm: '6', timeout: '400'});
if (!opts.url || !opts.out) throw new Error('--url and --out are required');
const out = String(opts.out);
mkdirSync(out, {recursive: true});
const phone = opts.profile === 'low';
const centre = required(opts, 'center').split(',').map(Number);
const flags = opts.flag === 'both' ? ['off', 'on'] : [String(opts.flag)];
const record = opts.record ? (([view, frames, ms]) => ({view, frames: +frames, ms: +ms}))(String(opts.record).split(':')) : null;
const {instance} = await launch({uncapped: Boolean(opts.uncapped)});
const rows = [];
try {
  for (const time of String(opts.times).split(',')) {
    for (const flag of flags) {
      const ctx = await instance.newContext(phone
        ? {viewport: {width: 393, height: 852}, deviceScaleFactor: 2, isMobile: true, hasTouch: true}
        : {viewport: {width: 1440, height: 900}, deviceScaleFactor: 1});
      await ctx.addInitScript(() => localStorage.setItem('control-goals-v1', '["move","zoom","select","select-transit"]'));
      const page = await ctx.newPage();
      const params = {survey: '0', perf: 'loop', profile: String(opts.profile), time, speed: String(opts.speed)};
      if (flag === 'on') params.farTraffic = '1';
      if (opts.depth === '0') params.farTrafficDepth = '0';
      if (opts.season) params.season = String(opts.season);  // summer: the scene's June scenario date
      await page.goto(withParams(String(opts.url), params));
      await page.waitForFunction(() => window.__sceneReady && window.__viewer?.debug?.traffic, null,
        {timeout: +opts.timeout * 1000, polling: 500});
      await page.evaluate(() => window.__sceneReady);
      if (flag === 'on') await page.waitForFunction(() => window.__viewer.debug.farTraffic(), null, {timeout: 120000, polling: 250});
      const [x, z] = await page.evaluate(ll => window.__viewer.debug.streaming.model.project(ll), centre);
      for (const view of String(opts.views).split(',')) {
        const pose = await page.evaluate(async ([x, z, view]) => {
          const cam = window.__viewer.camera, exp = cam.experience;
          const distance = view === 'top' ? exp.maxDistance * .95 : view === '10km' ? 10000 : 6000;
          await cam.flyTo({target: {x, y: cam.elevation(x, z), z}, distance});
          await cam.settle();
          return cam.pose();
        }, [x, z, view]);
        await page.waitForTimeout(+opts.warm * 1000);
        const sample = await page.evaluate(async () => {
          const wait = ms => new Promise(r => setTimeout(r, ms));
          await wait(3000);  // a full window of continuously rendered frames
          const s = window.__perf.snapshot();
          return {calls: s.main.calls, triangles: s.main.triangles, frame: s.frame, renderCpuMs: s.render_cpu_ms,
            memory: s.memory, heapMb: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
            canvas: s.canvas, far: window.__viewer.debug.farTraffic?.() ?? null, clock: document.querySelector('input[type=time]')?.value};
        });
        const id = `${opts.profile}-${opts.season ? opts.season + '-' : ''}${time.replace(':', '')}-${view}-${flag}`;
        await page.addStyleTag({content: 'pre[aria-hidden="true"]{display:none!important}'});
        writeFileSync(join(out, id + '.png'), await page.locator('#viewport canvas').screenshot({caret: 'hide', scale: 'device'}));
        if (record && record.view === view && flag === 'on') {
          const dir = join(out, `rec-${id}`);
          mkdirSync(dir, {recursive: true});
          for (let i = 0; i < record.frames; i++) {
            writeFileSync(join(dir, `f${String(i).padStart(3, '0')}.png`),
              await page.locator('#viewport canvas').screenshot({caret: 'hide', scale: 'css'}));
            await page.waitForTimeout(record.ms);
          }
        }
        // --marks lon,lat;lon,lat: where those places are on the canvas (CSS px), for numbered marks on the pictures.
        const marks = opts.marks ? await page.evaluate(list => {
          const {debug} = window.__viewer, cam = debug.camera, canvas = document.querySelector('#viewport canvas');
          const r = canvas.getBoundingClientRect();
          return list.map(([lon, lat]) => {
            const [x, z] = debug.streaming.model.project([lon, lat]);
            const v = new debug.THREE.Vector3(x, window.__viewer.camera.elevation(x, z), z).project(cam);
            return [Math.round((v.x + 1) / 2 * r.width), Math.round((1 - v.y) / 2 * r.height)];
          });
        }, String(opts.marks).split(';').map(p => p.split(',').map(Number))) : null;
        const row = {time, flag, view, profile: opts.profile, season: opts.season ?? 'scene day', marks, distance: Math.round(pose.distance), fogFar: Math.round(pose.fogFar),
          polarDeg: Math.round(pose.polar * 180 / Math.PI), ...sample, file: id + '.png'};
        rows.push(row);
        console.log(JSON.stringify(row));
      }
      await ctx.close();
    }
  }
} finally {
  await instance.close();
  writeFileSync(join(out, `views-${opts.profile}-${String(opts.times).replace(/[:,]/g, '')}.json`), JSON.stringify(rows, null, 1));
}
