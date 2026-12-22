// Bakes the HLOD parents of a version 3 bundle (docs/MUNICIPAL.md): runs game/src/hlod-bake.js
// parentOutput, the same code the tile worker runs, in Node, and writes one hlod-l<level>-<c>-<r>-<key>.bin per
// parent of level --min-level (default 3) and up next to scene.json. During zoom the browser may also have
// to assemble dense L1 blocks. --l1-min-bytes adds just those blocks, based on uncompressed leaf bytes.
//
//   node game/scripts/bake-parents.mjs <bundle dir> [--workers N] [--min-level L] [--max-level L]
// For local previews --fast trades disk space for faster baking and decoding.
// --available-only skips parents with missing inputs without changing the tree.
// --write-manifest installs the generated hlod section into this bundle's scene.json.
//
// The key is a hash of the generator version (lib/generator-hash.mjs), the format, the parent's computeTile info
// and its leaves' render files (content-hashed names), so a file whose inputs and generator are unchanged is
// reused, not baked again. Baked files no longer referenced are deleted. Each file is the hlod-bake.js encoding
// (checked by decoding it again, encodeChecked), gzip-compressed here once (a server compressing a large parent
// on request takes seconds); the worker inflates it with DecompressionStream. Prints the manifest section {format, generator, encoding: "gzip",
// parents: {<node key>: {file, bytes, raw_bytes, sha256, inputs, bounds?}}} and run statistics as JSON on stdout;
// harness/scene_tiles.py writes it into scene.json as `hlod`.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {Worker, isMainThread, parentPort, workerData} from 'node:worker_threads';
import {fileURLToPath} from 'node:url';
import {buildQuadtree, parentInfo} from '../src/hlod.js';
import {tileInfo} from '../src/tile-build.js';
import {MeshoptEncoder} from 'meshoptimizer';
import {parentOutput, encodeBaked, decodeBaked, bakedHeader, firstDifference, BAKE_FORMAT} from '../src/hlod-bake.js';
import {readTile} from './lib/bundle-tiles.mjs';
import {generatorHash} from './lib/generator-hash.mjs';

const BAKED = /^hlod-l\d+-(-?\d+)-(-?\d+)-[0-9a-f]{16}\.bin$/;

// Set (parentInfo ground.leaves) as a sorted list, so the key does not depend on insertion order.
const canonical = value => JSON.stringify(value, (key, item) => item instanceof Set ? [...item].sort() : item);

export const MIN_BAKE_LEVEL = 3;

export function parentJobs(manifest, generator, {minLevel = MIN_BAKE_LEVEL, maxLevel = Infinity, fast = false, l1MinBytes} = {}) {
  if (l1MinBytes !== undefined && (!Number.isSafeInteger(l1MinBytes) || l1MinBytes < 1)) {
    throw new Error('--l1-min-bytes must be a positive safe integer');
  }
  const info = tileInfo(manifest);
  const jobs = [];
  for (const node of buildQuadtree(manifest.tiles ?? []).values()) {
    if (!node.level || node.level > maxLevel) continue;
    if (node.level < minLevel) {
      if (node.level !== 1 || l1MinBytes === undefined) continue;
      // Older bundles without size metadata keep the runtime path. Include
      // render files only, since props never enter the parent geometry.
      if (!node.leaves.every(tile => Number.isSafeInteger(tile.bytes) && tile.bytes >= 0) ||
          node.leaves.reduce((total, tile) => total + tile.bytes, 0) < l1MinBytes) continue;
    }
    const pinfo = parentInfo(info, node);
    const inputs = crypto.createHash('sha256')
      .update(fast ? 'local-raw-v1\n' : '')
      .update(`${generator}\n${BAKE_FORMAT}\n${node.key}\n${canonical(pinfo)}\n`)
      .update(node.leaves.map(entry => entry.file).join('\n'))
      .digest('hex').slice(0, 16);
    jobs.push({key: node.key, level: node.level, column: node.column, row: node.row, files: node.leaves.map(entry => entry.file),
      buildings: node.leaves.reduce((sum, entry) => sum + (entry.counts?.buildings ?? 0), 0),
      inputs, file: `hlod-l${node.level}-${node.column}-${node.row}-${inputs}.bin`});
  }
  return jobs;
}

