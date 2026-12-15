// The highlight of a selected building in the game view: a warm glow on the building itself, strongest on the roof and
// fading down the walls, and a thin rim along its edges. It works the same by day and by night because it is lamp amber
// over whatever the light made of the building, not a light of its own. Two draw calls while something is selected (one
// mesh, one line set) and none otherwise; both are built from the building's own triangles, taken once per selection.
import {BufferGeometry, EdgesGeometry, Float32BufferAttribute, LineSegments, Mesh, MeshBasicMaterial, Color} from 'three';

export const GLOW = {roof: 0.72, foot: 0.14};   // alpha of the glow at the building's top and at its foot

// One non-indexed position array from geometries that may be indexed and carry other attributes.
export function mergePositions(geometries) {
  let count = 0;
  const flat = geometries.map(geometry => {
    const position = geometry.getAttribute('position'), index = geometry.getIndex();
    const out = new Float32Array((index ? index.count : position.count) * 3);
    for (let i = 0; i < out.length / 3; i++) {
      const at = index ? index.getX(i) : i;
      out[i * 3] = position.getX(at); out[i * 3 + 1] = position.getY(at); out[i * 3 + 2] = position.getZ(at);
    }
    count += out.length;
    return out;
  });
  const merged = new Float32Array(count);
  let at = 0;
  for (const part of flat) { merged.set(part, at); at += part.length; }
  return merged;
}

// RGBA vertex colours: the accent, its alpha rising from the building's foot to its top.
export function glowColors(positions, accent, {roof = GLOW.roof, foot = GLOW.foot} = {}) {
  let low = Infinity, high = -Infinity;
  for (let i = 1; i < positions.length; i += 3) { low = Math.min(low, positions[i]); high = Math.max(high, positions[i]); }
  const span = Math.max(high - low, 1e-3);
  const colour = new Color(accent), out = new Float32Array(positions.length / 3 * 4);
  for (let i = 0; i < positions.length / 3; i++) {
    const t = (positions[i * 3 + 1] - low) / span;
    out.set([colour.r, colour.g, colour.b, foot + (roof - foot) * t * t], i * 4);
  }
  return out;
}

export function createGlowMaterial() {
  return new MeshBasicMaterial({vertexColors: true, transparent: true, depthWrite: false, toneMapped: false,
    polygonOffset: true, polygonOffsetFactor: -1.5, polygonOffsetUnits: -1.5});
}

// A tiny coloured geometry to compile the glow's shader before the first selection.
export function warmGlow(material) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 0, 0, 1, 1, 0, 0], 3));
  geometry.setAttribute('color', new Float32BufferAttribute(new Float32Array(12).fill(1), 4));
  return new Mesh(geometry, material);
}

// geometries: the building's triangles in world space. Returns [mesh, edges], to be added to the scene and disposed together.
export function buildGlow(geometries, {accent, material, rim}) {
  const positions = mergePositions(geometries);
  const fill = new BufferGeometry();
  fill.setAttribute('position', new Float32BufferAttribute(positions, 3));
  fill.setAttribute('color', new Float32BufferAttribute(glowColors(positions, accent), 4));
  const glow = new Mesh(fill, material);
  glow.renderOrder = 4;
  glow.frustumCulled = false;
  const edgeSource = new BufferGeometry();
  edgeSource.setAttribute('position', new Float32BufferAttribute(positions, 3));
  const edges = new LineSegments(new EdgesGeometry(edgeSource, 30), rim);
  edgeSource.dispose();
  edges.frustumCulled = false;
  return [glow, edges];
}
