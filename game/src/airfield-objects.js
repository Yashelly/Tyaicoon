// SPDX-License-Identifier: GPL-3.0-or-later
// The things that stand on an airfield (harness/airfield_objects.py, docs/SCENES.md `airfield_objects`): the control
// tower, windsocks, jet bridges, floodlight masts, the perimeter fence and the ground vehicles at the stands.
//
// The static objects of one tile are merged into ONE non-instanced buffer per tile (`mergeTile`): every part of every row
// of the tile, each vertex carrying its colour, its glow, its distance level and the centre of its object. A tile costs
// one draw call for the solid things and one for its fence, however many rows it has; the far set (towers, masts) is the
// same, a tile of its own. The things never move, so the buffer is built once, when a tile arrives (or the device
// budget changes what is kept). One shared vertex-colour material draws them all. No JS runs per object per frame: the
// level of detail and the distance cut-off are done in the vertex shader from the distance of each vertex's object centre
// to the camera:
//   - a ground vehicle is the full model within GSE_NEAR_M, a box of its footprint to GSE_FAR_M and nothing beyond (both
//     levels sit in the tile's buffer and the shader keeps one);
//   - the fence stops at FENCE_FAR_M, a windsock at SOCK_FAR_M; the tower, the masts and the jet bridges never.
// At night the cab windows, the obstruction light and the mast lamps glow (`night` from the city clock, setNight), and
// the masts also light the ground: the pools of their lamps, aimed at the apron, are handed to the street lighting of
// the tile they stand in (tile-lighting.js, `poolOnly` lamps), within `profile.airfieldMastPools`.
//
// A device draws at most `profile.airfieldObjects` instances (`?airfieldObjects=N` overrides, 0 turns the layer off).
// Tiers go in order of importance, the tower never dropped: tower, masts, jet bridges, windsocks, fence, the vehicles of
// the apron, the equipment of the stands. The first tier that does not fit is thinned evenly (every k-th row by id) and
// the tiers after it are dropped.
import * as THREE from 'three';
import {BRIDGE, CAB_REFERENCE_M, FAR_BOXES, FAR_BOX_TRIANGLES, KIND_BUDGET, PALETTE, PARTS, SOCK_LENGTH_M, buildPart} from './airfield-object-shapes.js';

export {KIND_BUDGET, PARTS};
export const GSE_NEAR_M = 300, GSE_FAR_M = 1500, FENCE_FAR_M = 4000, SOCK_FAR_M = 2500, NEVER_M = 1e9;
export const NIGHT_ON = [0.08, 0.7];
export const MAX_BUDGET = 20000;
export const DEFAULT_BUDGET = 3000;
// The tier of each kind, the first the last to go.
export const TIER = {
  tower: 0, mast: 1, jetbridge: 2, windsock: 3, fence: 4,
  firetruck: 5, followme: 5, deicer: 5, bowser: 5, bus: 5,
  stairs: 6, baggage: 6, beltloader: 6, gpu: 6,
};
export const TIER_COUNT = 7;
export const VEHICLE = {tug: [2.8, 1.5], cart: [3.0, 1.9]};            // length, width (harness/airfield_objects.py VEHICLES)
export const CART_GAP_M = 0.7;
export const POOL = {style: 'suspended', mountHeight: 18, kelvin: 3600};   // the light pool of a mast lamp bank, as a street lamp head

export const columnIndex = columns => {
  const index = Object.fromEntries(columns.map((name, i) => [name, i]));
  for (const name of ['id', 'lon', 'lat', 'kind', 'heading', 'p1', 'p2', 'p3']) {
    if (index[name] === undefined) throw new Error(`airfield_objects: no column ${name}`);
  }
  return index;
};

// Column-major 4x4 of an instance: translate(x, y, z) * Ry(-yaw) * Rx(pitch) * scale. `yaw` is a bearing in radians
// (0 north, clockwise seen from above); the part's front is -z, so a part of heading 0 faces north (-z) unturned.
export function composeMatrix(out, offset, x, y, z, yaw, pitch, sx, sy, sz) {
  const ct = Math.cos(yaw), st = -Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);   // Ry(theta), theta = -yaw
  const o = offset;
  out[o] = ct * sx; out[o + 1] = 0; out[o + 2] = -st * sx; out[o + 3] = 0;
  out[o + 4] = sp * st * sy; out[o + 5] = cp * sy; out[o + 6] = sp * ct * sy; out[o + 7] = 0;
  out[o + 8] = cp * st * sz; out[o + 9] = -sp * sz; out[o + 10] = cp * ct * sz; out[o + 11] = 0;
  out[o + 12] = x; out[o + 13] = y; out[o + 14] = z; out[o + 15] = 1;
  return out;
}

