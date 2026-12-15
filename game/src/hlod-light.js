// Light pools of an HLOD parent (docs/MUNICIPAL.md), painted in the worker. Leaves paint pools into the
// street-lighting lattice (1.25 texels per metre); over a parent square that lattice would take gigabytes, so
// a parent gets one field whose texel is about its drop size (at least the leaf texel, at most 2048 texels
// across). Each pool uses the same lamp model and weight as street-lighting.js lightField().paint, averaged
// over sub-samples at the leaf spacing inside every coarse texel, so the light a texel receives matches the
// mean of the leaf texels it covers (Class B: a box-filtered field, as a mip level would be).
import {lampParts} from './street-lighting.js';

const LEAF_TEXEL = 0.8;

export function coarseLightField(lamps, {project, elevation, rect: [x0, z0, x1, z1], texel}) {
  texel = Math.max(LEAF_TEXEL, texel, (x1 - x0) / 2048, (z1 - z0) / 2048);
  const nx = Math.max(1, Math.ceil((x1 - x0) / texel)), nz = Math.max(1, Math.ceil((z1 - z0) / texel));
  const sub = Math.min(8, Math.max(1, Math.ceil(texel / LEAF_TEXEL)));
  // A full 2048-square RGB accumulator would consume 48 MiB before
  // allocating the final texture. Bin each pool in lamp order and reuse
  // one strip, keeping the exact accumulation order at every texel.
  const rows = Math.min(64, nz);
  const bands = Array.from({length: Math.ceil(nz / rows)}, () => []);
  function enqueue(key, x, z, angle, long, short, rgb, strength) {
    const radius = Math.max(long, short);
    const first = Math.max(0, Math.floor((z - radius - z0) / texel));
    const last = Math.min(nz - 1, Math.floor((z + radius - z0) / texel));
    const pool = {x, z, angle, long, short, rgb, strength, first, last};
    for (let b = Math.floor(first / rows); b <= Math.floor(last / rows); b++) bands[b].push(pool);
  }
  function paint({x, z, angle, long, short, rgb, strength, first, last}, start) {
    const radius = Math.max(long, short), ax = Math.sin(angle), az = -Math.cos(angle);
    const i0 = Math.max(0, Math.floor((x - radius - x0) / texel)), i1 = Math.min(nx - 1, Math.floor((x + radius - x0) / texel));
    const j0 = Math.max(start, first), j1 = Math.min(start + rows - 1, last);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        let sum = 0;
        for (let v = 0; v < sub; v++) {
          const dz = z0 + (j + (v + 0.5) / sub) * texel - z;
          for (let u = 0; u < sub; u++) {
            const dx = x0 + (i + (u + 0.5) / sub) * texel - x;
            const r2 = ((dx * ax + dz * az) / long) ** 2 + ((dx * az - dz * ax) / short) ** 2;
            if (r2 < 1) sum += (strength * (1 - r2) ** 2) / (1 + 1.5 * r2);
          }
        }
        if (!sum) continue;
        const k = ((j - start) * nx + i) * 3, weight = sum / (sub * sub);
        for (let c = 0; c < 3; c++) light[k + c] += rgb[c] * weight;
      }
    }
  }
  for (const f of lamps) lampParts(f, {project, elevation, decks: []}, null, enqueue);
  const pixels = new Uint8Array(nx * nz * 4);
  const light = new Float32Array(nx * rows * 3);
  for (let b = 0; b < bands.length; b++) {
    if (!bands[b].length) continue;
    const start = b * rows;
    light.fill(0);
    for (const pool of bands[b]) paint(pool, start);
    const count = nx * Math.min(rows, nz - start);
    for (let t = 0; t < count; t++) {
      const offset = (start * nx + t) * 4;
      for (let c = 0; c < 3; c++) pixels[offset + c] = Math.min(255, Math.round(light[t * 3 + c] * 255));
    }
  }
  return {pixels, width: nx, height: nz, rect: [x0, z0, nx * texel, nz * texel]};
}
