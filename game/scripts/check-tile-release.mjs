// SPDX-License-Identifier: GPL-3.0-or-later
// Checks that a released tile can be collected. Walks the ?walk=soak autopilot, holds every
// tile group only through a WeakRef with a tag object, forces collections over CDP back at the home view, and
// compares the groups still alive with the tiles the manager holds. Any other survivor is a leak; for each survivor
// key the shortest retaining path from a GC root is printed from a heap snapshot.
//
//   node game/scripts/check-tile-release.mjs --url "<preview URL>" [--minutes 3] [--extra "&traffic=0"] [--snapshot out.heapsnapshot]
//
// Exit code 1 when a released tile survives.
import {launch} from './lib/browser.mjs';
import {createWriteStream} from 'node:fs';

const args = process.argv.slice(2);
const option = (name, fallback = null) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const url = option('--url');
const minutes = Number(option('--minutes', 3));
const extra = option('--extra', '');
const snapshotPath = option('--snapshot', null);
if (!url) { console.error('--url is required'); process.exit(2); }

const {instance: browser} = await launch();
const context = await browser.newContext({viewport: {width: 420, height: 746}, deviceScaleFactor: 3, isMobile: true, hasTouch: true});
const page = await context.newPage();
const cdp = await context.newCDPSession(page);
await page.goto(`${url}${url.includes('?') ? '&' : '?'}survey=0&perf=1&profile=low&walk=soak&walkMinutes=${minutes}${extra}`);
await page.waitForFunction(() => performance.getEntriesByName('scene-ready', 'mark').length, null, {timeout: 180000});
await page.evaluate(() => {
  class TileLeakProbe { constructor(key) { this.key = key; } }
  window.__tileRefs = [];
  const tag = record => {
    const group = record.result?.group;
    if (!group || group.userData.tileLeakProbe) return;
    group.userData.tileLeakProbe = new TileLeakProbe(record.key);
    window.__tileRefs.push({key: record.key, ref: new WeakRef(group)});
  };
  const streaming = window.__viewer.debug.streaming;
  for (const record of streaming.manager.loaded()) tag(record);
  streaming.onChange(event => { if (event.type === 'added') tag(event.record); });
});
await page.waitForFunction(() => window.__walk?.done, null, {timeout: (minutes + 4) * 60000, polling: 2000});
await page.waitForTimeout(5000);
await cdp.send('HeapProfiler.enable');
for (let i = 0; i < 4; i++) { await cdp.send('HeapProfiler.collectGarbage'); await page.waitForTimeout(500); }
const report = await page.evaluate(() => {
  const held = new Set(window.__viewer.debug.streaming.manager.loaded().map(record => record.result?.group).filter(Boolean));
  const alive = window.__tileRefs.map(entry => ({key: entry.key, group: entry.ref.deref()})).filter(entry => entry.group);
  const survivors = alive.filter(entry => !held.has(entry.group)).map(entry => entry.key);
  return {tagged: window.__tileRefs.length, alive: alive.length, held: held.size, survivors};
});
console.log(JSON.stringify(report));
if (report.survivors.length && snapshotPath) {
  const out = createWriteStream(snapshotPath);
  cdp.on('HeapProfiler.addHeapSnapshotChunk', ({chunk}) => out.write(chunk));
  await cdp.send('HeapProfiler.takeHeapSnapshot', {reportProgress: false});
  await new Promise(resolve => out.end(resolve));
  console.log(`snapshot: ${snapshotPath} (find TileLeakProbe nodes and their retainers)`);
}
await browser.close();
process.exit(report.survivors.length ? 1 : 0);
