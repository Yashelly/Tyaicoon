// Paint the L0 base texture (game/README.md) on a 2D canvas context: a ground tint, land use, green
// areas, water, rivers, roads by class and rails. Pure drawing over the decoded file; used by base-worker.js and
// as a main-thread fallback. Colours repeat the surface swatches of terrain-palette.js (woodland, scrub, lawn,
// meadow) so the base reads as the same world as the tiles; that module pulls in three.js, which the worker does
// not need. Water is darker than the flat swatch, close to the lit river surface of hydrography.js.
const surface = {woodland: '#566d54', scrub: '#6b805c', lawn: '#789369', meadow: '#8c996c', water: '#4f6e72'};

export const basePalette = {
  ground: '#a7a796',
  landuse: {farm: '#b4b28c', residential: '#aaa59d', industrial: '#9e9c99', commercial: '#aea69d'},
  green: {forest: surface.woodland, scrub: surface.scrub, park: surface.lawn, grass: surface.meadow, cemetery: '#6f8467'},
  surfaces: {asphalt: '#505459', parking: '#686d70', concrete: '#a4a6a4', paving: '#abb0af',
    setts: '#77777a', gravel: '#aca499', earth: '#8a7869', sand: '#c5b9a2', turf: '#628771',
    rubber: '#996c62', pitch: '#789369'},
  water: surface.water,
  road: {major: '#e0d3b4', primary: '#d8cdb3', secondary: '#cfc8b6', tertiary: '#c6c2b6', local: '#bab7ae',
    service: '#b0aea7', track: '#a69c86', path: '#b8afa0'},
  casing: '#6e706f',
  rail: '#5b5a5c',
};

// At gameplay distance, use estimated surface colours for road classes. The far overview
// retains its lighter cartographic strokes for legibility.
export const localPalette = {...basePalette, water: '#4b584e',
  road: {major: '#54585c', primary: '#595d60', secondary: '#606467', tertiary: '#686b6d', local: '#777a79',
    service: '#878985', track: '#a1967f', path: '#b5ada0'},
  casing: '#989992',
};

// Draw order: minor classes first, so major roads stay on top.
const ROAD_ORDER = ['path', 'track', 'service', 'local', 'tertiary', 'secondary', 'primary', 'major'];
const MIN_PIXELS = 0.6;

function trace(ctx, flat, x0, z0, sx, sz) {
  let x = 0, z = 0;
  for (let i = 0; i < flat.length; i += 2) {
    x += flat[i];
    z += flat[i + 1];
    const px = (x + x0) * sx, pz = (z + z0) * sz;
    if (i === 0) ctx.moveTo(px, pz); else ctx.lineTo(px, pz);
  }
}

export function paintBase(ctx, base, size, palette = basePalette, view = base.rect, imagery = []) {
  const [x0, z0, x1, z1] = view;
  const sx = size / (x1 - x0), sz = size / (z1 - z0);
  const dx = base.rect[0] - x0, dz = base.rect[1] - z0;
  ctx.fillStyle = palette.ground;
  ctx.fillRect(0, 0, size, size);
  const polygons = (list, colour) => {
    for (const [cls, rings] of list ?? []) {
      const fill = colour(cls);
      if (!fill) continue;
      ctx.fillStyle = fill;
      ctx.beginPath();
      for (const ring of rings) { trace(ctx, ring, dx, dz, sx, sz); ctx.closePath(); }
      ctx.fill('evenodd');
    }
  };
  polygons(base.landuse, cls => palette.landuse[cls]);
  polygons(base.estimated_surfaces, cls => palette.surfaces?.[cls]);
  polygons(base.green, cls => palette.green[cls]);
  // Keep the map's land-use colours, with surveyed variations in canopy, fields and yards beneath the vectors.
  if (imagery.length) {
    ctx.save();
    ctx.globalAlpha = 0.72;
    for (const {rect: [west, north, east, south], image} of imagery) {
      const left = Math.round((west - x0) * sx), top = Math.round((north - z0) * sz);
      const right = Math.round((east - x0) * sx), bottom = Math.round((south - z0) * sz);
      ctx.drawImage(image, left, top, right - left, bottom - top);
    }
    ctx.restore();
  }
  polygons(base.surfaces, cls => palette.surfaces?.[cls]);
  polygons(base.water, () => palette.water);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const strokes = (lines, width, colour) => {
    if (!lines?.length) return;
    ctx.lineWidth = Math.max(MIN_PIXELS, width * sx);
    ctx.strokeStyle = colour;
    ctx.beginPath();
    for (const flat of lines) trace(ctx, flat, dx, dz, sx, sz);
    ctx.stroke();
  };
  for (const [cls, lines] of Object.entries(base.rivers ?? {})) strokes(lines, base.river_width_m?.[cls] ?? 4, palette.water);
  // Major roads get a darker casing so the network reads at a distance.
  for (const cls of ['tertiary', 'secondary', 'primary', 'major']) strokes(base.roads?.[cls], (base.road_width_m?.[cls] ?? 8) + 6, palette.casing);
  for (const cls of ROAD_ORDER) strokes(base.roads?.[cls], base.road_width_m?.[cls] ?? 5, palette.road[cls]);
  for (const [cls, lines] of Object.entries(base.rails ?? {})) strokes(lines, base.road_width_m?.[cls] ?? 3, palette.rail);
}

// Row-major decimetres above the datum, each row delta-encoded from its first value -> metres.
export function decodeHeights({heights, columns, rows}) {
  const out = new Float32Array(columns * rows);
  for (let r = 0; r < rows; r++) {
    let value = 0;
    for (let c = 0; c < columns; c++) {
      value += heights[r * columns + c];
      out[r * columns + c] = value / 10;
    }
  }
  return out;
}

export function sampleBaseHeight(terrain, heights, x, z) {
  const {columns, rows, step_m: step} = terrain;
  const u = x / step, v = z / step;
  if (u < 0 || v < 0 || u > columns - 1 || v > rows - 1) return null;
  const c = Math.min(Math.floor(u), columns - 2), r = Math.min(Math.floor(v), rows - 2);
  const fu = u - c, fv = v - r, k = r * columns + c;
  const a = heights[k], b = heights[k + 1], d = heights[k + columns], e = heights[k + columns + 1];
  return fu + fv <= 1 ? a + (b - a) * fu + (d - a) * fv : e + (d - e) * (1 - fu) + (b - e) * (1 - fv);
}
