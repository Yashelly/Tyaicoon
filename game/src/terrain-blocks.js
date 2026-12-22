// SPDX-License-Identifier: GPL-3.0-or-later
// Which blocks of samples of a trimmed tile's terrain window (harness/tile_trim.py) its file has. No three.js here.
export const TERRAIN_BLOCK = 16;

// `runs`: absent and present blocks in turn, absent first, row by row. Returns {blocks (Uint8Array, 1 for a present block),
// across (blocks per row), size (samples per side)}.
export function presentBlocks({rows, columns}, runs) {
  const across = Math.ceil(columns / TERRAIN_BLOCK), blocks = new Uint8Array(across * Math.ceil(rows / TERRAIN_BLOCK));
  let at = 0;
  runs.forEach((run, i) => {
    if (!(Number.isInteger(run) && run >= 0 && at + run <= blocks.length)) throw new Error('Bad terrain blocks');
    if (i % 2) blocks.fill(1, at, at + run);
    at += run;
  });
  if (at !== blocks.length) throw new Error('Bad terrain blocks');
  return {blocks, across, size: TERRAIN_BLOCK};
}

export const blockAt = ({blocks, across, size}, row, column) => blocks[Math.floor(row / size) * across + Math.floor(column / size)] === 1;

// A trimmed tile (harness/tile_trim.py) leaves out blocks of samples far from everything it draws. An absent sample repeats
// the one to its west (in the first column the one to the north), and `present` says which are there: a parent, whose other
// leaves may ask for a height there, takes it from their windows (geometry.js mosaicSampler).
// Any other terrain comes back as it is. JSON tiles and the head of a binary one (tile-binary.js) both go through here.
export function expandTerrain(terrain) {
  if (!terrain.blocks) {
    if (terrain.absent) throw new Error('Bad terrain blocks');  // samples are missing and nothing says where
    return terrain;
  }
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
