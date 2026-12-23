// SPDX-License-Identifier: GPL-3.0-or-later
// The traffic comparison uses the city's own occluders and ground heights.
// Only position and baked vertex colour survive the L2 decode. Both renderer
// paths therefore see the same static depth geometry without custom shaders.
import {BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial} from 'three/webgpu';
import {mosaicSampler} from '../../src/geometry.js';
import {decodeBaked} from '../../src/hlod-bake.js';
import {installWater} from '../../src/hydrography.js';
import {waterSurface} from '../../src/shoreline.js';

const palette = {
  'tile:landcover': 0x1b2c33, 'geo:bank': 0x233640, 'geo:bridge': 0x3f5061,
  'fabric:wall': 0x3a485a, 'fabric:roof': 0x536478, landmark: 0x45596b,
  'geo:road': 0x445c70, 'geo:path': 0x2a404b, 'geo:rail': 0x354752,
};
const carriageways = new Set(['asphalt', 'stone', 'lightSetts', 'concrete', 'gravel', 'transit']);
const vertexCount = g => g.index?.length ?? g.attributes.position.array.length / 3;

function batch(group, material, parts) {
  const count = parts.reduce((sum, {geometry}) => sum + vertexCount(geometry), 0);
  if (!count) return;
  const positions = new Float32Array(count * 3);
  const colors = new Uint8Array(count * 4);
  let vertex = 0;
  for (const {geometry, color} of parts) {
    const {position, normal} = geometry.attributes;
    // The traffic lab outputs linear RGB directly, including its legacy shader.
    const r = color >> 16, g = (color >> 8) & 255, b = color & 255, n = normal?.array;
    const length = vertexCount(geometry);
    for (let i = 0; i < length; i++, vertex++) {
      const j = 3 * (geometry.index?.[i] ?? i);
      positions[3 * vertex] = position.array[j];
      positions[3 * vertex + 1] = position.array[j + 1];
      positions[3 * vertex + 2] = position.array[j + 2];
      // A fixed light keeps steep walls readable in the unlit night view.
      const light = n ? .52 + .66 * Math.max(0, -.45 * n[j] + .78 * n[j+1] + .43 * n[j+2]) : 1;
      colors[4 * vertex] = Math.round(light * r);
      colors[4 * vertex + 1] = Math.round(light * g);
      colors[4 * vertex + 2] = Math.round(light * b);
      colors[4 * vertex + 3] = 255;
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('color', new BufferAttribute(colors, 4, true));
  group.add(new Mesh(geometry, material));
}

function district(result, frame, materials) {
  const group = new Group();
  const [x,z] = result.frame.offset;
  group.position.set(x - frame.center[0], 0, z - frame.center[1]);
  const solid = [], streets = [], paths = [];
  for (const {geometry,material} of result.items) {
    if (!geometry) continue;
    const color = material?.startsWith('shell:') ? palette['fabric:roof'] : palette[material];
    if (color == null) continue;
    (material === 'geo:road' ? streets : solid).push({geometry,color});
  }
  for (const street of [result.street, ...(result.decks ?? []).map(deck => deck.street)]) {
    for (const {kind,geometry} of street?.surfaces ?? []) {
      if (carriageways.has(kind)) streets.push({geometry,color:palette['geo:road']});
      else if (['pavement','cycle','cyclePavers','unpaved'].includes(kind)) paths.push({geometry,color:palette['geo:path']});
    }
  }
  batch(group, materials.solid, solid);
  batch(group, materials.path, paths);
  batch(group, materials.street, streets);
  return group;
}

// Clip after triangulation so islands and river bends at tile edges retain
// their shape. Each intersection inherits the water plane's height.
function clip(points, axis, limit, sign) {
  const inside = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i+1) % points.length];
    const da = sign * (a[axis] - limit), db = sign * (b[axis] - limit);
    if (da >= 0) inside.push(a);
    if (da * db < 0) inside.push(a.map((x,j) => x + (b[j] - x) * da / (da - db)));
  }
  return inside;
}