// The baked mesh is parent-local. Publish its box in city metres so the
// viewer can select the same level before loading the mesh.
function parentEntry(job, data, rawBytes, result) {
  const entry = {file: job.file, bytes: data.length, raw_bytes: rawBytes,
    sha256: crypto.createHash('sha256').update(data).digest('hex'), inputs: job.inputs};
  if (result.bounds) {
    const [x, z] = result.frame.offset;
    const [x0, y0, z0, x1, y1, z1] = result.bounds;
    const bounds = [x0 + x, y0, z0 + z, x1 + x, y1, z1 + z];
    if (bounds.every(Number.isFinite) && x0 <= x1 && y0 <= y1 && z0 <= z1) entry.bounds = bounds;
  }
  return entry;
}

// Backfill older manifests from the cached header without decoding any
// geometry. A missing or invalid file goes through the normal bake.
function reuseEntry(dir, job, previous, generator) {
  const file = path.join(dir, job.file);
  if (!fs.existsSync(file)) return null;
  const data = fs.readFileSync(file);
  if (previous?.file === job.file && previous.bytes != null && previous.bytes !== data.length) return null;
  try {
    const raw = zlib.gunzipSync(data);
    const {header} = bakedHeader(raw);
    if (header.format !== BAKE_FORMAT || header.generator !== generator || header.key !== job.inputs) return null;
    const entry = parentEntry(job, data, raw.length, header.value.result);
    if (previous?.file === job.file && previous.sha256 && previous.sha256 !== entry.sha256) return null;
    return entry;
  } catch {
    return null;
  }
}

const gzipSize = bytes => zlib.gzipSync(bytes, {level: 6}).length;

// Encodes with every codec (each array keeps the one with the smallest gzip size), decodes the result and compares
// it with the output bit for bit. Should a codec ever not reproduce an array, the parent is written in the plain
// form (no geometry step, raw and run-length arrays only), which is checked the same way.
async function encodeChecked(value, generator, key, fast) {
  const forms = fast ? [{geometry: false, codecs: []}] :
    [{encoder: MeshoptEncoder, measure: gzipSize}, {geometry: false, codecs: ['runs']}];
  for (const [i, form] of forms.entries()) {
    const bytes = encodeBaked(value, {generator, key, ...form});
    const difference = firstDifference(value, (await decodeBaked(bytes, {generator, key})).value);
    if (difference === null) return {bytes, plain: i > 0};
    console.error(`bake-parents: ${key} ${i ? 'plain' : 'coded'} form differs at ${difference}`);
  }
  throw new Error(`${key}: no form decodes to the parent output`);
}

async function bakeOne(dir, job, manifest, generator, fast) {
  const children = job.files.map(name => readTile(dir, manifest.__leaves.get(name)));
  const info = parentInfo(tileInfo(manifest), {level: job.level, leaves: job.files.map((file, i) => manifest.__leaves.get(file))});
  const started = performance.now();
  const output = parentOutput(children, job, info);
  const {bytes, plain} = await encodeChecked({result: output.result, slim: output.slim, parcels: output.parcels}, generator, job.inputs, fast);
  const temp = path.join(dir, `.${job.file}.${process.pid}.tmp`);
  const data = zlib.gzipSync(bytes, {level: fast ? 1 : 6});
  fs.writeFileSync(temp, data);
  fs.renameSync(temp, path.join(dir, job.file));
  return {ms: performance.now() - started, timings: output.timings, entry: parentEntry(job, data, bytes.length, output.result), plain};
}

function loadManifest(dir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'scene.json'), 'utf8'));
  manifest.__leaves = new Map((manifest.tiles ?? []).map(entry => [entry.file, entry]));
  return manifest;
}

