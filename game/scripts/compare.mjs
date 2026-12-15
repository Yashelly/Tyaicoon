// Compare two screenshot trees made by shots.mjs (matching relative paths of *.png).
// Writes a summary JSON and a diff image of the worst image; exits 1 when any image fails or is missing.
// Usage: node game/scripts/compare.mjs --ref <dir> --new <dir> --summary <file.json> [--diff <file.png>]
//        [--tolerance 2] [--max-share 0.001]
import {mkdirSync, readFileSync, readdirSync, statSync, writeFileSync} from 'node:fs';
import {dirname, join, relative, resolve} from 'node:path';
import {PNG} from 'pngjs';
import {MAX_SHARE, TOLERANCE, diffImages} from './lib/shot-diff.mjs';
import {parseArgs} from './lib/browser.mjs';

const opts = parseArgs(process.argv.slice(2), {tolerance: String(TOLERANCE), maxShare: String(MAX_SHARE)});
for (const key of ['ref', 'new', 'summary']) if (!opts[key]) throw new Error(`--${key} is required`);

function pngs(root) {
  const found = [];
  (function walk(dir) {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith('.png')) found.push(relative(root, path));
    }
  })(root);
  return found.sort();
}

const refRoot = resolve(opts.ref), newRoot = resolve(opts.new);
const refFiles = pngs(refRoot), newFiles = new Set(pngs(newRoot));
const tolerance = +opts.tolerance, maxShare = +opts.maxShare;
const images = [];
let worst = null;
for (const file of refFiles) {
  if (!newFiles.has(file)) { images.push({file, missing: true, pass: false}); continue; }
  newFiles.delete(file);
  const a = PNG.sync.read(readFileSync(join(refRoot, file)));
  const b = PNG.sync.read(readFileSync(join(newRoot, file)));
  const {diff, ...stats} = diffImages(a, b, {tolerance, maxShare});
  images.push({file, ...stats});
  if (!worst || stats.share > worst.share) worst = {file, share: stats.share};
}
for (const file of newFiles) images.push({file, unexpected: true, pass: false});

let diffPath = null;
if (worst && opts.diff) {
  const a = PNG.sync.read(readFileSync(join(refRoot, worst.file)));
  const b = PNG.sync.read(readFileSync(join(newRoot, worst.file)));
  const {diff} = diffImages(a, b, {tolerance, maxShare, diffImage: true});
  if (diff) {
    const png = new PNG({width: diff.width, height: diff.height});
    png.data = Buffer.from(diff.data);
    mkdirSync(dirname(resolve(opts.diff)), {recursive: true});
    writeFileSync(opts.diff, PNG.sync.write(png));
    diffPath = opts.diff;
  }
}
const compared = images.filter(image => image.share !== undefined);
const summary = {
  reference: opts.ref, candidate: opts.new, tolerance_per_channel: tolerance, max_differing_share: maxShare,
  images_compared: compared.length,
  images_failed: images.filter(image => !image.pass).length,
  missing: images.filter(image => image.missing).map(image => image.file),
  unexpected: images.filter(image => image.unexpected).map(image => image.file),
  max_share: compared.reduce((m, image) => Math.max(m, image.share), 0),
  max_channel_delta: compared.reduce((m, image) => Math.max(m, image.max_channel_delta), 0),
  identical_images: compared.filter(image => image.differing_pixels === 0 && image.max_channel_delta === 0).length,
  worst: worst && {...worst, diff_image: diffPath},
  pass: images.length > 0 && images.every(image => image.pass),
  images,
};
mkdirSync(dirname(resolve(opts.summary)), {recursive: true});
writeFileSync(opts.summary, JSON.stringify(summary, null, 2) + '\n');
const {images: _, ...brief} = summary;
process.stdout.write(JSON.stringify(brief, null, 2) + '\n');
process.exitCode = summary.pass ? 0 : 1;