const rad = degrees => degrees * Math.PI / 180;
const forward = bearing => [Math.sin(bearing), -Math.cos(bearing)];       // (x, z) of a heading in the scene frame (z points south)

// The instances of one row. `ground(x, z)` is the terrain height in scene coordinates. An instance: {part, m (16
// floats), far (a key of FAR_BOXES or null), glow}. Pure: the test of the placement maths.
export function expandRow(kind, row, c, project, ground) {
  const [x, z] = project([row[c.lon], row[c.lat]]);
  const bearing = rad(row[c.heading] ?? 0), [fx, fz] = forward(bearing);
  const p1 = row[c.p1], p2 = row[c.p2], p3 = row[c.p3];
  const out = [];
  const put = (part, px, py, pz, yaw = bearing, pitch = 0, sx = 1, sy = 1, sz = 1, far = null) => {
    out.push({part, m: composeMatrix(new Float32Array(16), 0, px, py, pz, yaw, pitch, sx, sy, sz), far, x: px, y: py, z: pz, yaw});
  };
  // The ground under a vehicle: the highest of its centre and the two ends, so wheels are never in the ground.
  const under = (px, pz, length) => Math.max(ground(px, pz), ground(px + fx * length / 2, pz + fz * length / 2), ground(px - fx * length / 2, pz - fz * length / 2));
  const vehicle = (part, px, pz, length = FAR_BOXES[part].size[2], yaw = bearing) => {
    const [bx, by, bz] = FAR_BOXES[part].size;
    put(part, px, under(px, pz, length), pz, yaw, 0, 1, 1, 1, {key: part, size: [bx, by, bz]});
  };
  switch (kind) {
    case 'tower': {
      const g = ground(x, z), height = p1, diameter = p2, cab = p3 / CAB_REFERENCE_M;
      put('towerShaft', x, g, z, bearing, 0, diameter, height, diameter);
      put('towerCab', x, g + height, z, bearing, 0, cab, cab, cab);
      break;
    }
    case 'windsock': {
      const g = ground(x, z);
      put('windsockPole', x, g, z, bearing, 0, 1, p1, 1);
      const s = p2 / SOCK_LENGTH_M;
      put('windsockSock', x, g + p1, z, bearing, 0, s, s, s);
      break;
    }
    case 'jetbridge': {
      const length = p1, cabAt = length - BRIDGE.cabLength / 2, tunnel = length - BRIDGE.cabLength;
      const cx = x + fx * cabAt, cz = z + fz * cabAt, g0 = ground(x, z), g1 = ground(cx, cz);
      put('bridgeRotunda', x, g0, z);
      put('bridgeTunnel', x, g0, z, bearing, Math.atan2(g1 - g0, length), 1, 1, Math.hypot(tunnel, (g1 - g0) * tunnel / length));
      put('bridgeCab', cx, g1, cz);
      break;
    }
    case 'mast': {
      const g = ground(x, z);
      put('mastPole', x, g, z, bearing, 0, 1, p1, 1);
      put('mastHead', x, g + p1, z);
      break;
    }
    case 'fence': {
      const length = p1, g0 = ground(x, z), g1 = ground(x + fx * length, z + fz * length);
      put('fence', x, Math.min(g0, g1) - 0.05, z, bearing, Math.atan2(g1 - g0, length), 1, p2, Math.hypot(length, g1 - g0));   // along the slope
      break;
    }
    case 'baggage': {
      const [tl] = VEHICLE.tug, [cl] = VEHICLE.cart, carts = Math.max(1, Math.round(p1 ?? 2));
      vehicle('tug', x, z);
      for (let i = 0; i < carts; i++) {
        const back = tl / 2 + CART_GAP_M + cl / 2 + i * (cl + CART_GAP_M);
        vehicle('cart', x - fx * back, z - fz * back);
      }
      break;
    }
    default:
      if (!FAR_BOXES[kind]) throw new Error(`airfield_objects: unknown kind ${kind}`);
      vehicle(kind, x, z);
  }
  return out;
}

// The rows of one tile (or the far set) as {id, kind, tier, instances}. `names` is the manifest's kind legend.
export function objectRows(rows, columns, names, project, ground) {
  const c = columnIndex(columns);
  const out = [];
  for (const row of rows) {
    const kind = names[row[c.kind]];
    if (!(kind in TIER)) continue;
    out.push({id: String(row[c.id]), kind, tier: TIER[kind], instances: expandRow(kind, row, c, project, ground)});
  }
  return out;
}

