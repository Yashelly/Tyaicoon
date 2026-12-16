// SPDX-License-Identifier: GPL-3.0-or-later
import {checkProfile} from './lib/check-profile.mjs';
const {host, required} = checkProfile('far-traffic');
// What traffic a player sees at each camera distance. For each hour and
// view, the camera steps up a ladder of distances over one point; at each step, after a warm-up, it records:
//  - the effective car draw distance and the far edge of the haze (from the eye);
//  - the cars drawn (debug.traffic.drawn) by projected size in CSS pixels, and the scheduled vehicles drawn;
//  - visible traffic: the share of pixels that change when road traffic is switched off (#traffic-show), one frame each;
//  - movement: the share of pixels that change over 1 s with road traffic on and with it off, so the movement
//    traffic adds can be told from water, trees and the clock;
//  - a PNG of the view with traffic on.
// Usage: node game/scripts/check-far-traffic.mjs --url <preview url with ?scene=...> --out <dir> [--profile low|high]
//        [--times 08:00,14:00,23:00] [--views name:lon,lat;...] [--ladder 150,300,600,1200,2400,4800,max]
//        [--warm 8] [--timeout 300]
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {PNG} from 'pngjs';
import {launch, parseArgs, withParams} from './lib/browser.mjs';
import {diffImages} from './lib/shot-diff.mjs';

const opts = parseArgs(process.argv.slice(2), {profile: 'low', times: '08:00,14:00,23:00',
  views: host.views, ladder: '150,300,600,1200,2400,4800,max', warm: '8',
  timeout: '300'});
required(opts, 'views');

if (!opts.url || !opts.out) throw new Error('--url and --out are required');
mkdirSync(String(opts.out), {recursive: true});
const phone = opts.profile === 'low';
const views = String(opts.views).split(';').map(v => { const [name, ll] = v.split(':'); return {name, ll: ll.split(',').map(Number)}; });
const ladder = String(opts.ladder).split(',');
const {instance} = await launch({});
const rows = [];
try {
  for (const time of String(opts.times).split(',')) {
    const ctx = await instance.newContext(phone
      ? {viewport: {width: 393, height: 852}, deviceScaleFactor: 2, isMobile: true, hasTouch: true}
      : {viewport: {width: 1440, height: 900}, deviceScaleFactor: 1});
    await ctx.addInitScript(() => localStorage.setItem('control-goals-v1', '["move","zoom","select","select-transit"]'));
    const page = await ctx.newPage();
    await page.goto(withParams(String(opts.url), {survey: '0', perf: '1', profile: opts.profile, time, speed: '1'}));
    await page.waitForFunction(() => window.__sceneReady && window.__viewer?.debug?.traffic, null,
      {timeout: +opts.timeout * 1000, polling: 500});
    const minutes = hhmm => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + m; };
    const clock = await page.evaluate(() => document.querySelector('input[type=time]')?.value);
    if (!(minutes(clock) - minutes(time) >= 0 && minutes(clock) - minutes(time) < 15))
      throw new Error(`clock shows ${clock} after loading, not ${time}`);
    // speed=1 with time= runs the clock from that hour at normal speed (city-clock.js); choosing 1x in the menu
    // would jump to the live time instead.
    await page.evaluate(() => window.__viewer.debug.traffic.recordDrawn(true));
    const shot = async () => PNG.sync.read(await page.locator('#viewport canvas').screenshot({caret: 'hide', scale: 'device'}));
    const toggle = on => page.evaluate(on => { const t = document.getElementById('traffic-show'); if (t) { t.checked = on; t.dispatchEvent(new Event('change')); } }, on);
    for (const view of views) {
      const [x, z] = await page.evaluate(ll => window.__viewer.debug.streaming.model.project(ll), view.ll);
      for (const step of ladder) {
        const pose = await page.evaluate(async ([x, z, step]) => {
          const cam = window.__viewer.camera, exp = cam.experience;
          const distance = step === 'max' ? exp.maxDistance * .95 : +step;
          await cam.flyTo({target: {x, y: cam.elevation(x, z), z}, distance});
          await cam.settle();
          return cam.pose();
        }, [x, z, step]);
        await toggle(true);
        await page.waitForTimeout(+opts.warm * 1000);
        const sample = await page.evaluate(async () => {
          const {debug} = window.__viewer, frames = [];
          for (let i = 0; i < 30; i++) {
            await new Promise(r => requestAnimationFrame(r));
            const drawn = debug.traffic.drawn(), bins = {'<1': 0, '1-2': 0, '2-4': 0, '4-8': 0, '8+': 0};
            for (const d of drawn) { const p = d[7]; bins[p < 1 ? '<1' : p < 2 ? '1-2' : p < 4 ? '2-4' : p < 8 ? '4-8' : '8+']++; }
            frames.push({cars: drawn.length, bins, buses: debug.traffic.busFootprints().length, cut: debug.traffic.drawDistance('car'),
              busCut: debug.traffic.drawDistance('bus')});
          }
          return frames;
        });
        const a = await shot(); await page.waitForTimeout(1000); const b = await shot();
        await toggle(false); await page.waitForTimeout(400);
        const c = await shot(); await page.waitForTimeout(1000); const d = await shot();
        await toggle(true);
        const share = (p, q) => +diffImages(p, q, {tolerance: 8}).share.toFixed(5);
        const id = `${time.replace(':', '')}-${view.name}-${step}`;
        writeFileSync(join(String(opts.out), id + '.png'), PNG.sync.write(b));
        const last = sample.at(-1);
        const shown = await page.evaluate(() => document.querySelector('input[type=time]')?.value);
        const row = {time, shown, view: view.name, step, distance: +pose.distance.toFixed(0), fogFar: +pose.fogFar.toFixed(0),
          carCut: +last.cut.toFixed(0), busCut: +last.busCut.toFixed(0),
          cars: [Math.min(...sample.map(s => s.cars)), Math.max(...sample.map(s => s.cars))], bins: last.bins,
          buses: [Math.min(...sample.map(s => s.buses)), Math.max(...sample.map(s => s.buses))],
          trafficPixels: share(b, c), movingOn: share(a, b), movingOff: share(c, d), file: id + '.png'};
        rows.push(row); console.log(JSON.stringify(row));
      }
    }
    await ctx.close();
  }
} finally {
  await instance.close();
  writeFileSync(join(String(opts.out), 'far-traffic.json'), JSON.stringify({url: opts.url, profile: opts.profile, rows}, null, 1));
}
