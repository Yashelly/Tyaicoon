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