if (!isMainThread) {
  const {dir, generator, fast} = workerData;
  const manifest = loadManifest(dir);
  if (!fast) await MeshoptEncoder.ready;
  parentPort.on('message', async job => {
    try {
      parentPort.postMessage({key: job.key, ...await bakeOne(dir, job, manifest, generator, fast)});
    } catch (error) {
      parentPort.postMessage({key: job.key, error: error?.stack ?? String(error)});
    }
  });
} else if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const dir = path.resolve(args.find(arg => !arg.startsWith('--')) ?? '');
  const option = name => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : null;
  };
  if (!fs.existsSync(path.join(dir, 'scene.json'))) {
    console.error(`bake-parents: no scene.json in ${dir}`);
    process.exit(2);
  }
  const started = performance.now();
  const generator = generatorHash();
  const manifest = loadManifest(dir);
  const minLevel = Number(option('--min-level') ?? MIN_BAKE_LEVEL);
  if (!Number.isInteger(minLevel) || minLevel < 1) {
    console.error(`bake-parents: --min-level must be a positive integer, got ${option('--min-level')}`);
    process.exit(2);
  }
  const fast = args.includes('--fast'), availableOnly = args.includes('--available-only');
  const maxLevel = args.includes('--max-level') ? Number(option('--max-level')) : Infinity;
  if (args.includes('--max-level') && (!Number.isInteger(maxLevel) || maxLevel < minLevel)) {
    throw new Error('--max-level must be an integer at least as large as --min-level');
  }
  const l1MinBytes = args.includes('--l1-min-bytes') ? Number(option('--l1-min-bytes')) : undefined;
  const planned = parentJobs(manifest, generator, {minLevel, maxLevel, fast, l1MinBytes});
  const jobs = availableOnly ? planned.filter(job => job.files.every(file => fs.existsSync(path.join(dir, manifest.__leaves.get(file).pack?.file[0] ?? file)))) : planned;
  const install = args.includes('--write-manifest');
  if (install && !jobs.length) throw new Error('No matching parents. Leaving scene.json unchanged.');
  const reused = {}, todo = [];
  for (const job of jobs) {
    const entry = reuseEntry(dir, job, manifest.hlod?.parents?.[job.key], generator);
    if (entry) reused[job.key] = entry;
    else todo.push(job);
  }
  todo.sort((a, b) => b.buildings - a.buildings);
  const workers = Number(option('--workers') ?? Math.min(6, Math.max(1, os.cpus().length - 2)));
  if (!Number.isInteger(workers) || workers < 1) throw new Error('--workers must be a positive integer');
  const count = Math.min(todo.length, workers);
  const baked = {};
  if (todo.length) {
    await new Promise((resolve, reject) => {
      let next = 0, running = 0;
      const pool = Array.from({length: count}, () => new Worker(fileURLToPath(import.meta.url), {workerData: {dir, generator, fast}}));
      const feed = worker => {
        if (next >= todo.length) {
          worker.terminate();
          if (!running) resolve();
          return;
        }
        running++;
        worker.postMessage(todo[next++]);
      };
      for (const worker of pool) {
        worker.on('message', message => {
          running--;
          if (message.error) {
            for (const other of pool) other.terminate();
            reject(new Error(`${message.key}: ${message.error}`));
            return;
          }
          baked[message.key] = message;
          feed(worker);
        });
        worker.on('error', reject);
        feed(worker);
      }
    });
  }
  const keep = new Set(jobs.map(job => job.file));
  const removed = [];
  // A partial preview must not remove other levels or production files.
  for (const name of install || fast || availableOnly || maxLevel !== Infinity ? [] : fs.readdirSync(dir)) {
    if (BAKED.test(name) && !keep.has(name)) {
      fs.unlinkSync(path.join(dir, name));
      removed.push(name);
    }
  }
  const parents = {};
  for (const job of jobs.sort((a, b) => a.level - b.level || a.column - b.column || a.row - b.row)) {
    parents[job.key] = baked[job.key]?.entry ?? reused[job.key];
  }
  const hlod = {format: BAKE_FORMAT, generator, encoding: 'gzip', min_level: minLevel, parents};
  if (l1MinBytes !== undefined && minLevel > 1) hlod.l1_min_bytes = l1MinBytes;
  if (install) {
    const file = path.join(dir, 'scene.json');
    const preview = JSON.parse(fs.readFileSync(file, 'utf8'));
    preview.hlod = hlod;
    const temp = path.join(dir, `.scene.${process.pid}.tmp`);
    fs.writeFileSync(temp, JSON.stringify(preview) + '\n');
    fs.renameSync(temp, file);
  }
  process.stdout.write(JSON.stringify({
    hlod,
    stats: {parents: jobs.length, baked: Object.keys(baked).length, reused: jobs.length - Object.keys(baked).length,
      skipped: planned.length - jobs.length, plain: Object.values(baked).filter(message => message.plain).length,
      removed: removed.length, workers: todo.length ? count : 0, seconds: (performance.now() - started) / 1000,
      slowest: Object.values(baked).sort((a, b) => b.ms - a.ms).slice(0, 3).map(({key, ms}) => [key, Math.round(ms)])},
  }) + '\n');
}
