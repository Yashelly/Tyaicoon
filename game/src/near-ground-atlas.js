// Near-ground atlas pixels and class map decoding (docs/FIELDWORK.md): one RGBA8 texture array for the whole city, generated from seeded
// periodic noise. No three.js here, so that near-ground-atlas-worker.js can build it off the main thread.
export const srgbToLinear = c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
export const linearToSrgb = c => c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;

// Seeded periodic value noise on a size x size texture (wraps), fbm over octaves.
function makeNoise(seed) {
  let s = seed >>> 0;
  const rand = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  const tables = new Map();
  const lattice = period => {
    if (!tables.has(period)) tables.set(period, Float32Array.from({length: period * period}, rand));
    return tables.get(period);
  };
  const smooth = t => t * t * (3 - 2 * t);
  // Value noise with `period` lattice cells across [0, 1).
  function value(u, v, period) {
    period = Math.max(1, Math.round(period));
    const t = lattice(period);
    const x = u * period, y = v * period;
    const i = Math.floor(x), j = Math.floor(y);
    const fx = smooth(x - i), fy = smooth(y - j);
    const i0 = ((i % period) + period) % period, j0 = ((j % period) + period) % period;
    const i1 = (i0 + 1) % period, j1 = (j0 + 1) % period;
    const a = t[j0 * period + i0], b = t[j0 * period + i1], c = t[j1 * period + i0], d = t[j1 * period + i1];
    return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy;
  }
  function fbm(u, v, period, octaves = 4) {
    let sum = 0, amp = 0.5, norm = 0, p = period;
    for (let o = 0; o < octaves; o++) { sum += value(u, v, p) * amp; norm += amp; amp *= 0.5; p *= 2; }
    return sum / norm;
  }
  // Periodic jittered cells: distance to the nearest and second-nearest feature point (cell units), and its id.
  function cells(u, v, period, jitter = 0.85) {
    const t = lattice(period * 7 + 3), t2 = lattice(period * 7 + 4);
    const x = u * period, y = v * period, i = Math.floor(x), j = Math.floor(y);
    let d1 = 9, d2 = 9, id = 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const ci = (((i + di) % period) + period) % period, cj = (((j + dj) % period) + period) % period;
      const k = cj * period + ci;
      const px = i + di + 0.5 + (t[k] - 0.5) * jitter, py = j + dj + 0.5 + (t2[k] - 0.5) * jitter;
      const d = Math.hypot(x - px, y - py);
      if (d < d1) { d2 = d1; d1 = d; id = t[k]; } else if (d < d2) d2 = d;
    }
    return {d1, d2, id};
  }
  return {value, fbm, cells, rand};
}

