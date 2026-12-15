import * as THREE from 'three';

// Both shaders use the same world-space plane, including across chunk
// boundaries. A small diagonal tilt staggers neighbouring roofs.
export const SCAN_GLSL = `
float scanPhase(vec3 world, float origin) {
  return 0.36 + (world.y + 0.07 * (world.x + world.z) - origin) / 140.0;
}
`;

// The same thin highlight on a building's advancing edge during a flight and at startup.
export const SCAN_EDGE_GLSL = `
vec3 buildingScanEdge(float edge, float night, float gain) {
  if (edge < 0.0 || edge >= 0.019) return vec3(0.0);
  float line = 1.0 - smoothstep(0.0, 0.019, edge);
  return vec3(0.60,0.86,1.0) * line * mix(0.92,0.48,night) * gain;
}
`;

export function startScan(record, duration) {
  const [x0,z0,x1,z1] = record.square;
  const x = (x0+x1)/2, z = (z0+z1)/2;
  const y = record.result.elevation?.(x,z) ?? 0;
  const origin = Math.fround((Number.isFinite(y) ? y : 0) + .07*(x+z));
  return {origin, duration, from: 0, progress: 0, buildings: new Set(record.result.buildingBatches)};
}

// Active scans only. No queue, no extra geometry pass and no per-frame
// texture writes when the camera travels over already prepared leaves.
export function scanMap([x0,z0,w,h]) {
  const data = new Float32Array(w*h*4).fill(-1);
  const texture = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
  texture.needsUpdate = true;
  const active = new Map();
  let started = 0;
  function update(loaded) {
    let changed = false;
    for (const [r,i] of active) {
      if (r.rise && r.state === 'built') continue;
      data[i] = -1;
      active.delete(r);
      changed = true;
    }
    for (const r of loaded) {
      if (!r.rise || r.entry.parent) continue;
      const x = r.entry.column-x0, z = r.entry.row-z0;
      if (x<0 || z<0 || x>=w || z>=h) continue;
      const i = 4*(z*w+x);
      if (!active.has(r)) started++;
      active.set(r,i);
      data[i] = r.rise.progress;
      data[i+1] = r.rise.origin;
      changed = true;
    }
    if (changed) texture.needsUpdate = true;
    return active.size;
  }
  // Building ownership can cross a chunk edge by one cell.
  function intersects(column, row, size) {
    for (const r of active.keys()) {
      const dx = r.entry.column - column * size, dz = r.entry.row - row * size;
      if (dx >= -1 && dz >= -1 && dx <= size && dz <= size) return true;
    }
    return false;
  }
  return {update, texture, intersects, stats: () => ({variant:'direct',started,inProgress:active.size,overlaysVisible:0,queuedMaxS:0})};
}
