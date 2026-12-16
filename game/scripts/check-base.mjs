// SPDX-License-Identifier: GPL-3.0-or-later
// Check of the L0 base layer in the game view.
//   - First recognizable frame: the time from navigation to the first frame of the base layer (the loading note
//     moves to the corner) and to the full viewer (window.__sceneReady), with a screenshot of each.
//   - Never blank ground: from the home view, real mouse drags in eight directions until the camera target stops
//     at the bounds; after every drag the share of pixels in the lower 60 % of the canvas that have the bare
//     background colour must stay under --blank (default 2 %).
// Usage: node game/scripts/check-base.mjs --url <preview url> [--out result.json] [--shots dir] [--width 1440 --height 900]
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {PNG} from 'pngjs';
import {gpuInfo, launch, parseArgs, watchConsole, withParams} from './lib/browser.mjs';

const opts = parseArgs(process.argv.slice(2), {width: '1440', height: '900', gpu: 'metal', browser: 'chrome', timeout: '300', blank: '0.02'});
if (!opts.url) throw new Error('--url is required');
const checks = [];
const record = (name, pass, detail) => { checks.push({name, pass, ...detail}); process.stderr.write(`${pass ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(detail)}\n`); };
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));

// Share of pixels in the lower part of the image that are the bare background colour (within 3 per channel).
function blankShare(png, colour, from = 0.4) {
  const image = PNG.sync.read(png);
  let blank = 0, total = 0;
  for (let y = Math.floor(image.height * from); y < image.height; y += 2) {
    for (let x = 0; x < image.width; x += 2) {
      const i = (y * image.width + x) * 4;
      total++;
      if (Math.abs(image.data[i] - colour[0]) <= 3 && Math.abs(image.data[i + 1] - colour[1]) <= 3 && Math.abs(image.data[i + 2] - colour[2]) <= 3) blank++;
    }
  }
  return blank / total;
}

const {instance, launch: launchInfo} = await launch(opts);
let result;
try {
  const context = await instance.newContext({viewport: {width: +opts.width, height: +opts.height}});
  const page = await context.newPage();
  const consoleMessages = watchConsole(page);
  await page.addInitScript(() => { localStorage.setItem('control-goals-v1', '["move","zoom","select"]'); sessionStorage.setItem('entry-hint-seen', '1'); });
  const shot = async name => {
    const png = await page.locator('#viewport canvas').screenshot({caret: 'hide'});
    if (opts.shots) { mkdirSync(String(opts.shots), {recursive: true}); writeFileSync(join(String(opts.shots), `${name}.png`), png); }
    return png;
  };
  const started = Date.now();
  await page.goto(withParams(opts.url, {survey: '0'}), {waitUntil: 'commit'});
  let earlyMs = null;
  try {
    await page.waitForSelector('.status-corner', {timeout: +opts.timeout * 1000, state: 'attached'});
    earlyMs = Date.now() - started;
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    await shot('00-first-base-frame');
  } catch { /* the viewer may have been ready before the base: no early frame */ }
  await page.waitForFunction(() => window.__sceneReady && window.__viewer?.camera, null, {timeout: +opts.timeout * 1000, polling: 100});
  await page.evaluate(() => window.__sceneReady);
  const readyMs = Date.now() - started;
  const tilesBusy = await page.evaluate(() => window.__viewer.camera.base());
  await page.evaluate(() => window.__viewer.camera.settle());
  await shot('01-home');
  record('first base frame before the detailed tiles finish', earlyMs != null && earlyMs < readyMs,
    {first_base_frame_ms: earlyMs, viewer_ready_ms: readyMs, base: tilesBusy});

  const rect = await page.evaluate(() => window.__viewer.camera.rect());
  const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
  const pose = () => page.evaluate(() => window.__viewer.camera.pose());
  const directions = [['north', 0, 1], ['north-east', -1, 1], ['east', -1, 0], ['south-east', -1, -1], ['south', 0, -1],
    ['south-west', 1, -1], ['west', 1, 0], ['north-west', 1, 1]];
  for (const [name, dx, dy] of directions) {
    await page.evaluate(() => window.__viewer.camera.home());
    await page.evaluate(() => window.__viewer.camera.idle());
    let worst = 0, drags = 0, last = null, still = 0;
    const colour = hex(await page.evaluate(() => window.__viewer.camera.hazeColor()));
    while (drags < 80 && still < 2) {
      // Screen drags: content follows the cursor, so dragging right moves the camera west, and so on.
      await page.mouse.move(cx - dx * 160, cy - dy * 110);
      await page.mouse.down();
      for (let i = 1; i <= 8; i++) await page.mouse.move(cx - dx * 160 + dx * 40 * i, cy - dy * 110 + dy * 27.5 * i);
      await page.mouse.up();
      await page.evaluate(() => window.__viewer.camera.idle());
      drags++;
      const now = await pose();
      const moved = last ? Math.hypot(now.target.x - last.target.x, now.target.z - last.target.z) : Infinity;
      still = moved < 5 ? still + 1 : 0;
      last = now;
      if (drags % 4 === 0 || still) worst = Math.max(worst, blankShare(await shot(`02-${name}-${drags}`), colour));
    }
    await page.evaluate(() => window.__viewer.camera.settle());
    const end = await shot(`03-${name}-at-bounds`);
    worst = Math.max(worst, blankShare(end, colour));
    const at = await pose();
    record(`drag ${name} to the bounds without blank ground`, worst <= +opts.blank,
      {drags, worst_blank_share: +worst.toFixed(4), target: [Math.round(at.target.x), Math.round(at.target.z)]});
  }
  result = {url: page.url(), browser: launchInfo, gpu: await gpuInfo(page), pass: checks.every(c => c.pass), checks,
    console: consoleMessages.filter(m => !m.startsWith('warning'))};
  await context.close();
} finally {
  await instance.close();
}
if (opts.out) writeFileSync(String(opts.out), JSON.stringify(result, null, 2) + '\n');
process.stdout.write(JSON.stringify({pass: result.pass, failed: result.checks.filter(c => !c.pass).map(c => c.name)}) + '\n');
process.exitCode = result.pass ? 0 : 1;
