// ?night=2: lit structures from the night lighting inventory that have no wall to wash (docs/FIELDWORK.md).
// Bridges get a glowing strip along the long edges of their deck outline, at railing height ('railing') or under
// the deck edge ('underside'). Monuments, named towers and lit buildings without a detailed footprint get a soft
// glow at their mapped point. No lights are added: one additive, unlit draw per tile, scaled by darkness.
import * as THREE from 'three';
import {darkness} from './building-light.js';

const TINT = {warm: [1, .72, .42], neutral: [.95, .9, .82], cool: [.7, .82, 1]};
const MIN_EDGE_M = 0.5;

let material = null;
function glowMaterial() {
  material ??= new THREE.ShaderMaterial({
    uniforms: {night: darkness},
    vertexShader: `attribute vec4 glow; varying vec4 vGlow;
void main() { vGlow = glow; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    // glow.rgb: tint x strength; glow.a: 1 in the strip or at the centre, fading to 0 at the edge.
    fragmentShader: `uniform float night; varying vec4 vGlow;
void main() { gl_FragColor = vec4(vGlow.rgb * smoothstep(0.0, 1.0, vGlow.a) * night, 1.0); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
  });
  return material;
}

// Pure: strip quads along the long edges of `ring` ([[x, z], ...] world), at height(x, z) + offsets.
export function bridgeStrips(ring, height, lit, colour) {
  const positions = [], glow = [];
  // Railing: the parapet and its handrail light, about 1.6 m; underside: the deck edge below the walkway.
  const [lo, hi] = lit === 'underside' ? [-2.2, -.2] : [.2, 1.8];
  const put = (x, y, z, a) => { positions.push(x, y, z); glow.push(...colour, a); };
  // The sides along the deck's main axis carry the railings; the ends cross the roadway and stay dark.
  // Main axis: the principal direction of the outline's edges, weighted by length (the doubled-angle mean).
  let c = 0, sn = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    const dx = ring[i + 1][0] - ring[i][0], dz = ring[i + 1][1] - ring[i][1], length = Math.hypot(dx, dz);
    if (!length) continue;
    const angle = Math.atan2(dz, dx);
    c += length * Math.cos(2 * angle); sn += length * Math.sin(2 * angle);
  }
  const axis = Math.atan2(sn, c) / 2, ux = Math.cos(axis), uz = Math.sin(axis);
  for (let i = 0; i + 1 < ring.length; i++) {
    const [ax, az] = ring[i], [bx, bz] = ring[i + 1];
    const length = Math.hypot(bx - ax, bz - az);
    if (length < MIN_EDGE_M || Math.abs(((bx - ax) * ux + (bz - az) * uz) / length) < .82) continue;
    const steps = Math.max(1, Math.ceil(length / 6));
    for (let s = 0; s < steps; s++) {
      const t0 = s / steps, t1 = (s + 1) / steps;
      const x0 = ax + (bx - ax) * t0, z0 = az + (bz - az) * t0, x1 = ax + (bx - ax) * t1, z1 = az + (bz - az) * t1;
      const y0 = height(x0, z0), y1 = height(x1, z1);
      if (!Number.isFinite(y0) || !Number.isFinite(y1)) continue;
      const mid = (lo + hi) / 2;
      // Two quads: the lower half fades in, the upper half fades out, so the strip has a soft core.
      for (const [from, to, af, at] of [[lo, mid, 0, 1], [mid, hi, 1, 0]]) {
        put(x0, y0 + from, z0, af); put(x1, y1 + from, z1, af); put(x1, y1 + to, z1, at);
        put(x0, y0 + from, z0, af); put(x1, y1 + to, z1, at); put(x0, y0 + to, z0, at);
      }
    }
  }
  return {positions, glow};
}

