// SPDX-License-Identifier: GPL-3.0-or-later
// Draw calls and triangles of road traffic on the phone page (low) at gameplay views: home, and 400 m and 150 m over
// the old town; road traffic on and off (#traffic-show), clock paused. Also what the cars were drawn as.
// Usage: node game/scripts/check-traffic-draw-cost.mjs <url> [profile]
import {launch, withParams} from './lib/browser.mjs';
const [url, profile = 'low'] = process.argv.slice(2);
const {instance} = await launch({});
const ctx = await instance.newContext({viewport: {width: 393, height: 852}, deviceScaleFactor: 3, isMobile: true, hasTouch: true});
const page = await ctx.newPage();
await page.goto(withParams(url, {survey: '0', perf: '1', profile}));
await page.waitForFunction(() => window.__viewer?.debug?.traffic?.snapshot?.().length > 0, null, {timeout: 240000});
await page.waitForTimeout(6000);
const result = await page.evaluate(async () => {
  const {camera: cam, debug} = window.__viewer, wait = ms => new Promise(r => setTimeout(r, ms));
  const speed = document.getElementById('clock-speed'); speed.value = '0'; speed.dispatchEvent(new Event('change'));
  const toggle = document.getElementById('traffic-show');
  const home = cam.pose();
  const views = [['home', {}], ['400 m', {distance: 400}], ['150 m', {distance: 150}]];
  const out = [];
  debug.traffic.recordDrawn(true);
  for (const [name, pose] of views) {
    await cam.flyTo({...home, ...pose, target: home.target}, {instant: true});
    const row = {view: name};
    for (const on of [true, false]) {
      toggle.checked = on; toggle.dispatchEvent(new Event('change'));
      debug.render(); await wait(1500); debug.render(); await wait(300);
      const s = window.__perf.snapshot();
      row[on ? 'on' : 'off'] = {calls: s.main.calls, triangles: s.main.triangles, shadowCalls: s.shadow.calls, shadowTriangles: s.shadow.triangles};
      if (on) { const by = {}; for (const d of debug.traffic.drawn()) by[d[1]] = (by[d[1]] ?? 0) + 1; row.drawn = by; }
    }
    row.traffic = {calls: row.on.calls - row.off.calls, triangles: row.on.triangles - row.off.triangles,
      shadowCalls: row.on.shadowCalls - row.off.shadowCalls, shadowTriangles: row.on.shadowTriangles - row.off.shadowTriangles};
    out.push(row);
  }
  return out;
});
for (const r of result) console.log(JSON.stringify({view: r.view, drawn: r.drawn, traffic: r.traffic, total: r.on}));
await instance.close();
