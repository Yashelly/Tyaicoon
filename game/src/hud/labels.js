// Map labels for landmarks and streets (district names are base-layer.js'). A fixed pool of elements is
// reassigned to the labels that win a greedy decluttering; positions are written only while the camera moves (or
// the labels' data changed), as `transform` alone, and widths come from a canvas measurement made once per
// name, so a frame never asks the layout engine anything. Candidates are found through a grid, so the cost of a
// view follows the labels near the camera, not the size of the city (game/README.md).
import {Vector3} from 'three';

const CELL_M = 400;
const STREET_RANK = {motorway: 1, trunk: 1, primary: 1, secondary: 2, tertiary: 3, unclassified: 4, residential: 4,
  living_street: 4, pedestrian: 4};

// Which labels the camera distance (metres to the ground under the screen centre) allows. `radius` is how far
// from the target, in metres on the ground, candidates are looked up.
export function labelPolicy(distance) {
  // `landmarkRadius`: near the ground a name far behind the buildings in front would point at the wrong thing, so
  // landmark names are only considered about as far away as the camera is.
  if (distance < 90) return {landmarks: 6, onlyFeatured: false, streets: 12, maxStreetRank: 4, radius: distance * 3 + 120, landmarkRadius: distance * 1.2 + 60};
  if (distance < 350) return {landmarks: 8, onlyFeatured: false, streets: 14, maxStreetRank: 4, radius: distance * 2.6 + 120, landmarkRadius: distance + 80};
  if (distance < 800) return {landmarks: 10, onlyFeatured: false, streets: 9, maxStreetRank: 3, radius: distance * 2.4, landmarkRadius: distance * 1.6 + 80};
  if (distance < 1300) return {landmarks: 8, onlyFeatured: true, streets: 5, maxStreetRank: 2, radius: distance * 2.2, landmarkRadius: distance * 2.2};
  if (distance < 3200) return {landmarks: 7, onlyFeatured: true, streets: 0, maxStreetRank: 0, radius: distance * 2, landmarkRadius: distance * 2};
  if (distance < 5500) return {landmarks: 4, onlyFeatured: true, streets: 0, maxStreetRank: 0, radius: distance * 1.8, landmarkRadius: distance * 1.8};
  return {landmarks: 0, onlyFeatured: true, streets: 0, maxStreetRank: 0, radius: 0, landmarkRadius: 0};
}

const length = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

// One label anchor per named road per tile from road features ({properties: {kind: 'road', name, highway},
// geometry: LineString in lon/lat}): the longest piece of the name, at its midpoint, with the direction there.
// `project([lon, lat]) -> [x, z]`; `elevation(x, z)`. Footways, service roads and unnamed ways give nothing.
export function streetAnchors(features, project, elevation, prefix = '') {
  const best = new Map();
  for (const feature of features) {
    const properties = feature?.properties;
    if (properties?.kind !== 'road' || typeof properties.name !== 'string' || !properties.name.trim()) continue;
    const rank = STREET_RANK[properties.highway];
    if (!rank || feature.geometry?.type !== 'LineString' || feature.geometry.coordinates.length < 2) continue;
    const points = feature.geometry.coordinates.map(project);
    let total = 0;
    for (let i = 1; i < points.length; i++) total += length(points[i - 1], points[i]);
    if (total < 25) continue;
    const name = properties.name.trim();
    const known = best.get(name);
    if (!known || total > known.total) best.set(name, {points, total, rank, name});
  }
  const anchors = [];
  for (const {points, total, rank, name} of best.values()) {
    let walked = 0;
    const half = total / 2;
    for (let i = 1; i < points.length; i++) {
      const piece = length(points[i - 1], points[i]);
      if (walked + piece >= half && piece > 0) {
        const t = (half - walked) / piece;
        const x = points[i - 1][0] + (points[i][0] - points[i - 1][0]) * t;
        const z = points[i - 1][1] + (points[i][1] - points[i - 1][1]) * t;
        anchors.push({id: `${prefix}street:${name}`, text: name, kind: 'street', x, z, y: elevation(x, z) + 1.5,
          dx: (points[i][0] - points[i - 1][0]) / piece, dz: (points[i][1] - points[i - 1][1]) / piece,
          priority: 1.5 + rank * 0.7, rank});
        break;
      }
      walked += piece;
    }
  }
  return anchors;
}