// Height (0..1) and colour variation of one class at texture coordinate (u, v) in [0, 1). Returns [h, r, g, b] with
// rgb a multiplicative tint around 1 (normalised to the reference mean afterwards).
function layerSample(name, u, v, n, size) {
  const f = (p, o = 4) => n.fbm(u, v, p, o);
  switch (name) {
    case 'lawn': {
      const blades = n.value(u, v, size / 2) * 0.6 + n.value(u, v, size / 4) * 0.4;
      const clump = f(6, 3), clover = Math.max(0, f(10, 3) - 0.62) * 3;
      const dry = Math.max(0, f(4, 3) - 0.58) * 2.2;
      const g = 0.82 + blades * 0.36 + (clump - 0.5) * 0.25 - clover * 0.18;
      return [blades * 0.7 + clump * 0.3, g * (1 + dry * 0.35), g * (1 - dry * 0.05), g * (1 - dry * 0.25)];
    }
    case 'meadow': {
      const blades = n.value(u, v, size / 2) * 0.5 + n.value(u, v, size / 3) * 0.5;
      const tufts = n.cells(u, v, 14, 0.9), tuft = Math.max(0, 1 - tufts.d1 * 1.8);
      const dry = f(5, 3), flowers = n.value(u, v, size / 3) > 0.93 ? 1 : 0;
      const g = 0.75 + blades * 0.4 + tuft * 0.18;
      const warm = (dry - 0.45) * 0.6;
      return [blades * 0.5 + tuft * 0.5, g * (1 + warm + flowers * 0.5), g * (1 + warm * 0.4 + flowers * 0.4), g * (1 - warm * 0.4 + flowers * 0.3)];
    }
    case 'worn_grass_soil': {
      const soil = f(8, 4), grass = f(5, 3) > 0.56 ? (f(5, 3) - 0.56) * 4 : 0;
      const pebble = n.cells(u, v, 40, 0.9), stone = pebble.d1 < 0.18 && pebble.id > 0.7 ? 1 : 0;
      const g = Math.min(1, grass + n.value(u, v, size / 2) * grass * 0.5);
      const base = 0.85 + (soil - 0.5) * 0.4 + stone * 0.25;
      return [soil * 0.6 + g * 0.3 + stone * 0.4, base * (1 - g * 0.25), base * (1 + g * 0.18), base * (1 - g * 0.2 + stone * 0.15)];
    }
    case 'sand': {
      const ripple = Math.sin((u * 9 + f(3, 2) * 1.5) * Math.PI * 2) * 0.5 + 0.5;
      const grain = n.value(u, v, size / 2);
      const b = 0.92 + grain * 0.12 + ripple * 0.05 + (f(4, 3) - 0.5) * 0.12;
      return [ripple * 0.5 + grain * 0.5, b, b, b * 0.98];
    }
    case 'gravel':
    case 'railway_ballast': {
      const ballast = name === 'railway_ballast';
      const c = n.cells(u, v, ballast ? 26 : 34, 0.9), edge = c.d2 - c.d1;
      const stone = Math.min(1, edge * (ballast ? 3.5 : 4.5));
      const tone = 0.75 + c.id * 0.45 + (n.value(u, v, size / 2) - 0.5) * 0.1;
      const gap = stone < 0.25 ? 0.55 : 1;
      const rust = ballast ? (f(4, 3) - 0.5) * 0.25 : (c.id - 0.5) * 0.12;
      return [stone * 0.8 + c.id * 0.2, tone * gap * (1 + rust), tone * gap, tone * gap * (1 - rust)];
    }
    case 'asphalt_yard': {
      // A calm dark surface with faint wear: fine aggregate, soft tonal patches, a few faint hairline cracks.
      const agg = n.value(u, v, size / 2), speck = agg > 0.9 ? 0.12 : agg < 0.06 ? -0.06 : 0;
      const patch = f(3, 3), repair = patch > 0.7 ? -0.04 : 0;
      const crackField = n.cells(u, v, 2, 1), crack = (crackField.d2 - crackField.d1) < 0.012 && f(4, 2) > 0.7 ? -0.1 : 0;
      const wear = (f(2, 2) - 0.5) * 0.08;
      const b = 0.95 + (agg - 0.5) * 0.08 + speck + (patch - 0.5) * 0.07 + repair + crack + wear;
      return [agg * 0.25 + 0.5 + crack * 0.5, b, b, b * 1.01];
    }
    case 'concrete': {
      // Two by two slabs per repeat, joints and stains.
      const x = u * 2, y = v * 2, ex = Math.min(x % 1, 1 - x % 1), ey = Math.min(y % 1, 1 - y % 1);
      const joint = Math.min(ex, ey) < 0.006 ? -0.35 : 0;
      const slab = n.value(Math.floor(x) / 2 + 0.01, Math.floor(y) / 2 + 0.01, 2);
      const stain = (f(6, 4) - 0.5) * 0.22, pores = (n.value(u, v, size / 2) - 0.5) * 0.08;
      const b = 0.96 + (slab - 0.5) * 0.14 + stain + pores + joint;
      return [0.6 + joint + pores, b, b * 0.995, b * 0.98];
    }
    case 'paving':
    case 'setts': {
      // Running bond (paving 0.52 x 0.26 m, setts 0.18 x 0.12 m around the production spacing).
      const setts = name === 'setts';
      const cols = setts ? 8 : 4, rows = setts ? 12 : 8;
      let x = u * cols, y = v * rows;
      const row = Math.floor(y);
      x += (row % 2) * 0.5;
      const cx = Math.floor(x), fx = x - cx, fy = y - row;
      const e = Math.min(fx, 1 - fx) * (setts ? 1.6 : 2), g = Math.min(fy, 1 - fy);
      const gap = setts ? 0.09 : 0.035;
      const joint = Math.min(e, g) < gap ? 1 : 0;
      const id = n.value(((cx % cols) + 0.5) / cols, (row + 0.5) / rows, Math.max(cols, rows));
      const dome = setts ? Math.sqrt(Math.max(0, Math.min(e, g) / 0.5)) : 1;
      const tone = 0.88 + (id - 0.5) * (setts ? 0.4 : 0.22) + (n.value(u, v, size / 2) - 0.5) * 0.08;
      const b = joint ? 0.55 : tone;
      const warm = setts ? (id - 0.5) * 0.12 : (id - 0.5) * 0.05;
      return [joint ? 0 : 0.5 + dome * 0.5, b * (1 + warm), b, b * (1 - warm)];
    }
    case 'forest_floor': {
      const litter = n.value(u, v, size / 3), moss = f(6, 4), needles = n.value(u, v, size / 2);
      const m = Math.max(0, moss - 0.5) * 2.2;
      const b = 0.8 + litter * 0.3 + (needles - 0.5) * 0.15;
      return [litter * 0.5 + moss * 0.5, b * (1 + 0.15 - m * 0.3), b * (1 + m * 0.35), b * (1 - m * 0.1)];
    }
    case 'garden': {
      // Beds 0.8 m apart: soil rows and planted rows, with weeds.
      const y = v * 6 + (f(3, 2) - 0.5) * 0.3, inRow = Math.abs((y % 1) - 0.5) < 0.22;
      const leaves = n.value(u, v, size / 3), soil = f(10, 3);
      const plant = inRow && leaves > 0.35 ? 1 : 0;
      const b = 0.85 + (soil - 0.5) * 0.3;
      return [plant ? 0.6 + leaves * 0.4 : soil * 0.4, plant ? 0.8 : b * 1.25, plant ? 1.25 : b * 0.95, plant ? 0.75 : b * 0.8];
    }
    case 'water_edge': {
      const wet = f(4, 4), pebble = n.cells(u, v, 30, 0.9), stone = pebble.d1 < 0.22 && pebble.id > 0.55;
      const reed = n.value(u, v, size / 2) > 0.8 && f(3, 2) > 0.5;
      const b = 0.8 + wet * 0.35 + (stone ? 0.3 : 0);
      return [wet * 0.5 + (stone ? 0.4 : 0) + (reed ? 0.3 : 0), b * (reed ? 0.85 : 1), b * (reed ? 1.25 : 1), b * (reed ? 0.7 : 0.95)];
    }
    case 'rubber': {
      // Poured rubber granules: fine speckle, a few lighter granules.
      const g = n.value(u, v, size / 2), fleck = g > 0.85 ? 0.25 : g < 0.12 ? -0.12 : 0;
      const b = 0.95 + (g - 0.5) * 0.12 + fleck + (f(4, 3) - 0.5) * 0.08;
      return [0.5 + (g - 0.5) * 0.3, b, b, b];
    }
    case 'turf': {
      // Artificial turf: even fine fibres and faint mowing-like bands.
      const fibre = n.value(u, v, size / 2), band = Math.sin(u * Math.PI * 4) * 0.04;
      const b = 0.95 + (fibre - 0.5) * 0.12 + band;
      return [fibre * 0.5 + 0.25, b, b, b];
    }
    default:
      return [0.5, 1, 1, 1];
  }
}

