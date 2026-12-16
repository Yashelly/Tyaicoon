// SPDX-License-Identifier: GPL-3.0-or-later
// Review one detailed-tile edge (or an interior fallback) per district.
// Usage: node game/scripts/check-district-ground.mjs --url <preview URL with ?scene=...>
//        --atlas <v2 scene.json> --out <directory> [--timeout 150] [--browser chrome] [--gpu metal]
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pointInRings} from '../src/hydrography.js';
import {launch, parseArgs, watchConsole, withParams} from './lib/browser.mjs';

const options = parseArgs(process.argv.slice(2), {timeout: '150', browser: 'chrome', gpu: 'metal'});
for (const name of ['url', 'atlas', 'out']) if (!options[name] || options[name] === true) throw new Error(`--${name} is required`);
const preview = new URL(options.url);
const scene = preview.searchParams.get('scene');
if (!scene) throw new Error('--url must contain the scene query parameter');
const atlas = JSON.parse(readFileSync(options.atlas, 'utf8'));
const response = await fetch(new URL(scene, preview));
if (!response.ok) throw new Error(`Scene request failed (${response.status})`);
const manifest = await response.json();
const imagery = manifest.base?.ground_imagery;
if (manifest.version !== 3 || !Array.isArray(manifest.tiles) || !Array.isArray(atlas.districts) || !imagery?.tiles) {
  throw new Error('Expected a v3 tile manifest with ground imagery and an atlas with districts');
}
const polygons = geometry => geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
const inside = (geometry, point) => polygons(geometry).some(rings => pointInRings(point[0], point[1], rings));

// Find an interior point without assuming that a district centroid lies inside a concave outline.
function representative(geometry, center) {
  if (inside(geometry, center)) return center;
  let best = null;
  for (const rings of polygons(geometry)) {
    const ys = rings[0].map(point => point[1]);
    const min = Math.min(...ys), max = Math.max(...ys);
    for (let row = 1; row < 100; row++) {
      const y = min + (max - min) * row / 100;
      const cuts = [];
      for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ax, ay] = ring[j], [bx, by] = ring[i];
        if ((ay > y) !== (by > y)) cuts.push(ax + (bx - ax) * (y - ay) / (by - ay));
      }
      cuts.sort((a, b) => a - b);
      for (let i = 1; i < cuts.length; i++) {
        const point = [(cuts[i - 1] + cuts[i]) / 2, y];
        const width = cuts[i] - cuts[i - 1];
        if (width > (best?.width ?? 0) && inside(geometry, point)) best = {point, width};
      }
    }
  }
  if (!best) throw new Error('Cannot find an interior point in district outline');
  return best.point;
}

const keys = new Set(manifest.tiles.map(tile => `${tile.column},${tile.row}`));
const metresLon = 111320 * Math.cos(manifest.origin[1] * Math.PI / 180);
const route = [...atlas.districts].sort((a, b) => a.name.localeCompare(b.name)).map(district => {
  const choices = [];
  for (const tile of manifest.tiles) {
    const [west, south, east, north] = tile.bbox;
    const {column, row} = tile;
    for (const [point, neighbour] of [
      [[west, (south + north) / 2], [column - 1, row]],
      [[east, (south + north) / 2], [column + 1, row]],
      [[(west + east) / 2, north], [column, row - 1]],
      [[(west + east) / 2, south], [column, row + 1]],
    ]) {
      if (!inside(district.outline, point)) continue;
      const dx = (point[0] - district.center[0]) * metresLon;
      const dz = (point[1] - district.center[1]) * 111132;
      choices.push({point, distance2: dx * dx + dz * dz, kind: keys.has(neighbour.join(',')) ? 'leaf/leaf' : 'leaf/base'});
    }
  }
  choices.sort((a, b) => a.distance2 - b.distance2);
  return {name: district.name, ...(choices[0] ?? {point: representative(district.outline, district.center), kind: 'base'})};
});