// Greedy placement: candidates ({x, y, w, h, priority, id, group?}, in screen pixels, box centred on x, y) in priority
// order, each kept when its padded box meets no kept box and no reserved rectangle ({left, top, right, bottom}),
// until `cap`. Candidates of one `group` (a street's name, which the tiles repeat) are kept once per `groupGap`
// pixels: a street longer than that on the screen is named again, a short one only once. Returns the kept candidates.
export function declutter(candidates, {cap, pad = 6, reserved = [], width = Infinity, height = Infinity, groupGap = 0}) {
  const kept = [];
  for (const c of candidates) {
    if (kept.length >= cap) break;
    const left = c.x - c.w / 2 - pad, right = c.x + c.w / 2 + pad, top = c.y - c.h / 2 - pad, bottom = c.y + c.h / 2 + pad;
    if (left < 4 || top < 4 || right > width - 4 || bottom > height - 4) continue;
    let free = true;
    for (const r of reserved) if (left < r.right && right > r.left && top < r.bottom && bottom > r.top) { free = false; break; }
    if (free) for (const k of kept) {
      if (left < k.box[2] && right > k.box[0] && top < k.box[3] && bottom > k.box[1]) { free = false; break; }
      if (groupGap && c.group != null && k.group === c.group && Math.hypot(k.x - c.x, k.y - c.y) < groupGap) { free = false; break; }
    }
    if (!free) continue;
    kept.push({...c, box: [left, top, right, bottom]});
  }
  return kept;
}

class Grid {
  constructor() { this.cells = new Map(); }
  key(cx, cz) { return cx * 73856093 ^ cz * 19349663; }
  add(item) {
    const k = this.key(Math.floor(item.x / CELL_M), Math.floor(item.z / CELL_M));
    let cell = this.cells.get(k);
    if (!cell) this.cells.set(k, cell = new Set());
    cell.add(item);
  }
  remove(item) {
    const k = this.key(Math.floor(item.x / CELL_M), Math.floor(item.z / CELL_M));
    const cell = this.cells.get(k);
    if (cell) { cell.delete(item); if (!cell.size) this.cells.delete(k); }
  }
  near(x, z, radius, visit) {
    const x0 = Math.floor((x - radius) / CELL_M), x1 = Math.floor((x + radius) / CELL_M);
    const z0 = Math.floor((z - radius) / CELL_M), z1 = Math.floor((z + radius) / CELL_M);
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
      const cell = this.cells.get(this.key(cx, cz));
      if (cell) for (const item of cell) visit(item);
    }
  }
}

