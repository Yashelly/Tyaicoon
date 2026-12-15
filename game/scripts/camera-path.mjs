// Fly the game camera along a path and capture one PNG and the camera state per stop (game/README.md).
// Usually called by `./city municipal camera-path <area> --out <dir>`, which starts the preview server.
// Usage: node game/scripts/camera-path.mjs --url <preview url> --out <dir> [--path stops.json] [--dpr 1]
//        [--width 1440 --height 900] [--gpu metal|default|swiftshader] [--browser chrome|headless-shell|<path>]
//
// A stop: {"id": "name", "from": "home" | "bounds" | "current", "x": m, "z": m, "distance_m": m,
//          "distance_scale": k, "heading_deg": deg, "tilt_deg": deg}. All fields but id are optional; "from"
// starts from the home view (default), the whole bounds seen from above, or the previous stop.
// Without --path the default path is: home, whole bounds, home again, eye level at home.
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {canvasInfo, gpuInfo, launch, parseArgs, watchConsole, withParams} from './lib/browser.mjs';

const opts = parseArgs(process.argv.slice(2), {width: '1440', height: '900', dpr: '1', gpu: 'metal',
  browser: 'chrome', timeout: '300'});
for (const key of ['url', 'out']) if (!opts[key]) throw new Error(`--${key} is required`);

const DEFAULT_PATH = [
  {id: '01-home', from: 'home'},
  {id: '02-whole-bounds', from: 'bounds'},
  {id: '03-home-again', from: 'home'},
  {id: '04-eye-level', from: 'home', distance_m: 12, tilt_deg: 76},
];
const stops = opts.path ? JSON.parse(readFileSync(String(opts.path), 'utf8')) : DEFAULT_PATH;

const {instance, launch: launchInfo} = await launch(opts);
let result;
try {
  const context = await instance.newContext({viewport: {width: +opts.width, height: +opts.height}, deviceScaleFactor: +opts.dpr});
  const page = await context.newPage();
  const consoleMessages = watchConsole(page);
  const extra = opts.query ? Object.fromEntries(new URLSearchParams(String(opts.query))) : {};
  // The control goals would cover part of the first frames; mark them done for the capture.
  await page.addInitScript(() => { localStorage.setItem('control-goals-v1', '["move","zoom","select","select-transit","time"]'); sessionStorage.setItem('entry-hint-seen', '1'); });
  await page.goto(withParams(opts.url, {...extra, survey: '0'}), {waitUntil: 'load'});
  await page.waitForFunction(() => window.__sceneReady && window.__viewer?.camera, null, {timeout: +opts.timeout * 1000, polling: 250});
  await page.evaluate(() => window.__sceneReady);
  await page.evaluate(() => window.__viewer.camera.settle());
  const canvas = page.locator('#viewport canvas');
  const entries = [];
  for (const stop of stops) {
    const started = Date.now();
    const pose = await page.evaluate(async stop => {
      const cam = window.__viewer.camera, exp = cam.experience;
      const rad = Math.PI / 180;
      let base;
      if (stop.from === 'bounds') {
        const b = exp.bounds;
        base = {target: {x: (b.minX + b.maxX) / 2, y: 0, z: (b.minZ + b.maxZ) / 2}, distance: exp.maxDistance * 0.95, azimuth: 0, polar: 0};
      } else if (stop.from === 'current') base = cam.pose();
      else base = {...exp.home, target: {...exp.home.target, y: 0}};
      const x = stop.x ?? base.target.x, z = stop.z ?? base.target.z;
      const target = {x, y: stop.from === 'current' && stop.x == null && stop.z == null ? base.target.y : cam.elevation(x, z), z};
      const pose = {target, distance: stop.distance_m ?? base.distance * (stop.distance_scale ?? 1),
        azimuth: stop.heading_deg != null ? -stop.heading_deg * rad : base.azimuth,
        polar: stop.tilt_deg != null ? stop.tilt_deg * rad : base.polar};
      await cam.flyTo(pose);
      await cam.settle();
      return cam.pose();
    }, stop);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const png = await canvas.screenshot({caret: 'hide', scale: 'device'});
    const file = `${stop.id}.png`;
    writeFileSync(join(String(opts.out), file), png);
    entries.push({...stop, file, seconds: (Date.now() - started) / 1000, pose,
      haze: {near_m: pose.fogNear, far_m: pose.fogFar, near_over_distance: pose.fogNear / pose.distance}});
    process.stderr.write(`camera-path ${stop.id}\n`);
  }
  result = {url: page.url(), browser: launchInfo, gpu: await gpuInfo(page),
    viewport: {css_width: +opts.width, css_height: +opts.height, ...(await canvasInfo(page))},
    experience: await page.evaluate(() => window.__viewer.camera.experience), console: consoleMessages, stops: entries};
  await context.close();
} finally {
  await instance.close();
}
process.stdout.write(JSON.stringify(result) + '\n');