// Pure: a soft glow at a point: a ground disc and two crossed upright quads (a lit monument or tower foot).
export function pointGlow(x, y, z, colour, {radius = 6, height = 7} = {}) {
  const positions = [], glow = [];
  const put = (px, py, pz, a) => { positions.push(px, py, pz); glow.push(...colour, a); };
  const n = 10;
  for (let i = 0; i < n; i++) {
    const a0 = i / n * Math.PI * 2, a1 = (i + 1) / n * Math.PI * 2;
    put(x, y + .25, z, 1);
    put(x + Math.cos(a0) * radius, y + .25, z + Math.sin(a0) * radius, 0);
    put(x + Math.cos(a1) * radius, y + .25, z + Math.sin(a1) * radius, 0);
  }
  const w = radius * .45;
  for (const [dx, dz] of [[w, 0], [0, w]]) {
    put(x - dx, y, z - dz, 0); put(x, y, z, .8); put(x, y + height, z, 0);
    put(x, y, z, .8); put(x + dx, y, z + dz, 0); put(x, y + height, z, 0);
  }
  return {positions, glow};
}

function mesh(parts, origin) {
  const positions = parts.flatMap(p => p.positions), glow = parts.flatMap(p => p.glow);
  if (!positions.length) return null;
  for (let i = 0; i < positions.length; i += 3) { positions[i] -= origin[0]; positions[i + 2] -= origin[1]; }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('glow', new THREE.Float32BufferAttribute(glow, 4));
  geometry.computeBoundingSphere();
  const made = new THREE.Mesh(geometry, glowMaterial());
  made.name = 'Night structures';
  made.renderOrder = 2;
  made.matrixAutoUpdate = false;
  return made;
}

// `structures` from night-look.js; `streaming` from tiles.js. Returns counts for the report and tests.
export function createNightStructures(structures, streaming) {
  const model = streaming.model;
  const placed = new Map();   // tile key -> {mesh, points}
  const pointsTaken = new Set();
  const counts = {bridges: 0, points: 0};
  const colourOf = record => (TINT[record.tint] ?? TINT.warm).map(v => v * 1.4 * Math.min(1, record.strength ?? .5));
  streaming.onChange(event => {
    const {record} = event;
    if (event.type === 'removed') {
      const own = placed.get(record.key);
      if (!own) return;
      own.mesh?.geometry.dispose();
      own.mesh?.removeFromParent();
      for (const id of own.points) pointsTaken.delete(id);
      placed.delete(record.key);
      return;
    }
    if (event.type !== 'added' || !record.render || !record.result || placed.has(record.key)) return;
    const parts = [], points = [];
    for (const f of [...(record.render.geography ?? []), ...(record.render.context ?? [])]) {
      const lit = structures.bridges.get(f.id);
      if (!lit || f.properties.structure !== 'deck-outline' || f.geometry.type !== 'Polygon') continue;
      const deck = model.roadDecks?.get(f.id) ?? model.monumentDecks?.get(f.id);
      const height = deck ?? ((x, z) => model.elevation(x, z) + 6);
      parts.push(bridgeStrips(f.geometry.coordinates[0].map(model.project), height, lit.lit, colourOf(lit)));
      counts.bridges++;
    }
    const [x0, z0, x1, z1] = record.square ?? [];
    if (Number.isFinite(x0)) for (const p of structures.points) {
      if (pointsTaken.has(p.id)) continue;
      const [x, z] = model.project(p.point);
      if (x < x0 || x >= x1 || z < z0 || z >= z1) continue;
      const tall = p.kind === 'tower' ? {radius: 9, height: 30} : p.kind === 'building' ? {radius: 10, height: 14} : {};
      parts.push(pointGlow(x, model.elevation(x, z), z, colourOf(p), tall));
      pointsTaken.add(p.id); points.push(p.id);
      counts.points++;
    }
    const made = mesh(parts, record.result.origin ?? [0, 0]);
    // Vertices are relative to the tile origin, so the strip fades and unloads with its tile.
    if (made) { record.result.group.add(made); made.updateMatrixWorld(true); }
    placed.set(record.key, {mesh: made, points});
  });
  return counts;
}
