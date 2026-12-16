// SPDX-License-Identifier: GPL-3.0-or-later
// Roof colour check: load the game view N times, and at the home view
// after the viewer is ready sample the screen points where a camera ray hits an upward-facing building face. A
// load fails when more than --max-black of those roof pixels are near-black (every channel under --black).
// Run it headed on a real GPU (--headed): the defect it guards against did not show in headless Chrome.
// Every load starts a new browser with a fresh profile, so shader programs compile cold each time (the defect
// appeared on cold loads); --warm reuses one browser for all loads instead.
// Usage: node game/scripts/check-roofs.mjs --url <preview url> [--loads 10] [--headed] [--warm] [--width 800 --height 600 --dpr 2]
//        [--out result.json] [--shots dir] [--wait 0] [--query base=0] [--time 14:05]
// The game opens at the city's live time, so the check pins the hour itself (default 14:05): roofs are near-black at night.
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {roofSamples} from './lib/roof-samples.mjs';
import {launch, parseArgs, withParams} from './lib/browser.mjs';

const opts = parseArgs(process.argv.slice(2), {width: '800', height: '600', dpr: '2', gpu: 'metal', browser: 'chrome',
  timeout: '300', loads: '10', black: '24', 'maxBlack': '0.05', wait: '0'});
if (!opts.url) throw new Error('--url is required');
const loads = [];
let shared = opts.warm ? await launch(opts) : null, launchInfo = shared?.launch;
const extra = {time: String(opts.time ?? '14:05'), ...(opts.query ? Object.fromEntries(new URLSearchParams(String(opts.query))) : {})};
try {
  for (let n = 1; n <= +opts.loads; n++) {
    const own = shared ? null : await launch(opts);
    const instance = shared?.instance ?? own.instance;
    launchInfo ??= own?.launch;
    const context = await instance.newContext({viewport: {width: +opts.width, height: +opts.height}, deviceScaleFactor: +opts.dpr});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const started = Date.now();
    await page.goto(withParams(opts.url, {survey: '0', ...extra}), {waitUntil: 'load'});
    await page.waitForFunction(() => window.__sceneReady && window.__viewer?.camera, null, {timeout: +opts.timeout * 1000, polling: 100});
    await page.evaluate(() => window.__sceneReady);
    const readyMs = Date.now() - started;
    if (+opts.wait) await page.waitForTimeout(+opts.wait * 1000);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const points = await page.evaluate(() => window.__viewer.camera.roofPoints(20));
    const png = await page.screenshot();
    const {black,share,blackLayers,allLayers} = roofSamples(png,points,+opts.width,+opts.black);
    const fabric = await page.evaluate(() => window.__viewer.camera.fabricState?.() ?? null);
    if (opts.shots) { mkdirSync(String(opts.shots), {recursive: true}); writeFileSync(join(String(opts.shots), `load-${n}.png`), png); }
    const pass = !errors.length && points.length >= 20 && share <= +opts.maxBlack;
    loads.push({load: n, pass, ready_ms: readyMs, roof_samples: points.length, black_share: +share.toFixed(3), black_layers: blackLayers, layers: allLayers, fabric, errors});
    process.stderr.write(`${pass ? 'PASS' : 'FAIL'} load ${n}: ${black}/${points.length} roof samples near-black, ready ${readyMs} ms\n`);
    await context.close();
    await own?.instance.close();
  }
} finally {
  await shared?.instance.close();
}
const result = {url: opts.url, query: opts.query ?? null, fresh_browser_per_load: !opts.warm, headed: Boolean(opts.headed), viewport: [+opts.width, +opts.height, +opts.dpr], browser: launchInfo,
  pass: loads.every(l => l.pass), loads};
if (opts.out) writeFileSync(String(opts.out), JSON.stringify(result, null, 2) + '\n');
process.stdout.write(JSON.stringify({pass: result.pass, failed: loads.filter(l => !l.pass).map(l => l.load)}) + '\n');
process.exitCode = result.pass ? 0 : 1;
