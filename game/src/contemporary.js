// SPDX-License-Identifier: GPL-3.0-or-later
import * as THREE from 'three';
import {obstructed} from './panel-entrances.js';

const openings = [[52, 88], [80, 84], [102, 106]];
const inset = 3; // Keep neighbouring finishes out of the texture filter at bay boundaries.

// Three 128 px bays in the existing wall layer. The wall mesh selects narrow windows,
// wider openings and balcony doors independently on each side of the footprint.
export function apartmentFinish(wall) {
  const {r, g, b} = new THREE.Color(wall).convertLinearToSRGB();
  const dark = .3 * r + .6 * g + .1 * b < .54;
  const warm = r - b > .1;
  return {dark, masonry: dark && warm, accent: dark ? '#e5e2dc' : b > r ? '#525c65' : '#9a5037'};
}

export function paintApartments(ctx, rect, wall) {
  const {dark, masonry, accent} = apartmentFinish(wall);
  if (masonry) {
    // Stagger the joints, with small differences in the fired faces.
    for (let y = 0; y < 128; y += 4) {
      rect(0, y, 256, .6, '#f7d8c459');
      for (let x = y % 8 ? -7 : 0; x < 256; x += 14) {
        rect(x, y, .7, 4, '#e6cdc350');
        if ((x + y * 3) % 5 === 0) rect(x + 1, y + 1, 13, 3, '#f1c99922');
      }
    }
  } else if (dark) {
    for (let x = 0; x < 256; x += 6) rect(x, 0, 1, 128, '#151c255c');
  }
  rect(0, 0, 256, 1, '#1019254a');
  rect(256, 0, 128, 128, accent);
  rect(256, 0, 128, 15, '#1b1a2260');
  rect(256, 15, 128, 11, '#1b1a2230');
  rect(256, 0, 9, 128, '#2421204a');
  rect(376, 0, 8, 128, '#24212037');
  // The mask writer treats gradients as glazing and solid colours as opaque.
  for (const [bay, [w, h]] of openings.entries()) {
    const x = bay * 128 + (128 - w) / 2, y = 16;
    const frame = dark && bay !== 2 ? '#c8c0b5' : '#272e35';
    rect(x - 5, y - 5, w + 10, h + 11, '#181d2573');
    rect(x - 3, y - 3, w + 7, h + 7, frame);
    rect(x, y, w, h, '#171f27');
    const glass = ctx.createLinearGradient(0, y, 0, y + h);
    glass.addColorStop(0, '#354455');
    glass.addColorStop(.14, ['#9aafbf', '#819bae', '#526d82'][bay]);
    glass.addColorStop(.56, ['#aabbc9', '#92a7b3', '#687e91'][bay]);
    glass.addColorStop(.61, '#667887');
    glass.addColorStop(1, '#35434f');
    rect(x + 2, y + 2, w - 4, h - 4, glass);
    const sash = x + (bay === 2 ? 34 : w * .62);
    rect(sash, y, 3, h, '#202832');
    if (bay === 2) rect(x + 67, y, 3, h, '#202832');
    else {
      rect(x, y + h - 24, w, 2, '#202832');
      rect(x - 5, y + h + 3, w + 10, 3, '#e1dcd3');
      rect(x - 5, y + h + 6, w + 10, 3, '#14172848');
    }
    rect(x + 3, y + 4, 4, h - 8, '#b8c2c95a');
    rect(x + 2, y + 2, w - 4, 4, '#1720307f');
  }
}

// Lay out every side in complete bays. A narrow return or a courtyard gets windows
// only. Balcony stacks are shared with the geometry pass so their doors stay aligned.
export function apartmentWall(a, b, length, exterior, bays, sill, top, levels, colour, vertex, layout, edge) {
  const width = length / bays;
  const stride = bays >= 9 ? 4 : 3;
  const hasDeck = exterior && length >= 9 && levels > 1 && (top - sill) / levels >= 2.2;
  const offset = Math.floor((bays % stride) / 2) + 1;
  let p = a;
  for (let i = 0; i < bays; i++) {
    const q = i === bays - 1 ? b : a.clone().lerp(b, (i + 1) / bays);
    const entry = exterior && (layout.entrances
      ? layout.entrances.overlapsDoor(edge, length, i / bays, (i + 1) / bays)
      : layout.entry != null && edge === layout.entry && i === Math.floor(bays / 2));
    let deck = !entry && hasDeck && i >= offset && (i - offset) % stride === 0 && i < bays - 1;
    const depth = Math.min(1.37, width * .4);
    if (deck && layout.outline) {
      const along = layout.sides[edge].clone().normalize();
      const out = new THREE.Vector2(along.y, -along.x).multiplyScalar(layout.clockwise ? -1 : 1);
      // Leave space for a second balcony on the other side of a narrow return.
      deck = !obstructed(layout.outline, layout.sides, edge, p.clone().lerp(q, .5),
        along, out, width / 2 + .05, 2 * depth + .1);
    }
    const type = deck ? 2 : (i % stride === 0 || bays < 3 ? 0 : 1);
    // Keep an integer offset for the renderer's per-window night seed.
    const u = i + type / 3 + inset / 384;
    const end = i + (type + 1) / 3 - inset / 384;
    const from = entry ? 1 : 0, bottom = entry ? sill + (top - sill) / levels : sill;
    if (entry) {
      // Use a solid wall texel under each doorway, including split survey edges.
      const blank = 10 / 384;
      vertex(p, sill, blank, 0, colour); vertex(q, sill, blank, 0, colour); vertex(q, bottom, blank, 1, colour);
      vertex(p, sill, blank, 0, colour); vertex(q, bottom, blank, 1, colour); vertex(p, bottom, blank, 1, colour);
    }
    if (from < levels) {
      vertex(p, bottom, u, from, colour); vertex(q, bottom, end, from, colour); vertex(q, top, end, levels, colour);
      vertex(p, bottom, u, from, colour); vertex(q, top, end, levels, colour); vertex(p, top, u, levels, colour);
    }
    if (deck) layout.stacks.push({a: p, b: q, depth});
    // The full-resolution mesh can carry a few partly drawn blinds. Select them once
    // at tile build time, with a repeatable pattern independent of the camera.
    else if (exterior && layout.blinds && levels > 1 && width > 2) {
      for (let floor = 1; floor < levels; floor++) {
        layout.seed = (Math.imul(layout.seed, 1664525) + 1013904223) >>> 0;
        if ((layout.seed >>> 24) < 65) layout.blinds.push({a: p, b: q, type, floor, bits: layout.seed});
      }
    }
    p = q;
  }
}

