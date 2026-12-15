// Generator version of baked HLOD parents (docs/MUNICIPAL.md): a hash of the source of every module the
// parent output is made by (game/src/hlod-bake.js and everything it imports, transitively) and of the three.js
// version. bake-parents.mjs writes it into each file and the manifest; vite.config.js compiles it into the
// viewer, which refuses a baked parent with another value and builds that parent at runtime instead. So an
// edit to any geometry module invalidates every baked parent, and nothing stale is ever shown.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const GAME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const ENTRY = path.join(GAME, 'src/hlod-bake.js');

// Static imports and re-exports with a relative specifier. Workers (new URL(...)) are not part of a generator.
const IMPORT = /(?:^|[\s;])(?:import|export)\s*(?:[^'"`;]*?\sfrom\s*)?['"](\.{1,2}\/[^'"]+)['"]/g;

export function moduleClosure(entry = ENTRY) {
  const files = new Set();
  const visit = file => {
    if (files.has(file)) return;
    files.add(file);
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(IMPORT)) visit(path.resolve(path.dirname(file), match[1]));
  };
  visit(entry);
  return [...files].sort();
}

export function generatorHash(entry = ENTRY) {
  const hash = crypto.createHash('sha256');
  const three = JSON.parse(fs.readFileSync(path.join(GAME, 'node_modules/three/package.json'), 'utf8')).version;
  hash.update(`three ${three}\n`);
  for (const file of moduleClosure(entry)) {
    const source = fs.readFileSync(file);
    hash.update(`${path.relative(GAME, file)} ${source.length}\n`);
    hash.update(source);
  }
  return hash.digest('hex').slice(0, 16);
}