// Which rows a device with room for `cap` instances keeps: all of a tier, tiers in order, until one does not fit; that
// tier is thinned (every k-th row by id, the smallest k that fits) and the later ones go. Tier 0 (the tower) is never
// dropped, whatever the cap. Returns the kept rows in id order within each tier.
export function selectRows(rows, cap) {
  const tiers = Array.from({length: TIER_COUNT}, () => []);
  for (const row of rows) tiers[row.tier].push(row);
  const kept = [];
  let room = cap;
  for (let tier = 0; tier < TIER_COUNT; tier++) {
    const list = tiers[tier].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const size = list.reduce((sum, row) => sum + row.instances.length, 0);
    if (tier === 0 || size <= room) {
      kept.push(...list);
      room -= size;
      continue;
    }
    for (let k = 2; k <= list.length && room > 0; k++) {
      const some = list.filter((_, i) => i % k === 0);
      if (some.reduce((sum, row) => sum + row.instances.length, 0) <= room) { kept.push(...some); break; }
    }
    break;
  }
  return kept;
}

export function objectBudget(search = globalThis.location?.search ?? '', profile = null) {
  const value = new URLSearchParams(search).get('airfieldObjects');
  if (value !== null && /^\d+$/.test(value)) return Math.min(Number(value), MAX_BUDGET);
  return profile?.airfieldObjects ?? DEFAULT_BUDGET;
}

