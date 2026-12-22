// SPDX-License-Identifier: GPL-3.0-or-later
// The record of a leaf's render file, whichever area options wrote it (harness/tile_files.py is the same in Python). Every
// reader of tile files goes through parseTile: the workers, the main thread and the Node scripts. No three.js here.
import {blockAt, presentBlocks} from './terrain-blocks.js';
import {decodeTile, isBinaryTile} from './tile-binary.js';

const decoder = new TextDecoder();

// A trimmed tile (harness/tile_trim.py) leaves out blocks of samples far from everything it draws. An absent sample repeats
// the one to its west (in the first column the one to the north), and `present` says which are there: a parent, whose other
// leaves may ask for a height there, takes it from their windows (geometry.js mosaicSampler).
function fillTerrain(terrain) {
  const {blocks: runs, ...window} = terrain, {rows, columns, elevations: values} = terrain;
  const present = presentBlocks(terrain, runs), elevations = new Array(rows * columns);
  let read = 0;
  for (let row = 0, i = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++, i++) {
      elevations[i] = blockAt(present, row, column) ? values[read++] : column ? elevations[i - 1] : row ? elevations[i - columns] : 0;
    }
  }
  if (read !== values.length) throw new Error('Bad terrain blocks');
  return {...window, elevations, present};
}

// `data`: an ArrayBuffer, a typed array, or the text of a JSON file.
export function parseTile(data) {
  if (typeof data !== 'string') {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (isBinaryTile(bytes)) return decodeTile(bytes);
  }
  const tile = JSON.parse(typeof data === 'string' ? data : decoder.decode(data));
  if (tile?.terrain?.blocks) tile.terrain = fillTerrain(tile.terrain);
  return tile;
}
