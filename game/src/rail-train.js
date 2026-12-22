// SPDX-License-Identifier: GPL-3.0-or-later
import * as THREE from 'three';

// Cross sections are ordered around the body, with a tapered, sloping cab at +Z.
function bodyGeometry() {
  const section = (half, bottom, top) => [
    [-half * .84, bottom], [half * .84, bottom], [half, bottom + .28],
    [half, top - .38], [half * .78, top], [-half * .78, top],
    [-half, top - .38], [-half, bottom + .28],
  ];
  const rings = [
    [-9.75, section(1.40, .88, 3.95)],
    [6.8, section(1.40, .88, 3.95)],
    [8.2, section(1.30, .90, 3.55)],
    [9.35, section(1.04, .94, 2.85)],
    [9.8, section(.67, 1.05, 2.36)],
  ];
  const p = [], idx = [];
  for (const [z, points] of rings) for (const [x, y] of points) p.push(x, y, z);
  for (let r = 0; r < rings.length - 1; r++) for (let j = 0; j < 8; j++) {
    const a = r * 8 + j, b = r * 8 + (j + 1) % 8;
    idx.push(a, b, a + 8, b, b + 8, a + 8);
  }
  for (let j = 1; j < 7; j++) {
    idx.push(0, j + 1, j);
    const n = (rings.length - 1) * 8;
    idx.push(n, n + j, n + j + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setIndex(idx);
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.computeVertexNormals();
  return g;
}

// Thin panels follow the shell sections so glazing stays outside the cab skin.
function panelGeometry(quads) {
  const vertices = [], indices = [];
  for (const quad of quads) {
    const n = vertices.length / 3;
    vertices.push(...quad.flat());
    indices.push(n, n + 1, n + 2, n, n + 2, n + 3);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(indices);
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.computeVertexNormals();
  return geometry;
}

function cabPanels() {
  const glass = [], band = [];
  const sections = [
    {z: 6.8, half: 1.40, top: 3.95},
    {z: 8.2, half: 1.30, top: 3.55},
    {z: 9.35, half: 1.04, top: 2.85},
    {z: 9.8, half: .67, top: 2.36},
  ];
  function at(z) {
    const i = Math.max(0, sections.findIndex((v, k) => k && v.z >= z) - 1);
    const a = sections[i], b = sections[i + 1], t = (z - a.z) / (b.z - a.z);
    return {half: a.half + (b.half - a.half) * t, top: a.top + (b.top - a.top) * t};
  }
  // Two windshield panes with a narrow centre mullion.
  for (const side of [-1, 1]) {
    const topPoint = (z, inner) => {
      const {half, top} = at(z);
      return [side * (inner ? .045 : half * .74), top + .045, z];
    };
    for (const [a, b] of [[7.35, 8.2], [8.2, 9.35], [9.35, 9.48]]) {
      glass.push([topPoint(a, true), topPoint(a, false), topPoint(b, false), topPoint(b, true)]);
    }
    const sidePoint = (z, upper) => {
      const {half, top} = at(z);
      return [side * (half + .035), upper ? top - .42 : top - 1.13, z];
    };
    for (const [a, b] of [[6.5, 6.8], [6.8, 8.2], [8.2, 8.9]]) {
      // The first short section is on the straight part of the shell.
      glass.push([sidePoint(a, false), sidePoint(a, true), sidePoint(b, true), sidePoint(b, false)]);
    }
    const edge = (z, y) => [side * (at(z).half + .035), y, z];
    for (const [a, b] of [[8.9, 9.35], [9.35, 9.8]]) {
      band.push([edge(a, 1.76), edge(a, 1.98), edge(b, 1.98), edge(b, 1.76)]);
    }
  }
  band.push([[-.66, 1.76, 9.825], [.66, 1.76, 9.825], [.66, 1.98, 9.825], [-.66, 1.98, 9.825]]);
  return {windshield: panelGeometry(glass), noseBand: panelGeometry(band)};
}

/** Two 20 m cars. pose(offset) returns a railhead position and heading in world coordinates. */
export function createRailTrain({scene, profile = {}}) {
  const body = bodyGeometry(), box = new THREE.BoxGeometry(1, 1, 1);
  const wheel = new THREE.CylinderGeometry(1, 1, 1, 16);
  const panels = cabPanels();
  const materials = {
    shell: new THREE.MeshStandardMaterial({color: 0xe7ebed, roughness: .48}),
    accent: new THREE.MeshStandardMaterial({side: THREE.DoubleSide, color: /^#[\da-f]{6}$/i.test(profile.color) ? profile.color : 0x267d9b, roughness: .46}),
    glass: new THREE.MeshStandardMaterial({color: 0x173344, roughness: .22, metalness: .18, side: THREE.DoubleSide}),
    dark: new THREE.MeshStandardMaterial({color: 0x303940, roughness: .78}),
    steel: new THREE.MeshStandardMaterial({color: 0x77848b, roughness: .55, metalness: .45}),
    lamp: new THREE.MeshStandardMaterial({color: 0xffe6af, emissive: 0xffd69a, emissiveIntensity: .8}),
    red: new THREE.MeshStandardMaterial({color: 0xc84435, emissive: 0x7d140b, emissiveIntensity: .35}),
  };
  for (const key of ['glass','accent','lamp','red']) materials[key].defines.SNOW_CLEARED = 1;
  const group = new THREE.Group();
  scene.add(group);
  const batches = new Map(), cars = [];
  const dummy = new THREE.Object3D(), matrix = new THREE.Matrix4();
  const forward = new THREE.Vector3(), right = new THREE.Vector3(), up = new THREE.Vector3();
  const basis = new THREE.Matrix4(), hiddenScale = new THREE.Vector3(1e-8, 1e-8, 1e-8);
  function add(car, shape, mat, pos, scale, rot = [0, 0, 0], slide = null, lamp = 0) {
    const key = shape + ':' + mat;
    if (!batches.has(key)) batches.set(key, {geometry: {body, box, wheel, ...panels}[shape], material: materials[mat], parts: []});
    batches.get(key).parts.push({car, pos, scale, rot, slide, lamp});
    const part = batches.get(key).parts.at(-1);
    dummy.position.set(...pos);
    dummy.rotation.set(...rot);
    dummy.scale.set(...scale);
    dummy.updateMatrix();
    part.local = dummy.matrix.clone();
  }
  const B = (c, m, x, y, z, sx, sy, sz, rot, slide) => add(c, 'box', m, [x, y, z], [sx, sy, sz], rot, slide);
  for (let c = 0; c < 2; c++) {
    cars.push(new THREE.Matrix4());
    add(c, 'body', 'shell', [0, 0, 0], [1, 1, 1]);
    B(c, 'dark', 0, .88, -1, 2.2, .28, 17.4);
    for (const z of [-6.6, 6.0]) {
      B(c, 'dark', 0, .64, z, 1.70, .31, 2.85);
      for (const dz of [-.9, .9]) for (const side of [-1, 1]) {
        add(c, 'wheel', 'dark', [side * 1.01, .43, z + dz], [.43, .22, .43], [0, 0, Math.PI / 2]);
        add(c, 'wheel', 'steel', [side * 1.14, .43, z + dz], [.19, .035, .19], [0, 0, Math.PI / 2]);
      }
    }
    for (const side of [-1, 1]) {
      B(c, 'accent', side * 1.405, 1.53, -1.5, .035, .29, 16.25);
      B(c, 'dark', side * 1.408, 2.75, -1.5, .03, 1.17, 16.1);
      for (const z of [-8.7, -4.25, -2.45, -.65, 1.15, 2.95, 4.75]) {
        B(c, 'glass', side * 1.429, 2.76, z, .028, .91, 1.47);
      }
      for (const z of [-6, 6]) {
        B(c, 'dark', side * 1.443, 2.16, z, .055, 2.36, 1.48);
        for (const half of [-1, 1]) {
          // Door leaves slide apart along the car, exposing the dark vestibule.
          const slide = {side, distance: half * .67};
          B(c, 'accent', side * 1.49, 2.16, z + half * .35, .065, 2.21, .68, undefined, slide);
          B(c, 'glass', side * 1.53, 2.73, z + half * .35, .025, .86, .49, undefined, slide);
        }
        B(c, 'steel', side * 1.48, 1.02, z, .20, .09, 1.5);
      }
    }
    add(c, 'windshield', 'glass', [0, 0, 0], [1, 1, 1]);
    add(c, 'noseBand', 'accent', [0, 0, 0], [1, 1, 1]);
    // Cab door seams and handles behind the wraparound glass.
    for (const side of [-1, 1]) {
      B(c, 'dark', side * 1.414, 2.33, 6.55, .025, 2.08, .045);
      B(c, 'steel', side * 1.44, 2.05, 6.38, .055, .07, .27);
      B(c, 'dark', side * .48, 2.18, 9.79, .37, .25, .16);
      add(c, 'box', 'lamp', [side * .48, 2.18, 9.88], [.27, .14, .08], [0, 0, 0], null, 1);
      add(c, 'box', 'red', [side * .48, 2.18, 9.88], [.27, .14, .08], [0, 0, 0], null, -1);
    }
    B(c, 'dark', 0, 1.43, 9.81, .78, .33, .09);
    for (const y of [1.32, 1.42, 1.52]) B(c, 'steel', 0, y, 9.87, .67, .025, .04);
    B(c, 'dark', 0, .95, 9.76, .52, .27, .45);
    // Flexible gangway overlaps the neighbouring car at the inner ends.
    B(c, 'dark', 0, 2.32, -9.94, 1.55, 2.55, .48);
    for (const z of [-10.12, -10.00, -9.88, -9.76]) {
      B(c, 'steel', 0, 3.58, z, 1.58, .055, .045);
      for (const side of [-1, 1]) B(c, 'dark', side * .79, 2.32, z, .075, 2.50, .045);
    }
    for (const z of [-5.8, -.7, 3.7]) {
      B(c, 'steel', 0, 4.00, z, 1.54, .12, 2.25);
      B(c, 'dark', 0, 4.09, z, 1.30, .10, 1.85);
      for (const dz of [-.6, -.2, .2, .6]) B(c, 'steel', 0, 4.15, z + dz, 1.25, .035, .07);
    }
  }
  for (const [key, batch] of batches) {
    batch.mesh = new THREE.InstancedMesh(batch.geometry, batch.material, batch.parts.length);
    batch.mesh.name = key;
    batch.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    batch.mesh.frustumCulled = false;
    group.add(batch.mesh);
  }
  group.visible = false;
  let lastOpening = NaN, lastDirection = 0;
  const previous = [new THREE.Matrix4(), new THREE.Matrix4()];
  let initialized = false;
  function update(pose, doorOpen = 0, visible = true, direction = 1) {
    group.visible = !!visible;
    if (!visible) return;
    const opening = Math.max(0, Math.min(1, doorOpen || 0));
    const travel = direction < 0 ? -1 : 1;
    let changed = !initialized;
    for (let c = 0; c < 2; c++) {
      const centre = c ? 10 : -10;
      const back = pose(centre - 6), front = pose(centre + 6);
      // The line between the bogies determines pitch and heading on grades and curves.
      forward.set(front.x - back.x, front.y - back.y, front.z - back.z);
      if (forward.lengthSq() < 1e-8) {
        const p = pose(centre);
        forward.set(Math.sin(p.yaw), 0, Math.cos(p.yaw));
      }
      forward.normalize();
      right.set(forward.z, 0, -forward.x).normalize();
      up.crossVectors(forward, right).normalize();
      if (!c) { forward.negate(); right.negate(); }
      basis.makeBasis(right, up, forward);
      basis.setPosition((front.x + back.x) / 2, (front.y + back.y) / 2, (front.z + back.z) / 2);
      cars[c].copy(basis);
      if (!cars[c].equals(previous[c])) changed = true;
      previous[c].copy(cars[c]);
    }
    if (!changed && opening === lastOpening && travel === lastDirection) return;
    for (const batch of batches.values()) {
      batch.parts.forEach((part, i) => {
        const {car, pos, scale, rot, slide, lamp, local} = part;
        const side = car ? profile.side : -profile.side;
        if (lamp && lamp !== ((car ? 1 : -1) === travel ? 1 : -1)) {
          matrix.multiplyMatrices(cars[car], local).scale(hiddenScale);
        } else if (slide && slide.side === side && opening) {
          dummy.position.set(pos[0], pos[1], pos[2] + slide.distance * opening);
          dummy.rotation.set(...rot);
          dummy.scale.set(...scale);
          dummy.updateMatrix();
          matrix.multiplyMatrices(cars[car], dummy.matrix);
        } else {
          matrix.multiplyMatrices(cars[car], local);
        }
        batch.mesh.setMatrixAt(i, matrix);
      });
      batch.mesh.instanceMatrix.needsUpdate = true;
    }
    initialized = true;
    lastOpening = opening;
    lastDirection = travel;
  }
  function dispose() {
    scene.remove(group);
    for (const batch of batches.values()) batch.mesh.dispose();
    for (const geometry of [body, box, wheel, ...Object.values(panels)]) geometry.dispose();
    for (const material of Object.values(materials)) material.dispose();
  }
  return {update, dispose, group};
}
