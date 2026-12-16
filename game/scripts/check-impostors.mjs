// SPDX-License-Identifier: GPL-3.0-or-later
// Renders each tree form as the mid crown, as the impostor and as the dithered 50/50 transition at the
// computed switch distance, saves magnified side-by-side PNGs and prints the per-form pixel difference.
//   node scripts/check-impostors.mjs [--output dir] [--gpu metal|swiftshader|default]
import {mkdir, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {PNG} from 'pngjs';
import {createServer} from 'vite';
import {gpuInfo, launch, parseArgs} from './lib/browser.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = parseArgs(process.argv.slice(2), {output: 'output/playwright/impostors', gpu: 'metal', zoom: '8'});
const output = resolve(args.output);
const zoom = Number(args.zoom);
await mkdir(output, {recursive: true});

const server = await createServer({root, logLevel: 'error', server: {host: '127.0.0.1', port: 0}});
await server.listen();
const base = server.resolvedUrls.local[0];
const {instance, launch: launchInfo} = await launch({gpu: args.gpu});
const errors = [];
const report = {launch: launchInfo, cases: []};
try {
  const page = await instance.newPage({viewport: {width: 1360, height: 840}, deviceScaleFactor: 1});
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const pageUrl = new URL('scripts/impostor-demo.html', base);
  if (args.query) pageUrl.search = args.query;
  await page.goto(pageUrl.href);
  await page.waitForFunction(() => window.__impostors?.ready || window.__impostorError, null, {timeout: 60000});
  report.gpu = await gpuInfo(page);
  Object.assign(report, await page.evaluate(() => ({bakeMs: window.__impostors.bakeMs, forms: window.__impostors.forms, layout: window.__impostors.layout})));
  for (const kind of ['albedo', 'normal']) {
    const url = await page.evaluate((k) => window.__impostors.atlasPNG(k), kind);
    await writeFile(join(output, `atlas-${kind}.png`), Buffer.from(url.split(',')[1], 'base64'));
  }
  const canvas = page.locator('canvas');
  async function shot(options) {
    const info = await page.evaluate((o) => window.__impostors.render(o), options);
    return {info, png: PNG.sync.read(await canvas.screenshot())};
  }
  for (const name of report.forms)
    for (const view of [
      {label: 'street', elevation: 2},
      {label: 'elevated', elevation: 30},
    ])
      for (const px of [24, 48]) {
        const bg = await shot({name, variant: 'none', px, elevation: view.elevation});
        const mid = await shot({name, variant: 'mid', px, elevation: view.elevation});
        const imp = await shot({name, variant: 'impostor', px, elevation: view.elevation});
        const dith = await shot({name, variant: 'dither', px, elevation: view.elevation});
        const rect = mid.info.rect;
        const metrics = {...compare(mid.png, imp.png, rect), ...crown(bg.png, mid.png, imp.png, mid.info.crownRect)};
        const dither = compare(mid.png, dith.png, rect);
        const file = `${name}-${view.label}-${px}px.png`;
        await writeFile(join(output, file), sideBySide([mid.png, imp.png, dith.png], rect, zoom, metrics.diffImage));
        delete metrics.diffImage;
        delete dither.diffImage;
        report.cases.push({form: name, view: view.label, crown_px: px, distance_m: +mid.info.distance.toFixed(1), crown_height_m: +mid.info.crownHeight.toFixed(2), file, mid_vs_impostor: metrics, mid_vs_dither: dither});
      }
  // Close-ups (impostor shown far closer than it will ever be) to inspect orientation and lighting.
  for (const name of report.forms) {
    const mid = await shot({name, variant: 'mid', px: 260, elevation: 12, azimuth: 20});
    const imp = await shot({name, variant: 'impostor', px: 260, elevation: 12, azimuth: 20});
    await writeFile(join(output, `${name}-closeup.png`), sideBySide([mid.png, imp.png], mid.info.rect, 1, null));
  }
} finally {
  await instance.close();
  await server.close();
}
report.errors = errors;
await writeFile(join(output, 'summary.json'), JSON.stringify(report, null, 2));
console.log(`bake ${report.bakeMs?.toFixed(0)} ms, atlas ${report.layout?.width}x${report.layout?.height}, gpu ${report.gpu?.renderer}`);
console.log('form       view      crown  dist_m  crop:meanAbs  >2/255  >24/255 | crown: cover mid/imp  luma mid/imp  meanAbs(crown px) | dither meanAbs');
for (const c of report.cases) {
  const m = c.mid_vs_impostor;
  console.log(
    [c.form.padEnd(10), c.view.padEnd(9), String(c.crown_px).padStart(4) + 'px', String(c.distance_m).padStart(7), m.mean_abs.toFixed(2).padStart(13), (m.share_gt2 * 100).toFixed(1).padStart(6) + '%', (m.share_gt24 * 100).toFixed(1).padStart(7) + '%', '|', `${m.crown_cover_mid}/${m.crown_cover_imp}`.padStart(19), `${m.crown_luma_mid.toFixed(1)}/${m.crown_luma_imp.toFixed(1)}`.padStart(13), m.crown_mean_abs.toFixed(1).padStart(18), '|', c.mid_vs_dither.mean_abs.toFixed(2).padStart(6)].join(' '),
  );
}
if (errors.length) console.log('page errors:', errors);
console.log('wrote', output);

function compare(a, b, [x0, y0, x1, y1]) {
  x0 = Math.max(0, x0);
  y0 = Math.max(0, y0);
  x1 = Math.min(a.width, x1);
  y1 = Math.min(a.height, y1);
  const bg = [a.data[0], a.data[1], a.data[2]]; // sky corner
  const bgGround = pixel(a, 2, a.height - 3);
  let sum = 0,
    gt2 = 0,
    gt24 = 0,
    n = 0;
  const tree = {a: [0, 0], b: [0, 0]};
  const diffImage = new PNG({width: x1 - x0, height: y1 - y0});
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const i = (y * a.width + x) * 4;
      let max = 0;
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(a.data[i + c] - b.data[i + c]);
        sum += d / 3;
        max = Math.max(max, d);
      }
      if (max > 2) gt2++;
      if (max > 24) gt24++;
      n++;
      const o = ((y - y0) * (x1 - x0) + (x - x0)) * 4;
      diffImage.data.set([Math.min(255, max * 4), 0, 0, 255], o);
      for (const [key, img] of [
        ['a', a],
        ['b', b],
      ]) {
        const p = [img.data[i], img.data[i + 1], img.data[i + 2]];
        if (far(p, bg) && far(p, bgGround)) {
          tree[key][0]++;
          tree[key][1] += 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2];
        }
      }
    }
  return {
    pixels: n,
    mean_abs: sum / n,
    share_gt2: gt2 / n,
    share_gt24: gt24 / n,
    tree_pixels_a: tree.a[0],
    tree_pixels_b: tree.b[0],
    tree_luma_a: tree.a[1] / Math.max(1, tree.a[0]),
    tree_luma_b: tree.b[1] / Math.max(1, tree.b[0]),
    diffImage,
  };
}
// Crown-only statistics: pixels that differ from the empty scene inside the projected crown box.
function crown(bg, a, b, [x0, y0, x1, y1]) {
  let ca = 0, cb = 0, la = 0, lb = 0, union = 0, diff = 0;
  const luma = (img, i) => 0.2126 * img.data[i] + 0.7152 * img.data[i + 1] + 0.0722 * img.data[i + 2];
  for (let y = Math.max(0, y0); y < Math.min(bg.height, y1); y++)
    for (let x = Math.max(0, x0); x < Math.min(bg.width, x1); x++) {
      const i = (y * bg.width + x) * 4;
      const ina = changed(bg, a, i), inb = changed(bg, b, i);
      if (ina) { ca++; la += luma(a, i); }
      if (inb) { cb++; lb += luma(b, i); }
      if (ina || inb) {
        union++;
        diff += (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2])) / 3;
      }
    }
  return {crown_cover_mid: ca, crown_cover_imp: cb, crown_luma_mid: la / Math.max(1, ca), crown_luma_imp: lb / Math.max(1, cb), crown_mean_abs: diff / Math.max(1, union)};
}
function changed(bg, img, i) {
  return Math.abs(bg.data[i] - img.data[i]) + Math.abs(bg.data[i + 1] - img.data[i + 1]) + Math.abs(bg.data[i + 2] - img.data[i + 2]) > 12;
}
function pixel(img, x, y) {
  const i = (y * img.width + x) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2]];
}
function far(p, q) {
  return Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]) > 18;
}
function sideBySide(images, [x0, y0, x1, y1], scale, diff) {
  x0 = Math.max(0, x0);
  y0 = Math.max(0, y0);
  x1 = Math.min(images[0].width, x1);
  y1 = Math.min(images[0].height, y1);
  const w = x1 - x0,
    h = y1 - y0,
    gap = 4;
  const panels = images.length + (diff ? 1 : 0);
  const out = new PNG({width: panels * w * scale + (panels - 1) * gap, height: h * scale});
  out.data.fill(255);
  const sources = [...images.map((img) => ({img, ox: x0, oy: y0})), ...(diff ? [{img: diff, ox: 0, oy: 0}] : [])];
  sources.forEach(({img, ox, oy}, k) => {
    for (let y = 0; y < h * scale; y++)
      for (let x = 0; x < w * scale; x++) {
        const sx = ox + Math.floor(x / scale),
          sy = oy + Math.floor(y / scale);
        const s = (sy * img.width + sx) * 4;
        const d = (y * out.width + k * (w * scale + gap) + x) * 4;
        out.data[d] = img.data[s];
        out.data[d + 1] = img.data[s + 1];
        out.data[d + 2] = img.data[s + 2];
        out.data[d + 3] = 255;
      }
  });
  return PNG.sync.write(out);
}