function water(group, manifest, frame, bounds, elevation, material) {
  const layer = manifest.hydrography;
  if (layer?.version !== 1) return;
  const features = layer.features.filter(f => {
    if (f.properties.role !== 'surface') return false;
    const [west,south,east,north] = waterSurface(f).bbox;
    const [left,top] = frame.project([west,north]), [right,bottom] = frame.project([east,south]);
    return bounds.some(([x0,z0,x1,z1]) => left < x1 && right > x0 && top < z1 && bottom > z0);
  });
  // Use the canonical water planes, profiles and islands. The baked ground
  // already has the matching bank cuts. No animated water or ferry layer.
  const source = new Group();
  const {pickable} = installWater({...layer, features}, {project:frame.project,elevation}, source,
    manifest.terrain?.datum_m ?? 0, false, true);
  const positions = [];
  for (const mesh of pickable) {
    const p = mesh.geometry.attributes.position.array;
    for (let j = 0; j < p.length; j += 9) {
      const triangle = [0,3,6].map(k => [p[j+k], p[j+k+1], p[j+k+2]]);
      for (const [x0,z0,x1,z1] of bounds) {
        const strip = clip(clip(triangle,0,x0,1),0,x1,-1);
        const points = clip(clip(strip,2,z0,1),2,z1,-1);
        for (let i = 2; i < points.length; i++) positions.push(...points[0], ...points[i-1], ...points[i]);
      }
    }
  }
  batch(group, material, [{geometry:{attributes:{position:{array:positions}}},color:0x0b4356}]);
  const oldMaterials = new Set();
  for (const mesh of source.children) {
    mesh.geometry.dispose();
    oldMaterials.add(mesh.material);
  }
  for (const old of oldMaterials) old.dispose();
}

async function loadParent(manifest, baseUrl, parent) {
  const response = await fetch(new URL(parent.file, baseUrl));
  if (!response.ok) throw new Error(`Traffic backdrop failed to load ${parent.file} (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  // HTTP may already have decompressed a baked file.
  const payload = bytes[0] === 0x1f && bytes[1] === 0x8b
    ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    : bytes;
  return (await decodeBaked(payload, {generator:manifest.hlod.generator, key:parent.inputs})).value;
}

export async function createBackdrop(scene, manifest, baseUrl, frame, centre) {
  const size = 4 * manifest.tile_size_m;
  const nearest = Object.entries(manifest.hlod?.parents ?? {})
    .filter(([key,parent]) => key.startsWith('L2:') && parent.file)
    .map(([key,parent]) => {
      const [c,r] = key.slice(3).split(',').map(Number);
      const distance = Math.hypot((c+.5)*size - frame.center[0] - centre[0], (r+.5)*size - frame.center[1] - centre[1]);
      return {key, parent, distance};
    }).sort((a,b) => a.distance - b.distance).slice(0,4);
  const group = new Group(), terrain = [], bounds = [];
  const paint = units => new MeshBasicMaterial({vertexColors:true, side:DoubleSide, toneMapped:false,
    polygonOffset:units !== 0, polygonOffsetUnits:units});
  const materials = {solid:paint(0), path:paint(-2), street:paint(-4)};
  let buildings = 0;
  function dispose() {
    group.removeFromParent();
    group.traverse(mesh => mesh.geometry?.dispose());
    group.clear();
    for (const material of Object.values(materials)) material.dispose();
  }
  try {
    // Decode one district at a time to release unused textures and geometry
    // before inflating the next large parent.
    for (const {key,parent} of nearest) {
      const {result,slim} = await loadParent(manifest, baseUrl, parent);
      const tile = district(result, frame, materials);
      tile.name = key;
      group.add(tile);
      buildings += result.counts.buildings;
      terrain.push(...slim.terrainMosaic);
      const [west,south,east,north] = slim.bbox;
      bounds.push([...frame.project([west,north]), ...frame.project([east,south])]);
    }
    const sampler = mosaicSampler(terrain, frame.unproject, manifest.terrain?.datum_m, frame.center, manifest.tile_size_m);
    const elevation = (x,z) => bounds.some(([x0,z0,x1,z1]) => x >= x0 && x <= x1 && z >= z0 && z <= z1)
      ? sampler.elevation(x,z) : 0;
    water(group, manifest, frame, bounds, elevation, materials.solid);
    scene.add(group);
    return {elevation, dispose, count:nearest.length, buildings};
  } catch (error) {
    dispose();
    throw error;
  }
}
