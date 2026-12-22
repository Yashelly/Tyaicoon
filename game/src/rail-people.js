// SPDX-License-Identifier: GPL-3.0-or-later
import * as THREE from 'three';
import {passengerPlan} from './rail-service.js';

const COATS = [0x38556b, 0x9b563c, 0x53634b, 0x39404b, 0xb29b76, 0x744953, 0x65768a];
const SKIN = [0xd4a17e, 0xb77e59, 0x80563e, 0xe4b694, 0x996543];
const clamp = x => Math.max(0, Math.min(1, x));
const random = (i, salt) => {
  const x = Math.sin(i * 127.1 + salt * 311.7 + 17.3) * 43758.5453;
  return x - Math.floor(x);
};
const mix = (a, b, t) => a + (b - a) * t;
// A short acceleration and deceleration keeps turns legible at normal speed.
const easeWalk = t => 0.6 * t + 0.4 * t * t * (3 - 2 * t);
const walkSeconds = distance => Math.max(0.35, Math.abs(distance) * 1.2 / 1.75);

// Coordinates are distance along the platform and distance from the track centre.
// Each passenger has a fixed door, waiting place and appearance across seeks.
export function railPeopleAt(profile, state) {
  const {time,arrival,departure} = state;
  if (![time, arrival, departure].every(Number.isFinite)) return [];
  const {count,doors,width,alightCount,boardCount,crossSlot} = passengerPlan(profile,state);
  const people = [];
  for (let i = 0; i < count; i++) {
    // Separate queues allow origin and terminal calls to use the full crowd.
    const alight = i < alightCount;
    const rank = alight ? i : i - alightCount;
    const doorIndex = rank % doors.length;
    const door = doors[doorIndex];
    const slot = Math.floor(rank / doors.length);
    const end = door < 0 ? -42 : 42;
    const edge = 1.65 + width;
    const lane = 1.65 + width * (alight ? 0.76 : 0.51);
    const waitX = 1.65 + width * (0.30 + 0.17 * (Math.floor(slot / 2) % 3));
    const waitZ = door + (slot % 2 ? 1 : -1) * (0.85 + Math.floor(slot / 2) * 0.72);
    const start = arrival - 90 + rank * 1.6;
    const boarding = departure - 8 - Math.ceil(boardCount / doors.length) * crossSlot + slot * crossSlot;
    const finish = boarding + Math.max(1.8, walkSeconds(waitX - 0.55));
    const alignSeconds = walkSeconds(door - waitZ);
    const alignStart = boarding - alignSeconds;
    const alightStart = arrival + 5 + slot * 2.5 + doorIndex * 0.12;
    let z, x, moving = false, headingZ = 0, headingX = 0;
    if (alight) {
      if (time < alightStart) continue;
      const cross = Math.max(1.5, (lane - 0.55) / 1.45);
      const walk = Math.abs(end - door) / (1.3 + random(i, 1) * 0.25);
      const elapsed = time - alightStart;
      if (elapsed >= cross + walk || time >= departure + 40) continue;
      if (elapsed < cross) {
        z = door;
        x = mix(0.55, lane, elapsed / cross);
        headingX = 1;
      } else {
        z = mix(door, end, (elapsed - cross) / walk);
        x = lane;
        headingZ = Math.sign(end - door);
      }
      moving = true;
    } else {
      if (time >= finish) continue;
      const approachZ = walkSeconds(waitZ - end);
      const approachX = walkSeconds(waitX - lane);
      const approachEnd = Math.min(start + approachZ + approachX, alignStart);
      // Start early enough to reach the waiting place at walking speed.
      const approachStart = approachEnd - approachZ - approachX;
      if (time < approachStart) continue;
      if (time < approachStart + approachZ) {
        z = mix(end, waitZ, easeWalk(clamp((time - approachStart) / approachZ)));
        x = lane;
        headingZ = Math.sign(waitZ - end);
        moving = true;
      } else if (time < approachEnd) {
        z = waitZ;
        x = mix(lane, waitX, easeWalk(clamp((time - approachStart - approachZ) / approachX)));
        headingX = Math.sign(waitX - lane);
        moving = true;
      } else if (time < alignStart) {
        z = waitZ;
        x = waitX;
        headingX = -1;
      } else if (time < boarding) {
        z = mix(waitZ, door, easeWalk(clamp((time - alignStart) / alignSeconds)));
        x = waitX;
        headingZ = Math.sign(door - waitZ);
        moving = true;
      } else {
        z = door;
        x = mix(waitX, 0.55, easeWalk(clamp((time - boarding) / (finish - boarding))));
        headingX = -1;
        moving = true;
      }
    }
    people.push({ id: i, z, x: Math.min(edge, x), moving, alight, headingZ, headingX });
  }
  return people;
}

