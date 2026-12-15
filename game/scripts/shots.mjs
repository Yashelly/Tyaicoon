// Capture one PNG per camera preset (?shots=1) at a fixed canvas size, for each requested DPR.
// Writes <out>/<area>/<dpr>x/<preset>.png and <out>/<area>/<dpr>x/presets.json (labels, kinds, sha256).
// Usually called by `./city municipal shots <area> --out <dir>`, which starts the preview server.
// Usage: node game/scripts/shots.mjs --url <preview url> --area <id> --out <dir> [--dprs 1,2]
//        [--width 1024 --height 800] [--gpu metal|default|swiftshader] [--browser chrome|headless-shell|<path>]
//        [--keep-ui] [--only id1,id2] [--query time=22:00] [--initial]
// --initial also captures the opening view as the page shows it at scene-ready, before any preset is applied
// (initial.png); with --query survey=0 that is the game's default start view.
import {createHash} from 'node:crypto';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {canvasInfo, gpuInfo, launch, parseArgs, watchConsole, withParams} from './lib/browser.mjs';

const opts = parseArgs(process.argv.slice(2), {width: '1024', height: '768', dprs: '1,2', gpu: 'metal',
  browser: 'chrome', timeout: '300'});
for (const key of ['url', 'area', 'out']) if (!opts[key]) throw new Error(`--${key} is required`);
const fileName = id => String(id).replace(/[^A-Za-z0-9._-]+/g, '_') + '.png';
const only = opts.only ? new Set(String(opts.only).split(',')) : null;

// Hide the HTML overlays on top of the map so only the WebGL output is compared.
const HIDE_UI = '#map > :not(#viewport), .map-top, .map-bottom, .status { visibility: hidden !important; }';

const {instance, launch: launchInfo} = await launch(opts);
const runs = [];
try {
  for (const dpr of String(opts.dprs).split(',').map(Number)) {
    const context = await instance.newContext({viewport: {width: +opts.width, height: +opts.height},
      deviceScaleFactor: dpr, reducedMotion: 'reduce'});
    const page = await context.newPage();
    const consoleMessages = watchConsole(page);
    const extra = opts.query ? Object.fromEntries(new URLSearchParams(String(opts.query))) : {};
    await page.goto(withParams(opts.url, {...extra, shots: '1'}), {waitUntil: 'load'});
    await page.waitForFunction(() => window.__sceneReady && window.__viewer, null,
      {timeout: +opts.timeout * 1000, polling: 250});
    await page.evaluate(() => window.__sceneReady);
    if (!opts.keepUi) await page.addStyleTag({content: HIDE_UI});
    const presets = (await page.evaluate(() => window.__viewer.presets()))
      .filter(preset => !only || only.has(preset.id));
    const dir = join(opts.out, opts.area, `${dpr}x`);
    mkdirSync(dir, {recursive: true});
    const canvas = page.locator('#viewport canvas');
    const entries = [];
    if (opts.initial) {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const png = await canvas.screenshot({animations: 'disabled', caret: 'hide', scale: 'device'});
      writeFileSync(join(dir, 'initial.png'), png);
      const mode = await page.evaluate(() => window.__viewer.camera?.mode ?? null);
      entries.push({id: 'initial', label: `Opening view (${mode} mode)`, kind: 'initial', mode, file: 'initial.png', bytes: png.length,
        sha256: createHash('sha256').update(png).digest('hex')});
      process.stderr.write(`${opts.area} ${dpr}x initial (${mode})\n`);
    }
    for (const preset of presets) {
      await page.evaluate(id => window.__viewer.show(id), preset.id);
      // One more presented frame so the compositor has the new canvas contents.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const png = await canvas.screenshot({animations: 'disabled', caret: 'hide', scale: 'device'});
      const file = fileName(preset.id);
      writeFileSync(join(dir, file), png);
      entries.push({...preset, file, bytes: png.length, sha256: createHash('sha256').update(png).digest('hex')});
      process.stderr.write(`${opts.area} ${dpr}x ${preset.id}\n`);
    }
    const info = {area: opts.area, dpr, url: page.url(), browser: launchInfo, gpu: await gpuInfo(page),
      viewport: {css_width: +opts.width, css_height: +opts.height, ...(await canvasInfo(page))},
      ui_hidden: !opts.keepUi, console: consoleMessages, presets: entries};
    writeFileSync(join(dir, 'presets.json'), JSON.stringify(info, null, 2) + '\n');
    runs.push({dpr, dir, count: entries.length, gpu: info.gpu.renderer});
    await context.close();
  }
} finally {
  await instance.close();
}
process.stdout.write(JSON.stringify(runs) + '\n');