// The city's near-ground atlas: albedo and slope (world x and z, 0.5 = flat) per class.
export function atlasPixels(classes, size = 256) {
  const LAYERS = classes.length;
  const albedo = new Uint8Array(size * size * 4 * LAYERS);
  const slope = new Uint8Array(size * size * 2 * LAYERS);
  const height = new Float32Array(size * size);
  const rgb = new Float32Array(size * size * 3);
  classes.forEach(({name, reference}, layer) => {
    const n = makeNoise(0x9e3779b9 ^ (layer * 7919));
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const [h, r, g, b] = layerSample(name, (x + 0.5) / size, (y + 0.5) / size, n, size);
      const k = y * size + x;
      height[k] = h;
      rgb[k * 3] = r; rgb[k * 3 + 1] = g; rgb[k * 3 + 2] = b;
    }
    // Scale each channel so the linear mean equals the reference colour.
    // The reference is an sRGB hex (not THREE.Color, which would already convert it to linear).
    const target = [1, 3, 5].map(i => srgbToLinear(parseInt(reference.slice(i, i + 2), 16) / 255));
    const mean = [0, 0, 0];
    for (let k = 0; k < size * size; k++) for (let c = 0; c < 3; c++) mean[c] += Math.max(0, rgb[k * 3 + c]);
    const scale = mean.map((m, c) => target[c] / Math.max(1e-6, m / (size * size)));
    const offset = layer * size * size;
    for (let k = 0; k < size * size; k++) {
      for (let c = 0; c < 3; c++) albedo[(offset + k) * 4 + c] = Math.round(255 * linearToSrgb(Math.min(1, Math.max(0, rgb[k * 3 + c]) * scale[c])));
      albedo[(offset + k) * 4 + 3] = 255;
    }
    // Slope from the height field (wrapping central differences); relief strength by class.
    const strength = {lawn: 1.2, meadow: 1.4, gravel: 2.4, railway_ballast: 2.6, setts: 2.4, paving: 1.6, worn_grass_soil: 1.4,
      forest_floor: 1.6, water_edge: 1.2, garden: 1.6, rubber: 0.5, turf: 0.8, asphalt_yard: 0.4, concrete: 0.8, sand: 0.8}[name] ?? 1;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const hx = height[y * size + (x + 1) % size] - height[y * size + (x + size - 1) % size];
      const hz = height[((y + 1) % size) * size + x] - height[((y + size - 1) % size) * size + x];
      const k = (offset + y * size + x) * 2;
      slope[k] = Math.round(127.5 + Math.max(-1, Math.min(1, -hx * strength)) * 127);
      slope[k + 1] = Math.round(127.5 + Math.max(-1, Math.min(1, -hz * strength)) * 127);
    }
  });
  // One RGBA8 array: layers 0..L-1 albedo (sRGB bytes, decoded in the shader), L..2L-1 slope (RG, B and A unused).
  // A single sampler keeps the tile ground material within 16 texture units.
  const data = new Uint8Array(size * size * 4 * LAYERS * 2);
  data.set(albedo);
  for (let i = 0; i < size * size * LAYERS; i++) {
    const k = (size * size * LAYERS + i) * 4;
    data[k] = slope[i * 2]; data[k + 1] = slope[i * 2 + 1]; data[k + 2] = 128; data[k + 3] = 255;
  }
  return data;
}

