// SPDX-License-Identifier: GPL-3.0-or-later
// The shore of a tile's ground (computeTile in geometry.js). The tile's terrain triangles, including coarse HLOD
// parents and refined relief, are cut exactly along the water surface polygons the tile carries (`shorelines`):
// the wet pieces are dropped and every cut edge on the dry side gets a wet-earth face from the visible ground edge
// down below the water. The parcel raster can have multi-metre texels, so it cannot locate the edge of a vector
// water surface; the vector cut keeps the bank in place at every land-cover resolution and HLOD level.
// The water's own faces close only below its surface (hydrography.js), so together they seal the bank whatever
// the height of the ground, and a tile loaded after the water was built brings its own bank.
import * as THREE from 'three';
import {toneAtNight} from './building-light.js';

export const WET_BANK_COLOR = '#5b5646';

export function bankMaterial() {
  const material = new THREE.MeshStandardMaterial({color: WET_BANK_COLOR, roughness: .92, side: THREE.DoubleSide});
  material.onBeforeCompile = shader => toneAtNight(shader);
  return material;
}

const EPS = 1e-6;
const ROW_M = 32;

// Index by north-south band. A horizontal ray only needs the edges in its band.
// Keep each polygon's parity separate, since adjacent leaves have overlapping halos.
function shoreIndex(shorelines, project) {
  const rows = new Map();
  for (const shape of shorelines) {
    for (const rings of shape.type === 'MultiPolygon' ? shape.coordinates : [shape.coordinates]) {
      const bands = new Map();
      for (const ring of rings) {
        if (ring.length < 3) continue;
        let [x, z] = project(ring.at(-1));
        for (const point of ring) {
          const [u, v] = project(point);
          const length = Math.hypot(u - x, v - z);
          if (length > EPS) {
            const edge = {x, z, u, v, nx: (v - z) / length, nz: (x - u) / length,
              left: Math.min(x, u), right: Math.max(x, u), top: Math.min(z, v), bottom: Math.max(z, v)};
            for (let k = Math.floor(edge.top / ROW_M); k <= Math.floor(edge.bottom / ROW_M); k++) {
              if (!bands.has(k)) bands.set(k, []);
              bands.get(k).push(edge);
            }
          }
          x = u; z = v;
        }
      }
      for (const [k, edges] of bands) {
        if (!rows.has(k)) rows.set(k, []);
        rows.get(k).push(edges);
      }
    }
  }
  return rows;
}

function inside(edges, x, z) {
  let wet = false;
  for (const e of edges) {
    if ((e.z > z) !== (e.v > z) && x < (e.u - e.x) * (z - e.z) / (e.v - e.z) + e.x) wet = !wet;
  }
  return wet;
}

const distance = (e, p) => (p[0] - e.x) * e.nx + (p[2] - e.z) * e.nz;

// Each crossing splits a convex piece into two convex pieces. Interpolate the height,
// normal and texture coordinates on the original triangle, even on a tile boundary.
function split(piece, edge) {
  // A line through a short segment may cut many unrelated pieces in a coarse
  // triangle. Reject it if the finite segment lies outside a side of the piece.
  // Terrain triangles wind upwards, clockwise in X/Z, and splits retain winding.
  for (let i = 0; i < piece.length; i++) {
    const a = piece[i], b = piece[(i + 1) % piece.length];
    const side = (x, z) => (b[0] - a[0]) * (z - a[2]) - (b[2] - a[2]) * (x - a[0]);
    if (side(edge.x, edge.z) > EPS && side(edge.u, edge.v) > EPS) return null;
  }
  const d = piece.map(p => distance(edge, p));
  if (Math.min(...d) >= -EPS || Math.max(...d) <= EPS) return null;
  const left = [], right = [];
  for (let i = 0; i < piece.length; i++) {
    const j = (i + 1) % piece.length, p = piece[i], q = piece[j];
    if (d[i] <= EPS) left.push(p);
    if (d[i] >= -EPS) right.push(p);
    if (Math.min(d[i], d[j]) < -EPS && Math.max(d[i], d[j]) > EPS) {
      const t = d[i] / (d[i] - d[j]);
      const cut = p.map((value, k) => value + t * (q[k] - value));
      left.push(cut);
      right.push(cut);
    }
  }
  return [left, right];
}

