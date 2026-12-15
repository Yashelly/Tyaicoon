// Business signs (docs/FIELDWORK.md): one merged mesh per detailed leaf from render.business_signs.
// Leaf only (hlod.js mergeTiles and hlod-bake.js slimTile list their sections, so signs never reach a parent or the
// base layer), one draw call and one shared material, released when the leaf unloads, never a pick target.
import * as THREE from 'three';
import {fasciaLetters} from './station-lettering.js';

// 0: off, 1: building name signs only, 2: name signs and chain fascias. The URL wins (?signs=0|1|2), then the
// device profile's `businessSigns`, else both tiers.
export function signsMode(search = globalThis.location?.search ?? '', profile = null) {
  const value = new URLSearchParams(search).get('signs');
  if (value === '0' || value === 'off') return 0;
  if (value === '1') return 1;
  if (value === '2' || value === 'on') return 2;
  return profile?.businessSigns ?? 2;
}

const unitBox = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();

// One leaf's sign parts as a single non-indexed geometry with vertex colours. `place(part)` returns the part's
// [x, y, z] in the tile group's frame (terrain included). Returns null when the mode or the leaf leaves nothing.
export function signsGeometry(model, mode, place) {
  if (!model?.parts?.length || !mode) return null;
  const positions = [], colors = [];
  const color = new THREE.Color();
  let parts = 0;
  for (const part of model.parts) {
    if (mode === 1 && part.tier !== 1) continue;
    let made;
    if (part.kind === 'box') made = unitBox.clone().scale(...part.size);
    else if (part.kind === 'fascia-letters') made = fasciaLetters(part.text, part.height);
    else continue;
    if (made.index) made = made.toNonIndexed();
    made.rotateY(part.yaw ?? 0);
    made.translate(...place(part));
    const p = made.getAttribute('position');
    color.set(part.color);
    for (let i = 0; i < p.count; i++) {
      positions.push(p.getX(i), p.getY(i), p.getZ(i));
      colors.push(color.r, color.g, color.b);
    }
    made.dispose();
    parts++;
  }
  if (!positions.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  geometry.userData.parts = parts;
  return geometry;
}

// Beyond this camera distance a leaf's signs are not drawn (letters of 0.6–1.6 m and 0.45 m fascias are below a
// pixel there); the overview never builds them into a parent.
export const SIGNS_FAR_M = 450;

export function createBusinessSigns({project, mode = signsMode()}) {
  // Signs take the facade's lighting: a standard material, no emission (no sign is in the night-lighting inventory).
  const material = new THREE.MeshStandardMaterial({vertexColors: true, roughness: 0.82, side: THREE.DoubleSide});
  const meshes = new Map();
  const stats = {leaves: 0, parts: 0, vertices: 0, bytes: 0, drawCalls: 0};
  function count(geometry, sign) {
    stats.leaves += sign;
    stats.parts += sign * geometry.userData.parts;
    stats.vertices += sign * geometry.getAttribute('position').count;
    stats.bytes += sign * bytesOf(geometry);
    stats.drawCalls += sign;
  }
  return {
    mode,
    add(record) {
      const model = record.render?.business_signs;
      if (!model || !mode || meshes.has(record.key)) return;
      const {group, elevation} = record.result;
      const [ox, oz] = project(model.origin);
      const geometry = signsGeometry(model, mode, part => {
        const x = ox + part.center[0], z = oz + part.center[2];
        return [x - group.position.x, elevation(x, z) + part.center[1], z - group.position.z];
      });
      if (!geometry) return;
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = 'Business signs';
      mesh.userData.businessSigns = model.members;
      mesh.raycast = () => {};  // a click goes to the building behind (docs/FIELDWORK.md, rule 4)
      // The distance cut toggles this holder; the buildings control toggles the mesh, so neither undoes the other.
      const holder = new THREE.Group();
      holder.name = 'Business signs (distance)';
      holder.add(mesh);
      holder.userData.centre = geometry.boundingSphere.center.clone().add(group.position);
      group.add(holder);
      // Hidden with the buildings (the buildings-off control): the viewer toggles every leaf's buildingBatches.
      record.result.buildingBatches?.push(mesh);
      meshes.set(record.key, mesh);
      count(geometry, 1);
      // The leaf was measured before this event; its next measurement (after upload) traverses the group.
      record.gpuBytes = (record.gpuBytes ?? 0) + bytesOf(geometry);
    },
    remove(record) {
      const mesh = meshes.get(record.key);
      if (!mesh) return;
      meshes.delete(record.key);
      count(mesh.geometry, -1);
      mesh.parent?.removeFromParent();
      mesh.geometry.dispose();
    },
    frame(camera) {
      for (const mesh of meshes.values()) {
        const holder = mesh.parent;
        if (holder) holder.visible = camera.position.distanceTo(holder.userData.centre) <= SIGNS_FAR_M;
      }
    },
    stats: () => ({...stats, mode, shown: [...meshes.values()].filter(m => m.parent?.visible).length}),
    owned: () => [material, unitBox],
  };
}

function bytesOf(geometry) {
  let bytes = 0;
  for (const attribute of Object.values(geometry.attributes)) bytes += attribute.array.byteLength;
  return bytes;
}