// All fittings are in the existing solid-colour roof batch, including the open spaces
// between the rails. No transparent material, extra draw call or per-frame updates.
export function apartmentDetails({stacks, blinds, clockwise}, sill, top, levels, finish, dropBelow, quad, vertex) {
  const storey = (top - sill) / levels;
  const outward = (a, b) => new THREE.Vector2(b.y - a.y, a.x - b.x).normalize().multiplyScalar(clockwise ? -1 : 1);
  if (blinds?.length) {
    const cloth = ['#d6cbb7', '#959c9c', '#b5bcc1'].map(hex => new THREE.Color(hex));
    for (const {a, b, type, floor, bits} of blinds) {
      const [w, h] = openings[type];
      const axis = (w / 2 - 3) / (128 - 2 * inset);
      const offset = outward(a, b).multiplyScalar(.045);
      const head = sill + storey * (floor + 1 - 19 / 128);
      const bottom = head - storey * (h / 128) * (.2 + ((bits >>> 8) & 7) * .07);
      quad(a.clone().lerp(b, .5 - axis).add(offset), a.clone().lerp(b, .5 + axis).add(offset),
        bottom, bottom, head, head, cloth[bits % cloth.length]);
    }
  }
  if (!stacks.length || dropBelow > 1) return;
  const metal = new THREE.Color('#303843');
  const slab = new THREE.Color(finish.dark ? '#deddd5' : '#65686b');
  const privacy = new THREE.Color(finish.dark ? '#dcd9d1' : '#373d43');
  const soffit = new THREE.Color('#676565');
  const screen = new THREE.Color('#657e8d');
  for (const {a, b, depth} of stacks) {
    const axis = b.clone().sub(a).normalize();
    const normal = outward(a, b);
    const l = a.clone().addScaledVector(normal, depth), r = b.clone().addScaledVector(normal, depth);
    const base = sill + storey - .16;
    // A continuous return makes a deep, shaded corner. Metal fins screen the opposite edge.
    quad(a, l, base, base, top, top, privacy);
    if (dropBelow < .1) {
      const count = finish.dark ? 4 : 1;
      for (let i = 0; i < count; i++) {
        // Stand proud of the rails so the two faces never fight at grazing angles.
        const p = r.clone().addScaledVector(normal, .04).addScaledVector(axis, -i * .145);
        const q = p.clone().addScaledVector(axis, -.062);
        quad(p, q, base, base, top, top, metal);
        quad(q, q.clone().addScaledVector(normal, -.13), base, base, top, top, metal);
      }
    }
    // Snow follows the geometric normal. Keep both surfaces consistent
    // when the source ring is reversed.
    const upper = clockwise ? [a, b, r, a, r, l] : [a, l, r, a, r, b];
    const lower = clockwise ? [a, l, r, a, r, b] : [a, b, r, a, r, l];
    for (let floor = 1; floor <= levels; floor++) {
      const y = sill + floor * storey;
      for (const p of upper) vertex(p, y, 0, 0, slab);
      for (const p of lower) vertex(p, y - .14, 0, 0, soffit);
      quad(l, r, y - .14, y - .14, y, y, slab);
      quad(r, b, y - .14, y - .14, y, y, slab);
      if (floor === levels) continue;
      const rail = y + 1.02;
      for (const [p, q, panels] of [[l, r, 3], [r, b, 1]]) {
        // Leave the upper part open. The thin top rail and mullions disappear in coarse parents.
        quad(p, q, y, y, y + .48, y + .48, screen);
        if (dropBelow >= .1) continue;
        quad(p, q, rail - .055, rail - .055, rail, rail, metal);
        // The solid return and the corner fin already support the two ends.
        const length = p.distanceTo(q);
        for (let i = 1; i < panels; i++) {
          const t = i / panels;
          quad(p.clone().lerp(q, t), p.clone().lerp(q, t + .055 / length), y + .48, y + .48, rail - .055, rail - .055, metal);
        }
      }
    }
  }
}