// Decode one class map file (format in harness/near_ground.py: header, then zlib payload).
export async function decodeClassMap(buffer) {
  const view = new DataView(buffer);
  const magic = String.fromCharCode(...new Uint8Array(buffer, 0, 4));
  if (magic !== 'NGC1' || view.getUint8(4) !== 1) throw new Error('Not a near-ground class map');
  const cell = view.getUint8(5), n = view.getUint16(6, true), tintN = view.getUint16(8, true), tintCell = view.getUint8(10);
  const x0 = view.getFloat32(12, true), z0 = view.getFloat32(16, true);
  const stream = new Blob([buffer.slice(20)]).stream().pipeThrough(new DecompressionStream('deflate'));
  const raw = new Uint8Array(await new Response(stream).arrayBuffer());
  // One RGBA8 texel per 2 m cell: R the class byte, GBA the tint bilinearly resampled from the 8 m grid to the cell
  // centre (the shader then blends tint over the same four texels it reads for the classes: no extra sampler).
  const texels = new Uint8Array(n * n * 4);
  const tint = raw.subarray(n * n);
  const ratio = cell / tintCell;
  for (let j = 0; j < n; j++) {
    const v = Math.min(tintN - 1, Math.max(0, (j + 0.5) * ratio - 0.5));
    const j0 = Math.min(tintN - 2, Math.floor(v)), fv = v - j0;
    for (let i = 0; i < n; i++) {
      const u = Math.min(tintN - 1, Math.max(0, (i + 0.5) * ratio - 0.5));
      const i0 = Math.min(tintN - 2, Math.floor(u)), fu = u - i0;
      const k = (j * n + i) * 4;
      texels[k] = raw[j * n + i];
      for (let c = 0; c < 3; c++) {
        const a = tint[(j0 * tintN + i0) * 3 + c], b = tint[(j0 * tintN + i0 + 1) * 3 + c];
        const d = tint[((j0 + 1) * tintN + i0) * 3 + c], e = tint[((j0 + 1) * tintN + i0 + 1) * 3 + c];
        texels[k + 1 + c] = Math.round((a + (b - a) * fu) * (1 - fv) + (d + (e - d) * fu) * fv);
      }
    }
  }
  return {cell, n, tintN, tintCell, x0, z0, texels};
}