export function createRailPeople({ scene, profile, phone = false }) {
  const capacity = 36;
  const root = new THREE.Group();
  scene.add(root);
  const material = new THREE.MeshStandardMaterial({ roughness: 0.85 });
  const sphere = new THREE.SphereGeometry(1, phone ? 6 : 8, phone ? 4 : 6);
  const body = new THREE.CylinderGeometry(0.75, 1, 1, phone ? 6 : 8);
  const box = new THREE.BoxGeometry(1, 1, 1);
  material.defines.SNOW_CLEARED = 1;
  const shade = new THREE.MeshBasicMaterial({transparent:true,opacity:.24,depthWrite:false});
  const meshes = {};
  for (const [name, geometry, multiple] of [
    ['coat', body, 1], ['head', sphere, 3], ['hair', sphere, 1],
    ['leg', body, 2], ['arm', body, 2], ['shoe', box, 2], ['bag', box, 4], ['shadow', sphere, 1]
  ]) {
    const mesh = new THREE.InstancedMesh(geometry, name === 'shadow' ? shade : material, capacity * multiple);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    root.add(mesh);
    meshes[name] = mesh;
  }
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  const counts = {};
  const put = (name, x, y, z, yaw, sx, sy, sz, tint, tilt = 0) => {
    const index = counts[name]++;
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, yaw, 0);
    dummy.rotateX(tilt);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    meshes[name].setMatrixAt(index, dummy.matrix);
    meshes[name].setColorAt(index, color.setHex(tint));
  };
  let lastCounts = { total: 0, alighting: 0, boarding: 0, waiting: 0 };
  function update(pose, state, visible = true) {
    root.visible = !!visible;
    for (const name in meshes) counts[name] = 0;
    const people = visible ? railPeopleAt(profile, state) : [];
    lastCounts = { total: people.length, alighting: 0, boarding: 0, waiting: 0 };
    const side = profile.side === -1 ? -1 : 1;
    for (const p of people) {
      const base = pose(p.z);
      const x = base.x + Math.cos(base.yaw) * p.x * side;
      const z = base.z - Math.sin(base.yaw) * p.x * side;
      const step = clamp((1.8 - p.x) / .55);
      const y = base.y + mix(profile.platformHeight ?? 0, 1.17, step);
      // Local +X is the track's right side, with platform side applied once.
      const yaw = base.yaw + Math.atan2(p.headingX * side, p.headingZ);
      const sn = Math.sin(yaw), cs = Math.cos(yaw);
      const at = (lx, ly, lz) => [x + cs * lx + sn * lz, y + ly, z - sn * lx + cs * lz];
      const part = (name, lx, ly, lz, sx, sy, sz, tint, tilt = 0) =>
        put(name, ...at(lx, ly, lz), yaw, sx, sy, sz, tint, tilt);
      const scale = 0.92 + random(p.id, 2) * 0.13;
      const coat = COATS[Math.floor(random(p.id, 3) * COATS.length)];
      const skin = SKIN[Math.floor(random(p.id, 4) * SKIN.length)];
      const stride = p.moving ? Math.sin(state.time * 7 + p.id * 2.4) * 0.52 : 0;
      const h = v => v * scale;
      if (p.x > 1.95) part('shadow', 0, .035, 0, .34, .013, .26, 0x242027);
      part('coat', 0, h(1.06), 0, h(0.245), h(0.66), h(0.17), coat);
      part('head', 0, h(1.53), 0, h(0.135), h(0.17), h(0.14), skin);
      part('hair', 0, h(1.62), -h(0.025), h(0.14), h(0.095), h(0.14), [0x372b24, 0x594034, 0x292a30, 0x88705a][p.id % 4]);
      for (const s of [-1, 1]) {
        const swing = stride * s;
        const dz = Math.sin(swing) * h(0.22);
        part('leg', s * h(0.10), h(0.49), dz / 2, h(0.085), h(0.80), h(0.085), 0x303743, swing);
        part('shoe', s * h(0.10), h(0.085), dz + h(0.04), h(0.14), h(0.12), h(0.28), 0x292b30);
        part('arm', s * h(0.23), h(1.04), -dz * 0.5, h(0.075), h(0.55), h(0.075), coat, -swing * 0.7);
        part('head', s * h(0.23), h(0.77), -dz * 0.65, h(0.061), h(0.09), h(0.061), skin);
      }
      if (random(p.id, 5) > 0.38) {
        part('bag', h(0.36), h(0.29), 0, h(0.23), h(0.40), h(0.32), [0x554539, 0x3e4959, 0x795b43][p.id % 3]);
        for (const s of [-1, 1]) {
          part('bag', h(0.36), h(0.62), s * h(0.085), h(0.025), h(0.26), h(0.025), 0x55595a);
        }
        part('bag', h(0.36), h(0.75), 0, h(0.045), h(0.035), h(0.20), 0x55595a);
      }
      if (p.alight) lastCounts.alighting++;
      else lastCounts.boarding++;
      if (!p.moving) lastCounts.waiting++;
    }
    for (const name in meshes) {
      const mesh = meshes[name];
      mesh.count = counts[name];
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    return { ...lastCounts };
  }
  function dispose() {
    scene.remove(root);
    for (const mesh of Object.values(meshes)) mesh.dispose();
    sphere.dispose();
    body.dispose();
    box.dispose();
    material.dispose();
    shade.dispose();
  }
  return { update, dispose, get counts() { return { ...lastCounts }; }, root };
}