// geometry: the tile's ground (position, normal, uv; indexed or not), consumed. shorelines: GeoJSON Polygon or
// MultiPolygon water surfaces, projected with `project`. floor: a height below every water surface, for the hidden
// lower end of the bank faces. Returns {ground, bank}: the dry ground, unindexed, and the bank faces (absent when
// the tile has no shore).
export function cutShorelines(geometry, shorelines, project, floor) {
  if (!shorelines?.length) return {ground: geometry};
  const rows = shoreIndex(shorelines, project);
  const {position, normal, uv} = geometry.attributes;
  const read = i => [position.getX(i), position.getY(i), position.getZ(i),
    normal.getX(i), normal.getY(i), normal.getZ(i), uv.getX(i), uv.getY(i)];
  const positions = [], normals = [], uvs = [], walls = [];
  // Splitting on every crossing leaves each convex piece entirely wet or
  // entirely dry. Its vertex average is an interior point for the parity test.
  function emit(piece, edges) {
    const x = piece.reduce((sum, p) => sum + p[0], 0) / piece.length;
    const z = piece.reduce((sum, p) => sum + p[2], 0) / piece.length;
    if (rows.get(Math.floor(z / ROW_M))?.some(group => inside(group, x, z))) return;
    for (let i = 2; i < piece.length; i++) for (const p of [piece[0], piece[i - 1], piece[i]]) {
      positions.push(p[0], p[1], p[2]);
      normals.push(p[3], p[4], p[5]);
      uvs.push(p[6], p[7]);
    }
    // Only the dry side owns a wall. It starts exactly on the visible edge and
    // runs down below the water, never up to a separately sampled ground height.
    if (!edges.length) return;
    for (let i = 0; i < piece.length; i++) {
      const a = piece[i], b = piece[(i + 1) % piece.length];
      // A triangle clipped at a tile corner can have two identical vertices.
      if (Math.hypot(Math.fround(a[0]) - Math.fround(b[0]), Math.fround(a[2]) - Math.fround(b[2])) < EPS) continue;
      const mx = (a[0] + b[0]) / 2, mz = (a[2] + b[2]) / 2;
      if (!edges.some(e => mx >= e.left - EPS && mx <= e.right + EPS && mz >= e.top - EPS && mz <= e.bottom + EPS &&
        Math.abs(distance(e, a)) < EPS && Math.abs(distance(e, b)) < EPS)) continue;
      const bottom = Math.min(floor, a[1] - 1, b[1] - 1);
      walls.push(a[0],a[1],a[2], a[0],bottom,a[2], b[0],b[1],b[2],
        b[0],b[1],b[2], a[0],bottom,a[2], b[0],bottom,b[2]);
    }
  }
  const index = geometry.index;
  for (let i = 0; i < (index?.count ?? position.count); i += 3) {
    const tri = [0, 1, 2].map(j => read(index ? index.getX(i + j) : i + j));
    const [a, b, c] = tri;
    if ((b[0] - a[0]) * (c[2] - a[2]) === (c[0] - a[0]) * (b[2] - a[2])) continue;
    const x0 = Math.min(a[0], b[0], c[0]), x1 = Math.max(a[0], b[0], c[0]);
    const z0 = Math.min(a[2], b[2], c[2]), z1 = Math.max(a[2], b[2], c[2]);
    const edges = [];
    for (let k = Math.floor(z0 / ROW_M); k <= Math.floor(z1 / ROW_M); k++) {
      for (const group of rows.get(k) ?? []) for (const e of group) {
        if (e.right < x0 || e.left > x1 || e.bottom < z0 || e.top > z1) continue;
        // A long edge can be in several bands. Visit it in the first shared one.
        if (k !== Math.floor(Math.max(z0, e.top) / ROW_M)) continue;
        edges.push(e);
      }
    }
    const parts = [tri];
    for (const edge of edges) {
      const count = parts.length;
      for (let j = 0; j < count; j++) {
        const pair = split(parts[j], edge);
        if (!pair) continue;
        parts[j] = pair[0];
        parts.push(pair[1]);
      }
    }
    for (const part of parts) emit(part, edges);
  }
  geometry.dispose();
  const ground = new THREE.BufferGeometry();
  ground.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  ground.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  ground.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  if (!walls.length) return {ground};
  const bank = new THREE.BufferGeometry();
  bank.setAttribute('position', new THREE.Float32BufferAttribute(walls, 3));
  bank.computeVertexNormals();
  return {ground, bank};
}
