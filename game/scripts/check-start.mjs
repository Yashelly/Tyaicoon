// SPDX-License-Identifier: GPL-3.0-or-later
// Start smoke check: opens the built game headless for each flag combination and fails on any page error, or when
// the viewer is not up within --timeout seconds. Written after a hand merge left the combined game failing at start
//
//   npm --prefix game run build
//   ./city preview <tiled bundle> --port 8820   (with .venv/bin on PATH)
//     [--combos "default;night=1;..."] [--timeout 120] [--out start.json]
//
// Prints one JSON line per combination ({combo, ok, ms, errors}) and a summary. Exit code 1 if any combination
// fails. The default combinations cover the default view, the old night, a night hour, every flag of the
// integration branch, Survey mode and the desktop profile. `details` is the default view, then a click on the building
// nearest the centre at the first featured landmark and Enter: the details must open with at least one fact line,
// with no ?facts= in the URL (the scene's facts pointer, harness/city_facts.py).
import {writeFileSync} from 'node:fs';
import {launch, parseArgs} from './lib/browser.mjs';

const COMBOS = ['default', 'details', 'night=1', 'time=23:00', 'time=08:30', 'massing=1&haze=2&arrive=1', 'ground=1', 'farTraffic=1',
  'massing=1&intro=2', 'survey=1', 'profile=high'];
const args = parseArgs(process.argv.slice(2), {timeout: '120'});
if (!args.url) { console.error('--url is required'); process.exit(2); }
const combos = args.combos ? String(args.combos).split(';') : COMBOS;
// The details of the building nearest the view centre at the first featured landmark: {ok, title, lines} or {ok: false, why}.
async function openDetails(page) {
  await page.waitForFunction(() => window.__viewer?.camera?.hud?.places?.length, null, {timeout: 30000}).catch(() => {});
  const place = await page.evaluate(() => { const p = window.__viewer.camera.hud?.places ?? []; return (p.find(q => q.featured && Number.isFinite(q.lon)) ?? p.find(q => Number.isFinite(q.lon))) ?? null; });
  if (!place) return {ok: false, why: 'no place in the HUD'};
  await page.evaluate(({lon, lat}) => {
    const c = window.__viewer.camera, [x, z] = c.projectLonLat(lon, lat);
    c.flyTo({target: {x, z, y: c.elevation(x, z)}, distance: 110, polar: 1.0, azimuth: 0.35}, {instant: true});
  }, place);
  await page.evaluate(() => window.__viewer.camera.settle());
  await page.waitForTimeout(1500);
  const point = await page.evaluate(() => {
    const c = window.__viewer.camera, r = c.rect(), hits = [];
    for (let y = 60; y < r.height - 110; y += 18) for (let x = 24; x < r.width - 40; x += 18) {
      const p = c.pickProbe(x, y);
      if (p && !p.ground && p.type === 'building') hits.push([r.left + x, r.top + y, Math.hypot(x - r.width / 2, y - r.height / 2)]);
    }
    hits.sort((a, b) => a[2] - b[2]);
    return hits[0] ?? null;
  });
  if (!point) return {ok: false, why: `no building under the view at ${place.id}`};
  await page.mouse.click(point[0], point[1]);
  await page.waitForFunction(() => window.__viewer.camera.selected()?.name?.on === 'true', null, {timeout: 8000}).catch(() => {});
  await page.waitForFunction(() => window.__viewer.camera.details()?.model, null, {timeout: 10000}).catch(() => {});
  await page.keyboard.press('Enter');
  await page.waitForTimeout(800);
  await page.waitForFunction(() => (window.__viewer.camera.details()?.model?.sources?.length ?? 0) > 0, null, {timeout: 10000}).catch(() => {});
  const d = await page.evaluate(() => { const d = window.__viewer.camera.details(), m = d?.model;
    return {open: d?.open, title: m?.title ?? null, lines: (m?.lines?.length ?? 0) + (m?.place?.length ?? 0) + (m?.city ? 1 : 0), sources: m?.sources?.length ?? 0,
      keys: m ? Object.keys(m).filter(k => Array.isArray(m[k]) ? m[k].length : m[k]) : []}; });
  if (!d.open) return {ok: false, why: `details did not open at ${place.id}`};
  if (d.lines < 1 || d.sources < 1) return {ok: false, why: `no fact line with a source for "${d.title}" at ${place.id} (${d.keys.join(', ')})`};
  return {ok: true, place: place.id, ...d};
}

const {instance} = await launch();
const rows = [];
for (const combo of combos) {
  const context = await instance.newContext({viewport: {width: 420, height: 746}, deviceScaleFactor: 1.5, isMobile: true, hasTouch: true});
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
  page.on('console', message => { if (message.type() === 'error' && /Error|is not defined|before initialization/.test(message.text())) errors.push(`console: ${message.text().split('\n')[0]}`); });
  const extra = combo === 'default' || combo === 'details' ? '' : `&${combo}`;
  const profile = /profile=/.test(combo) || /survey=1/.test(combo) ? '' : '&profile=low';
  const survey = /survey=/.test(combo) ? '' : '&survey=0';
  const url = `${args.url}${String(args.url).includes('?') ? '&' : '?'}perf=1${survey}${profile}${extra}`;
  const started = Date.now();
  let ok = true, detail = null;
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.__viewer?.debug?.streaming?.manager || window.__viewer?.ready, null, {timeout: Number(args.timeout) * 1000});
    await page.waitForTimeout(5000);  // errors thrown by the first frames and the clock's first paint
    if (combo === 'details') {
      const facts = await openDetails(page);
      if (!facts.ok) errors.push(`details: ${facts.why}`);
      else detail = facts;
    }
  } catch (error) {
    ok = false;
    errors.push(`not up: ${error.message.split('\n')[0]}`);
  }
  if (errors.length) ok = false;
  const row = {combo, ok, ms: Date.now() - started, errors: errors.slice(0, 5), ...(detail ? {detail} : {})};
  rows.push(row);
  console.log(JSON.stringify(row));
  await context.close();
}
const failed = rows.filter(row => !row.ok).map(row => row.combo);
console.log(JSON.stringify({combos: rows.length, failed}));
if (args.out) writeFileSync(String(args.out), JSON.stringify(rows, null, 1) + '\n');
await Promise.race([instance.close(), new Promise(resolve => setTimeout(resolve, 5000))]);
process.exit(failed.length ? 1 : 0);
