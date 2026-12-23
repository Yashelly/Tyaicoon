import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';
import {parentJobs} from '../scripts/bake-parents.mjs';
import {encodeBaked, decodeBaked, firstDifference} from '../src/hlod-bake.js';

test('a local bake selects requested levels without changing the quadtree or reusing production files', () => {
  const tiles = Array.from({length: 24}, (_, column) => ({column, row: 0, file: column + '.json'}));
  const manifest = {tiles, tile_size_m: 500};
  const all = parentJobs(manifest, 'gen', {minLevel: 1});
  const options = {minLevel: 1, maxLevel: 2, fast: true};
  const preview = parentJobs(manifest, 'gen', options);
  assert.deepEqual(preview.map(j => j.key), all.filter(j => j.level <= 2).map(j => j.key));
  assert.ok(preview.length && preview.length < all.length);
  assert.ok(preview.every((j, i) => j.file !== all[i].file));
  assert.deepEqual(parentJobs(manifest, 'gen', options), preview);
  tiles[0].file = 'edited.json';
  assert.equal(parentJobs(manifest, 'gen', options).filter((j,i) => j.file !== preview[i].file).length, 2);
});

test('selective L1 baking adds whole blocks at the byte threshold without changing other levels or cache keys', () => {
  const tiles = Array.from({length: 24}, (_, column) => ({
    column, row: 0, file: column + '.json', bytes: 40, props_bytes: 3000,
  }));
  tiles[0].bytes = 60;
  tiles[2].bytes = 59;
  tiles[4].bytes = 120;
  delete tiles[5].bytes;
  tiles[6].bytes = 100;
  const manifest = {tiles, tile_size_m: 500};
  const all = parentJobs(manifest, 'gen', {minLevel: 1});
  const regular = parentJobs(manifest, 'gen');
  const selective = parentJobs(manifest, 'gen', {l1MinBytes: 100});
  assert.deepEqual(selective.filter(job => job.level !== 1), regular);
  assert.deepEqual(selective.filter(job => job.level === 1),
    all.filter(job => job.key === 'L1:0,0' || job.key === 'L1:3,0'));
  assert.deepEqual(parentJobs(manifest, 'gen', {minLevel: 1, l1MinBytes: 9999}), all);
  assert.deepEqual(parentJobs(manifest, 'gen', {minLevel: 2, maxLevel: 2, l1MinBytes: 100}),
    all.filter(job => job.level === 2 || job.key === 'L1:0,0' || job.key === 'L1:3,0'));
  for (const l1MinBytes of [0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => parentJobs(manifest, 'gen', {l1MinBytes}), /--l1-min-bytes/);
  }
});

test('local binary geometry is lossless and a different parent from the same generator is rejected', async () => {
  const data = {matrix: new Float64Array(1024).fill(Math.PI), pos: new Float32Array([0, -0, 1]),
    ids: new Map([['leaf', new Uint32Array([0, 1, 2])]]), extra: undefined};
  const input = {generator: 'gen', key: 'city-a'};
  const bytes = encodeBaked(data, {...input, geometry: false, codecs: []});
  const {value} = await decodeBaked(bytes, input);
  assert.equal(firstDifference(data, value), null);
  await assert.rejects(decodeBaked(bytes, {...input, key: 'city-b'}), /inputs do not match/);
  await assert.rejects(decodeBaked(bytes, {...input, generator: 'old'}), /does not match/);
  assert.equal(firstDifference(data, (await decodeBaked(bytes, {generator: 'gen'})).value), null);
});

test('a partial preview updates only the HLOD section, reuses verified files and repairs a corrupt copy', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tile-preview-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const tiles = Array.from({length: 6}, (_, column) => ({column, row: -2, file: column + '.json', bytes: 50}));
  const manifest = {version: 3, kind: 'city-tiles', origin: [0,0], bbox: [0,0,.006,.004], tile_size_m: 100, tiles};
  const scene = join(dir, 'scene.json');
  writeFileSync(scene, JSON.stringify(manifest));
  for (const tile of tiles.slice(2, 4)) {
    writeFileSync(join(dir, tile.file), JSON.stringify({...tile, version: 3, bbox: manifest.bbox, buildings: []}));
  }
  const script = fileURLToPath(new URL('../scripts/bake-parents.mjs', import.meta.url));
  const run = () => JSON.parse(execFileSync(process.execPath, [script, dir, '--fast', '--min-level', '1',
    '--max-level', '1', '--available-only', '--write-manifest'], {encoding: 'utf8'}));
  const {hlod, stats} = run();
  assert.equal(stats.baked, 1);
  assert.equal(stats.skipped, 2);
  assert.deepEqual(JSON.parse(readFileSync(scene)), {...manifest, hlod});
  const entry = hlod.parents['L1:1,-1'];
  // Only the northern row is present. The frame offset is (200, -200)
  // and the measured ground covers half the 200 m parent square.
  assert.deepEqual(entry.bounds, [200, 0, -200, 400, 0, -100]);
  const warm = run();
  assert.equal(warm.stats.reused, 1);
  assert.deepEqual(warm.hlod, hlod);
  const selective = JSON.parse(execFileSync(process.execPath, [script, dir, '--fast',
    '--l1-min-bytes', '100', '--available-only'], {encoding: 'utf8'}));
  assert.equal(selective.stats.reused, 1);
  assert.equal(selective.hlod.min_level, 3);
  assert.equal(selective.hlod.l1_min_bytes, 100);
  assert.deepEqual(selective.hlod.parents, hlod.parents);
  const old = JSON.parse(readFileSync(scene));
  delete old.hlod.parents['L1:1,-1'].bounds;
  writeFileSync(scene, JSON.stringify(old));
  const backfilled = run();
  assert.equal(backfilled.stats.reused, 1);
  assert.deepEqual(backfilled.hlod, hlod);
  writeFileSync(join(dir, entry.file), Buffer.alloc(entry.bytes));
  const repaired = run();
  assert.equal(repaired.stats.baked, 1);
  assert.deepEqual(repaired.hlod, hlod);
  // An older bundle may have files but no manifest entry or digest.
  // A different input's valid binary must never supply this parent's box.
  writeFileSync(scene, JSON.stringify(manifest));
  const other = {result: {frame: {offset: [0, 0]}, bounds: [0, 0, 0, 1, 1, 1]}};
  writeFileSync(join(dir, entry.file), gzipSync(encodeBaked(other, {generator: hlod.generator, key: 'other'})));
  const replaced = run();
  assert.equal(replaced.stats.baked, 1);
  assert.deepEqual(replaced.hlod, hlod);
});