export function createLabelLayer({root, camera, canvas, size = 30, font = '600 11px sans-serif', fontLandmark = '600 13px serif',
  heightAt = () => 0}) {
  const pool = [];
  for (let i = 0; i < size; i++) {
    const element = document.createElement('div');
    element.className = 'map-label';
    element.dataset.on = '0';
    root.append(element);
    pool.push({element, id: null, freedAt: -Infinity});
  }
  const byId = new Map();
  const landmarks = new Grid(), streets = new Grid();
  const landmarkItems = new Map();
  const streetsByTile = new Map();
  const measure = document.createElement('canvas').getContext('2d');
  const widths = new Map();
  const textWidth = (text, kind) => {
    const key = `${kind}|${text}`;
    let width = widths.get(key);
    if (width == null) {
      measure.font = kind === 'street' ? font : fontLandmark;
      // Letter spacing and the marker dot of the CSS, in pixels.
      width = measure.measureText(text).width + text.length * (kind === 'street' ? 0.7 : 0.1) + (kind === 'street' ? 0 : 14);
      widths.set(key, width);
    }
    return width;
  };
  const point = new Vector3(), ahead = new Vector3();
  const previous = new Float64Array(20);
  let dirty = true, reserved = [], elevationVersion = 0, enabled = true;
  const stats = {frames: 0, skipped: 0, ms: 0, worst: 0, shown: 0, candidates: 0};

  const refreshHeight = item => {
    if (item.fixedY != null) { item.y = item.fixedY; return; }
    if (item.version === elevationVersion) return;
    item.version = elevationVersion;
    item.y = heightAt(item.x, item.z) + (item.lift ?? 1.5);
  };

  function assign(shown, now) {
    const keep = new Set(shown.map(c => c.id));
    for (const slot of pool) {
      if (slot.id != null && !keep.has(slot.id)) {
        slot.element.dataset.on = '0';
        byId.delete(slot.id);
        slot.id = null;
        slot.freedAt = now;
      }
    }
    for (const c of shown) {
      let slot = byId.get(c.id);
      if (!slot) {
        // A slot that faded out less than 220 ms ago is not reused, so a label does not change text mid-fade.
        slot = pool.find(s => s.id == null && now - s.freedAt > 220) ?? pool.find(s => s.id == null);
        if (!slot) continue;
        slot.id = c.id;
        byId.set(c.id, slot);
        slot.element.textContent = c.text;
        slot.element.dataset.kind = c.kind;
        slot.element.dataset.featured = c.featured ? '1' : '0';
      }
      slot.element.dataset.on = '1';
      slot.element.style.transform = c.kind === 'street'
        ? `translate3d(${c.x.toFixed(1)}px,${c.y.toFixed(1)}px,0) translate(-50%,-50%) rotate(${c.angle.toFixed(1)}deg)`
        : `translate3d(${c.x.toFixed(1)}px,${(c.y - 6).toFixed(1)}px,0) translate(-50%,-100%)`;
    }
  }

  function frame(distance, target, now = performance.now()) {
    if (!enabled) return;
    const e = camera.matrixWorld.elements;
    let same = !dirty;
    if (same) {
      for (let i = 0; i < 16; i++) if (e[i] !== previous[i]) { same = false; break; }
      if (same && (previous[16] !== camera.fov || previous[17] !== camera.aspect || previous[18] !== target.x || previous[19] !== target.z)) same = false;
    }
    if (same) { stats.skipped++; return; }
    const started = performance.now();
    for (let i = 0; i < 16; i++) previous[i] = e[i];
    previous[16] = camera.fov; previous[17] = camera.aspect; previous[18] = target.x; previous[19] = target.z;
    dirty = false;
    const policy = labelPolicy(distance);
    const width = canvas.clientWidth, height = canvas.clientHeight;
    const found = [];
    if (policy.radius > 0 && width > 0) {
      const consider = (item, wanted) => {
        if (item.kind === 'street' ? item.rank > policy.maxStreetRank : policy.onlyFeatured && !item.featured) return;
        if (Math.hypot(item.x - target.x, item.z - target.z) > (item.kind === 'street' ? policy.radius : policy.landmarkRadius)) return;
        refreshHeight(item);
        point.set(item.x, item.y, item.z).project(camera);
        if (point.z > 1 || Math.abs(point.x) > 1.05 || Math.abs(point.y) > 1.05) return;
        const sx = (point.x + 1) / 2 * width, sy = (1 - point.y) / 2 * height;
        const w = textWidth(item.text, item.kind);
        let h = item.kind === 'street' ? 14 : 20, angle = 0, cx = sx, cy = sy;
        if (item.kind === 'street') {
          ahead.set(item.x + item.dx * 12, item.y, item.z + item.dz * 12).project(camera);
          if (ahead.z > 1) return;
          angle = Math.atan2(-(ahead.y - point.y) * height, (ahead.x - point.x) * width) * 180 / Math.PI;
          if (angle > 90) angle -= 180; else if (angle < -90) angle += 180;
          if (Math.abs(angle) > 75) angle = 0;
          const radians = angle * Math.PI / 180;
          const boxW = Math.abs(w * Math.cos(radians)) + h * Math.abs(Math.sin(radians));
          const boxH = Math.abs(w * Math.sin(radians)) + h * Math.abs(Math.cos(radians));
          found.push({id: item.id, group: item.text, text: item.text, kind: 'street', x: sx, y: sy, w: boxW, h: boxH, angle, featured: false,
            priority: item.priority - (byId.has(item.id) ? 0.35 : 0), centre: Math.hypot(sx - width / 2, sy - height / 2)});
          return;
        }
        cy = sy - h / 2 - 6;
        found.push({id: item.id, text: item.text, kind: 'landmark', x: sx, y: sy, w, h, angle, featured: item.featured,
          priority: (item.featured ? 0 : 2) - (byId.has(item.id) ? 0.35 : 0), centre: Math.hypot(sx - width / 2, sy - height / 2),
          boxY: cy});
      };
      if (policy.landmarks) landmarks.near(target.x, target.z, policy.landmarkRadius, item => consider(item));
      if (policy.streets) streets.near(target.x, target.z, policy.radius, item => consider(item));
    }
    found.sort((a, b) => a.priority - b.priority || a.centre - b.centre);
    stats.candidates = found.length;
    const landmarkCandidates = found.filter(c => c.kind === 'landmark').map(c => ({...c, y: c.boxY ?? c.y}));
    const keptLandmarks = declutter(landmarkCandidates, {cap: policy.landmarks, reserved, width, height});
    // Streets avoid the landmark labels already kept.
    const taken = keptLandmarks.map(c => ({left: c.box[0], top: c.box[1], right: c.box[2], bottom: c.box[3]}));
    const keptStreets = declutter(found.filter(c => c.kind === 'street'), {cap: policy.streets, reserved: reserved.concat(taken), width, height,
      groupGap: Math.max(width, height) * 0.5});
    const anchorY = new Map(found.filter(c => c.kind === 'landmark').map(c => [c.id, c.y]));
    const shown = [...keptLandmarks.map(c => ({...c, y: anchorY.get(c.id)})), ...keptStreets];
    assign(shown, now);
    stats.shown = shown.length;
    const spent = performance.now() - started;
    stats.frames++;
    stats.ms += spent;
    stats.worst = Math.max(stats.worst, spent);
  }

  return {
    setLandmarks(items) {
      for (const set of landmarks.cells.values()) set.clear();
      landmarks.cells.clear();
      landmarkItems.clear();
      for (const item of items) {
        const entry = {...item, kind: 'landmark', version: -1, lift: item.lift ?? 14, source: 'estimate'};
        landmarks.add(entry);
        landmarkItems.set(item.id, entry);
      }
      dirty = true;
    },
    // A landmark's name anchored on its own building: the roof centre (x, z) at the height of its tallest part (y).
    anchorLandmark(id, {x, z, y, source = 'building', distance = 0, footprint = null}) {
      const item = landmarkItems.get(id);
      if (!item) return false;
      landmarks.remove(item);
      Object.assign(item, {x, z, fixedY: y, source, anchorDistance: distance, footprint});
      landmarks.add(item);
      dirty = true;
      return true;
    },
    landmark: id => landmarkItems.get(id) ?? null,
    setStreets(tile, anchors) {
      this.removeStreets(tile);
      const items = anchors.map(a => ({...a, version: -1, lift: 1.5}));
      for (const item of items) streets.add(item);
      streetsByTile.set(tile, items);
      dirty = true;
    },
    removeStreets(tile) {
      const items = streetsByTile.get(tile);
      if (!items) return;
      for (const item of items) streets.remove(item);
      streetsByTile.delete(tile);
      dirty = true;
    },
    // Terrain heights changed (tiles arrived): anchors take their heights again when next used.
    heightsChanged() { elevationVersion++; dirty = true; },
    // Rectangles of the interface the labels keep clear of; measured by the caller on layout changes only.
    reserve(rects) { reserved = rects; dirty = true; },
    invalidate() { widths.clear(); dirty = true; },
    setEnabled(on) {
      enabled = on;
      if (!on) { assign([], performance.now()); root.hidden = true; } else { root.hidden = false; dirty = true; }
    },
    frame,
    stats: () => ({...stats, averageMs: stats.frames ? stats.ms / stats.frames : 0, streetAnchors: streetsByTile.size}),
    resetStats: () => Object.assign(stats, {frames: 0, skipped: 0, ms: 0, worst: 0}),
  };
}