mkdirSync(options.out, {recursive: true});
const {instance, launch: browser} = await launch(options);
const report = {url: options.url, atlas: options.atlas, browser, districts: [], console: [], failedRequests: []};
try {
  const page = await instance.newPage({viewport: {width: 920, height: 620}});
  await page.addInitScript(() => localStorage.setItem('control-goals-v1', '["move","zoom","select"]'));
  report.console = watchConsole(page);
  page.on('requestfailed', request => report.failedRequests.push({url: request.url(), error: request.failure()?.errorText}));
  page.on('response', result => { if (!result.ok()) report.failedRequests.push({url: result.url(), status: result.status()}); });
  await page.goto(withParams(options.url, {survey: '0', perf: '1', time: '13:00'}), {waitUntil: 'load'});
  await page.waitForFunction(() => window.__viewer?.debug && window.__sceneReady, null, {timeout: Number(options.timeout) * 1000});
  await page.evaluate(() => window.__sceneReady);
  await page.addStyleTag({content: '#control-goals,#perf,#perf-hud,.perf-hud,body>pre[aria-hidden=true]{display:none!important}'});
  for (const [index, district] of route.entries()) {
    const entry = {...district};
    report.districts.push(entry);
    try {
      await page.evaluate(async ([lon, lat]) => {
        const {camera, debug: {streaming}} = window.__viewer;
        const [x, z] = streaming.model.project([lon, lat]);
        const position = () => ({x, y: streaming.model.elevation(x, z), z});
        for (let i = 0; i < 2; i++) {
          await camera.flyTo({target: position(), distance: 720, azimuth: -0.75, polar: 0.82}, {instant: true});
          await camera.settle();
        }
      }, district.point);
      await page.waitForFunction(({point, tiles}) => {
        const {camera, debug: {streaming}} = window.__viewer;
        const base = camera.base();
        if (!base?.localWindow || !Array.isArray(base.localImages)) return false;
        const [x, z] = streaming.model.project(point);
        const [cx, cz] = streaming.sceneFrame.center;
        const [x0, z0, x1, z1] = base.localWindow;
        if (Math.abs((x0 + x1) / 2 - x - cx) > (x1 - x0) / 8 + 1 ||
            Math.abs((z0 + z1) / 2 - z - cz) > (z1 - z0) / 8 + 1) return false;
        const expected = tiles.filter(({rect: [w, n, e, s]}) => w < x1 && e > x0 && n < z1 && s > z0)
          .map(tile => tile.file).sort();
        return JSON.stringify([...base.localImages].sort()) === JSON.stringify(expected);
      }, {point: district.point, tiles: imagery.tiles}, {timeout: Number(options.timeout) * 1000, polling: 100});
      entry.base = await page.evaluate(() => window.__viewer.camera.base());
      entry.expectedImages = imagery.tiles.filter(({rect: [w, n, e, s]}) => {
        const [x0, z0, x1, z1] = entry.base.localWindow;
        return w < x1 && e > x0 && n < z1 && s > z0;
      }).map(tile => tile.file).sort();
      entry.ready = true;
    } catch (error) {
      entry.ready = false;
      entry.error = String(error);
      entry.base = await page.evaluate(() => window.__viewer?.camera?.base?.() ?? null).catch(() => null);
      if (entry.base?.localWindow) {
        const [x0, z0, x1, z1] = entry.base.localWindow;
        entry.expectedImages = imagery.tiles.filter(({rect: [w, n, e, s]}) => w < x1 && e > x0 && n < z1 && s > z0)
          .map(tile => tile.file).sort();
      }
    }
    entry.screenshot = `${String(index + 1).padStart(2, '0')}-${district.name.replace(/[^\p{L}\p{N}]+/gu, '-')}.png`;
    await page.locator('#viewport canvas').screenshot({path: join(options.out, entry.screenshot)});
    console.log(`${district.name}: ${entry.ready ? 'ready' : 'FAILED'} (${district.kind})`);
  }
} finally {
  await instance.close();
  writeFileSync(join(options.out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
if (report.districts.some(district => !district.ready) || report.console.some(message => /^(error:|pageerror:)/.test(message)) || report.failedRequests.length) process.exitCode = 1;
