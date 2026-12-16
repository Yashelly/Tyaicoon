// SPDX-License-Identifier: GPL-3.0-or-later
// Memory and input check of the game view on a phone-sized page.
// Chrome with a phone viewport, touch and a device pixel ratio of 3 stands in for the phone: it measures what the
// page asks of the device (JS heap, an estimate of GPU memory from the scene graph, texture and geometry counts,
// tiles), not the phone's own limits. Samples every --every seconds for --seconds from navigation; with --touch
// it then drags, pinches and rotates with synthetic touches for --touch seconds and keeps sampling.
// Usage: node game/scripts/check-mobile.mjs --url <preview url> [--profile low|high|auto] [--seconds 90]
//   [--touch 120] [--width 393 --height 852 --dpr 3] [--out result.json] [--shots dir]
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {gpuInfo, launch, parseArgs, watchConsole, withParams} from './lib/browser.mjs';

const opts = parseArgs(process.argv.slice(2), {width: '393', height: '852', dpr: '3', gpu: 'metal', browser: 'chrome',
  seconds: '90', every: '5', touch: '0', profile: 'auto', mobile: 'true'});
if (!opts.url) throw new Error('--url is required');
const mobile = opts.mobile !== 'false';

const {instance, launch: launchInfo} = await launch(opts);
const samples = [];
let result;
try {
  const context = await instance.newContext({viewport: {width: +opts.width, height: +opts.height},
    deviceScaleFactor: +opts.dpr, isMobile: mobile, hasTouch: mobile});
  const page = await context.newPage();
  const consoleMessages = watchConsole(page);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  const params = {survey: '0', perf: '1'};
  if (opts.profile !== 'auto') params.profile = opts.profile;
  const started = Date.now();
  await page.goto(withParams(opts.url, params), {waitUntil: 'commit'});

  // Everything the page holds: JS heap from CDP, GPU estimate from unique geometries, textures and render targets.
  const sample = async phase => {
    const metrics = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
    const page_ = await page.evaluate(() => {
      const v = window.__viewer?.debug;
      const perf = window.__perf?.snapshot?.();
      const profile = window.__deviceProfile ? {name: window.__deviceProfile.name, reasons: window.__deviceProfile.reasons} : null;
      if (!v) return {ready: false, profile, steps: window.__viewer?.camera?.loadSteps?.() ?? null};
      const geometries = new Set(), textures = new Set();
      let geometryBytes = 0, textureBytes = 0;
      const addTexture = t => {
        if (!t?.isTexture || textures.has(t)) return;
        textures.add(t);
        const image = t.image ?? t.source?.data;
        const w = image?.width ?? 0, h = image?.height ?? 0, d = image?.depth ?? 1;
        const bpp = t.isCompressedTexture ? 1 : (t.type === 1015 || t.type === 1016) ? 16 : 4;  // float / half
        textureBytes += w * h * d * bpp * (t.generateMipmaps || t.mipmaps?.length > 1 ? 4 / 3 : 1);
      };
      v.scene.traverse(o => {
        const g = o.geometry;
        if (g && !geometries.has(g)) {
          geometries.add(g);
          for (const a of Object.values(g.attributes)) geometryBytes += a.array?.byteLength ?? a.data?.array?.byteLength ?? 0;
          if (g.index) geometryBytes += g.index.array.byteLength;
        }
        for (const m of [o.material].flat()) if (m) for (const value of Object.values(m)) {
          addTexture(value);
          if (value && typeof value === 'object' && !value.isTexture) for (const u of Object.values(value)) addTexture(u?.value);
        }
      });
      let shadowBytes = 0;
      v.scene.traverse(o => { const map = o.shadow?.map; if (map) shadowBytes += map.width * map.height * 4 * 2; });
      const tiles = v.streaming.manager.stats();
      const pose = window.__viewer.camera?.pose?.();
      return {ready: true, profile,
        canvas: perf?.canvas, calls: perf?.main?.calls, triangles: perf?.main?.triangles,
        renderer_geometries: perf?.memory?.geometries, renderer_textures: perf?.memory?.textures, programs: perf?.memory?.programs,
        scene_geometry_mb: Math.round(geometryBytes / 1048576), scene_texture_mb: Math.round(textureBytes / 1048576),
        shadow_mb: Math.round(shadowBytes / 1048576),
        gpu_estimate_mb: Math.round((geometryBytes + textureBytes + shadowBytes) / 1048576),
        tiles_loaded: tiles.loaded, tiles_wanted: tiles.wanted, tiles_in_flight: tiles.inFlight, tiles_evicted: tiles.evicted,
        tile_budget_mb: Math.round(tiles.budget / 1048576), tile_bytes_mb: Math.round(tiles.bytes / 1048576),
        load_radius_m: pose ? Math.round(pose.loadRadius) : null, distance_m: pose ? Math.round(pose.distance ?? 0) : null,
        first_frame_ms: Math.round(performance.getEntriesByName('first-frame', 'mark')[0]?.startTime ?? -1),
        scene_ready_ms: Math.round(performance.getEntriesByName('scene-ready', 'mark')[0]?.startTime ?? -1),
        status: document.querySelector('#scene-status')?.hidden ? null : document.querySelector('#scene-status')?.textContent ?? null,
        device_notice: document.querySelector('#device-notice')?.hidden ? null : document.querySelector('#device-notice')?.dataset.kind ?? null};
    });
    const entry = {t_s: Math.round((Date.now() - started) / 1000), phase, js_heap_mb: Math.round((metrics.JSHeapUsedSize ?? 0) / 1048576), ...page_};
    samples.push(entry);
    process.stderr.write(`${JSON.stringify(entry)}\n`);
  };

  const deadline = started + +opts.seconds * 1000;
  while (Date.now() < deadline) { await sample('load'); await page.waitForTimeout(+opts.every * 1000); }

  // Touch: one-finger drags, two-finger pinches and twists through CDP touch events, at the canvas centre.
  let touch = null;
  if (+opts.touch > 0) {
    const box = await page.locator('#viewport canvas').boundingBox();
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    const send = (type, points) => cdp.send('Input.dispatchTouchEvent', {type, touchPoints: points.map(([x, y], id) => ({x, y, id}))});
    const scrollBefore = await page.evaluate(() => [scrollX, scrollY, visualViewport?.scale ?? 1]);
    const touchEnd = Date.now() + +opts.touch * 1000;
    let gestures = 0, nextSample = Date.now() + +opts.every * 1000;
    const poses = [];
    while (Date.now() < touchEnd) {
      const kind = gestures % 3;
      const before = await page.evaluate(() => window.__viewer.camera?.pose?.());
      if (kind === 0) {  // drag
        const dx = (gestures % 2 ? 1 : -1) * 120, dy = 60;
        await send('touchStart', [[cx, cy]]);
        for (let i = 1; i <= 12; i++) { await send('touchMove', [[cx + dx * i / 12, cy + dy * i / 12]]); await page.waitForTimeout(16); }
        await send('touchEnd', []);
      } else if (kind === 1) {  // pinch in or out
        // Alternately spread 60 → 100 px (zoom in) and pinch 100 → 60 px (zoom out): the same ratio both ways.
        const [from, to] = Math.floor(gestures / 3) % 2 ? [100, 60] : [60, 100];
        await send('touchStart', [[cx - from, cy], [cx + from, cy]]);
        for (let i = 1; i <= 12; i++) { const r = from + (to - from) * i / 12; await send('touchMove', [[cx - r, cy], [cx + r, cy]]); await page.waitForTimeout(16); }
        await send('touchEnd', []);
      } else {  // two-finger twist
        await send('touchStart', [[cx - 70, cy], [cx + 70, cy]]);
        for (let i = 1; i <= 12; i++) { const a = 0.5 * i / 12; await send('touchMove', [[cx - 70 * Math.cos(a), cy - 70 * Math.sin(a)], [cx + 70 * Math.cos(a), cy + 70 * Math.sin(a)]]); await page.waitForTimeout(16); }
        await send('touchEnd', []);
      }
      await page.waitForTimeout(400);
      const after = await page.evaluate(() => window.__viewer.camera?.pose?.());
      if (gestures < 6) poses.push({gesture: ['drag', 'pinch', 'twist'][kind], before, after});
      gestures++;
      if (Date.now() >= nextSample) { await sample('touch'); nextSample = Date.now() + +opts.every * 1000; }
    }
    const scrollAfter = await page.evaluate(() => [scrollX, scrollY, visualViewport?.scale ?? 1]);
    touch = {gestures, scrollBefore, scrollAfter, page_moved: scrollBefore.join() !== scrollAfter.join(), first: poses};
  }
  await sample('end');
  if (opts.shots) {
    mkdirSync(String(opts.shots), {recursive: true});
    writeFileSync(join(String(opts.shots), `mobile-${opts.profile}.png`), await page.screenshot());
  }
  const peak = key => Math.max(...samples.map(s => s[key] ?? 0));
  result = {url: opts.url, profile: opts.profile, viewport: {width: +opts.width, height: +opts.height, dpr: +opts.dpr, mobile},
    launch: launchInfo, gpu: await gpuInfo(page), touch,
    peak: {js_heap_mb: peak('js_heap_mb'), gpu_estimate_mb: peak('gpu_estimate_mb'), renderer_textures: peak('renderer_textures'),
      renderer_geometries: peak('renderer_geometries'), tiles_loaded: peak('tiles_loaded')},
    last: samples.at(-1), samples, console: consoleMessages};
} finally {
  await instance.close();
}
if (opts.out) writeFileSync(String(opts.out), `${JSON.stringify(result, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({profile: result.profile, peak: result.peak, last: result.last, touch: result.touch && {gestures: result.touch.gestures, page_moved: result.touch.page_moved}}, null, 1)}\n`);