// Pseudo street lamps for the pools of the masts of a tile: `rows` are mast rows, `square` [x0, z0, x1, z1] the tile in
// the scene frame; at most `room` are made. They have no pole or head of their own (`poolOnly`, street-lighting.js).
export function mastPools(rows, columns, names, project, square, room) {
  const c = columnIndex(columns);
  const out = [];
  for (const row of rows) {
    if (out.length >= room) break;
    if (names[row[c.kind]] !== 'mast') continue;
    const [x, z] = project([row[c.lon], row[c.lat]]);
    if (square && !(x >= square[0] && x < square[2] && z >= square[1] && z < square[3])) continue;
    out.push({
      type: 'Feature', id: `airfield-mast-${row[c.id]}`, order: 0,
      geometry: {type: 'Point', coordinates: [row[c.lon], row[c.lat]]},
      properties: {
        poolOnly: true, height: POOL.mountHeight, style: POOL.style, material: 'steel', streetBearing: 0,
        heads: [{bearing: 0, mountHeight: POOL.mountHeight, kelvin: POOL.kelvin, role: 'path'}],
      },
    });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------------------ drawing
const FENCE_TILE_M = 3, FENCE_HEIGHT_M = 2.4;
function fenceTexture() {          // chain link: a post at the left edge of each 3 m, a top and a bottom rail, a diamond mesh
  const size = 128, data = new Uint8Array(size * size * 4);
  const frac = value => value - Math.floor(value);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const mu = (i + 0.5) / size * FENCE_TILE_M, mv = (j + 0.5) / size * FENCE_HEIGHT_M;      // metres across and up
      const wire = frac((mu + mv) / 0.14) < 0.14 || frac((mu - mv) / 0.14) < 0.14;
      const frame = mu < 0.07 || mv > FENCE_HEIGHT_M - 0.1 || mv < 0.05;
      const k = 4 * (j * size + i);
      data[k] = data[k + 1] = data[k + 2] = frame ? 80 : 150;
      data[k + 3] = frame ? 255 : wire ? 225 : 38;
    }
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

const GLOW_RGB = 'vec3(1.0, 0.86, 0.55)';
function patchMaterial(material, range, night, fence = false) {
  const uRange = {value: new THREE.Vector2(...range)};
  material.userData.range = uRange;
  material.customProgramCacheKey = () => (fence ? 'airfield-objects-fence' : 'airfield-objects');
  material.onBeforeCompile = shader => {
    shader.uniforms.uRange = uRange;
    shader.uniforms.uNight = night;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aGlow;\nvarying float vGlow;\nuniform vec2 uRange;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        vGlow = aGlow;
        #ifdef USE_INSTANCING
          float aoDist = distance((modelMatrix * instanceMatrix * vec4(0., 0., 0., 1.)).xyz, cameraPosition);
          if (aoDist < uRange.x || aoDist > uRange.y) gl_Position = vec4(0., 0., 2., 1.);
        #endif`);
    if (fence) {
      shader.vertexShader = shader.vertexShader.replace('#include <uv_vertex>', `#include <uv_vertex>
        #ifdef USE_MAP
          vMapUv.x *= length(instanceMatrix[2].xyz) / ${FENCE_TILE_M.toFixed(1)};
        #endif`);
    }
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vGlow;\nuniform float uNight;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += ${GLOW_RGB} * vGlow * smoothstep(${NIGHT_ON[0]}, ${NIGHT_ON[1]}, uNight) * 1.6;`);
  };
  return material;
}

// The materials: vertex colours, one per range of the distance cut-off, all sharing one program; the fence its own.
export function createMaterials(night) {
  const base = {vertexColors: true, roughness: 0.66, metalness: 0.12};
  const solid = range => patchMaterial(new THREE.MeshStandardMaterial(base), range, night);
  const fence = patchMaterial(new THREE.MeshStandardMaterial({
    roughness: 0.8, metalness: 0.2, map: fenceTexture(), vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide,
  }), [0, FENCE_FAR_M], night, true);
  return {
    structure: solid([0, NEVER_M]), sock: solid([0, SOCK_FAR_M]), near: solid([0, GSE_NEAR_M]), far: solid([GSE_NEAR_M, GSE_FAR_M]), fence,
  };
}

const NEAR_PARTS = new Set(['gpu', 'tug', 'cart', 'stairs', 'beltloader', 'bowser', 'bus', 'followme', 'deicer', 'firetruck']);
const MATERIAL_OF = part => (part === 'fence' ? 'fence' : NEAR_PARTS.has(part) ? 'near' : part.startsWith('windsock') ? 'sock' : 'structure');
const CASTS = part => !part.startsWith('windsock') && part !== 'fence';

export function createAirfieldObjects({scene, manifest, project, render = () => {}, profile = null, search, elevation = null}) {
  const legend = manifest?.airfield_objects;
  const cap = objectBudget(search, profile);
  const poolCap = profile?.airfieldMastPools ?? 24;
  const tiles = new Map();
  const off = () => ({add() {}, remove() {}, setNight() {}, stats: () => ({enabled: false, rows: 0, instances: 0, drawn: 0, cap, drawCalls: 0}),
    dispose() {}, object: null});
  if (!legend || !cap) return off();
  const names = legend.kinds;
  const night = {value: 0};
  const materials = createMaterials(night);
  const group = new THREE.Group();
  group.name = 'Airfield objects';
  group.visible = false;
  scene.add(group);
  const meshes = new Map();           // part -> InstancedMesh (with a capacity); the far boxes under 'far'
  const geometries = new Map();
  const farGeometry = (() => {
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    geometry.translate(0, 0.5, 0);
    const corners = geometry.getAttribute('position').count;               // the material reads vertex colours and glow like the parts do
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(new Array(3 * corners).fill(1), 3));
    geometry.setAttribute('aGlow', new THREE.Float32BufferAttribute(new Array(corners).fill(0), 1));
    geometry.userData.triangles = FAR_BOX_TRIANGLES;
    return geometry;
  })();
  const far = legend.far?.length ? legend.far : null;
  const pools = new Map();            // tile key -> number of mast pools handed to the street lighting
  let nightValue = 0, pending = false, drawn = 0, total = 0, kept = [], triangles = 0;

  function geometryOf(part) {
    if (part === 'far') return farGeometry;
    if (!geometries.has(part)) geometries.set(part, buildPart(part));
    return geometries.get(part);
  }
  function meshFor(part, count) {
    let mesh = meshes.get(part);
    if (mesh && mesh.instanceMatrix.count >= count) return mesh;
    if (mesh) { group.remove(mesh); mesh.dispose(); }
    const capacity = Math.max(16, 2 ** Math.ceil(Math.log2(count)));
    const far = part === 'far';
    mesh = new THREE.InstancedMesh(geometryOf(part), materials[far ? 'far' : MATERIAL_OF(part)], capacity);
    mesh.name = far ? 'Airfield vehicles (far)' : `Airfield ${part}`;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (far) mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(3 * capacity), 3).setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = !far && CASTS(part);
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.raycast = () => {};
    mesh.count = 0;
    meshes.set(part, mesh);
    group.add(mesh);
    return mesh;
  }
  const tint = new THREE.Color();
  function rebuild() {
    if (far) tiles.set('far', objectRows(far, legend.columns, names, project, (x, z) => (elevation ? elevation(x, z) ?? 0 : 0)));
    const all = [];
    for (const key of [...tiles.keys()].sort()) all.push(...tiles.get(key));
    kept = selectRows(all, cap);
    const byPart = new Map(), boxes = [];
    for (const row of kept) {
      for (const inst of row.instances) {
        if (!byPart.has(inst.part)) byPart.set(inst.part, []);
        byPart.get(inst.part).push(inst);
        if (inst.far) boxes.push(inst);
      }
    }
    drawn = kept.reduce((sum, row) => sum + row.instances.length, 0);
    triangles = 0;
    for (const [part, mesh] of meshes) mesh.count = 0;
    for (const [part, list] of byPart) {
      const mesh = meshFor(part, list.length);
      list.forEach((inst, i) => mesh.instanceMatrix.array.set(inst.m, 16 * i));
      mesh.count = list.length;
      triangles += list.length * geometryOf(part).userData.triangles;
      mesh.boundingSphere = null;
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, 16 * list.length);
      mesh.instanceMatrix.needsUpdate = true;
    }
    if (boxes.length) {
      const mesh = meshFor('far', boxes.length);
      const m = new Float32Array(16);
      boxes.forEach((inst, i) => {
        const [sx, sy, sz] = inst.far.size, colourName = FAR_BOXES[inst.far.key].colour;
        composeMatrix(m, 0, inst.x, inst.y, inst.z, inst.yaw, 0, sx, sy, sz);
        mesh.instanceMatrix.array.set(m, 16 * i);
        mesh.instanceColor.array.set(tint.copy(colourFor(colourName)).toArray(), 3 * i);
      });
      mesh.count = boxes.length;
      mesh.boundingSphere = null;
      for (const attribute of [mesh.instanceMatrix, mesh.instanceColor]) {
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0, attribute.itemSize * boxes.length);
        attribute.needsUpdate = true;
      }
      triangles += boxes.length * FAR_BOX_TRIANGLES;
    }
    for (const mesh of meshes.values()) mesh.visible = mesh.count > 0;
    group.visible = drawn > 0;
  }
  function schedule() {
    if (pending) return;
    pending = true;
    queueMicrotask(() => { pending = false; rebuild(); render(); });
  }
  if (far) schedule();

  const rowsOf = record => record.render?.airfield_objects ?? record.render?.manifest?.airfield_objects?.rows;
  // The pools of the masts of a leaf tile, appended to the lamps the street lighting reads for that tile.
  function lendPools(record, rows) {
    const used = [...pools.values()].reduce((sum, n) => sum + n, 0);
    const room = poolCap - used;
    if (room <= 0 || !record.render) return;
    const lamps = mastPools([...rows, ...(far ?? [])], legend.columns, names, project, record.square, room);
    if (!lamps.length) return;
    record.render.street_lighting = [...(record.render.street_lighting ?? []), ...lamps];
    pools.set(record.key, lamps.length);
  }
  return {
    add(record) {
      if (record.entry?.parent || record.key === 'far' || tiles.has(record.key)) return;
      const rows = rowsOf(record) ?? [];
      lendPools(record, rows);
      if (!rows.length) return;
      const {elevation: own} = record.result ?? {};
      const ground = (x, z) => (own ? own(x, z) : 0);              // scene coordinates, like the tile's own elevation
      const list = objectRows(rows, legend.columns, names, project, ground);
      tiles.set(record.key, list);
      total += list.length;
      schedule();
    },
    remove(record) {
      pools.delete(record.key);
      const gone = tiles.get(record.key);
      if (!gone) return;
      tiles.delete(record.key);
      total -= gone.length;
      schedule();
    },
    setNight(value) { nightValue = value; night.value = value; },
    stats: () => ({
      enabled: true, rows: total + (far?.length ?? 0), tiles: tiles.size - (tiles.has('far') ? 1 : 0), far: far?.length ?? 0, cap,
      drawn, drawCalls: [...meshes.values()].filter(mesh => mesh.visible && mesh.count > 0).length, triangles,
      night: nightValue, mastPools: [...pools.values()].reduce((sum, n) => sum + n, 0), poolCap,
    }),
    dispose() {
      scene.remove(group);
      for (const mesh of meshes.values()) mesh.dispose();
      for (const geometry of geometries.values()) geometry.dispose();
      farGeometry.dispose();
      for (const material of Object.values(materials)) material.dispose();
      tiles.clear();
      pools.clear();
      total = 0;
    },
    object: group,
  };
}

const colourCache = new Map();
const colourFor = name => {
  if (!colourCache.has(name)) colourCache.set(name, new THREE.Color(PALETTE[name] ?? name));
  return colourCache.get(name);
};
