// SPDX-License-Identifier: GPL-3.0-or-later
import * as THREE from 'three';

export const panelBays = {'panel-balcony': 2.95, 'panel-loggia': 3.2, 'panel-relief': 3.1};

// The existing 384 x 128 layer holds one floor. Each opening fits inside one
// 128 px light cell, including the two narrower pieces in the last cell.
const windowBay = [2, 126], balcony = [130, 254], screen = [258, 329], landing = [333, 381];
const concrete = [5, 17], reversedWindow = [windowBay[1], windowBay[0]];
export function paintPanels(ctx, rect, family, wall) {
  const early = family === 'panel-balcony', relief = family === 'panel-relief';
  const frame = early ? '#e2ded1' : '#e8e7de';
  const aggregate = new THREE.Color(wall).getHex();
  let noise = aggregate;
  // Fine aggregate, seam sealant and a slightly dirty drip edge.
  for (let i = 0; i < 980; i++) {
    noise = (Math.imul(noise, 1664525) + 1013904223) >>> 0;
    rect(noise % 384, (noise >>> 12) % 128, 1 + (noise >>> 31), 1, noise & 256 ? '#45342034' : '#fffbe938');
  }
  rect(0, 0, 384, 2, '#4e4c4678');
  rect(0, 2, 384, 1, '#fffde485');
  rect(0, 125, 384, 3, '#4c4a432d');
  for (const x of [2, 130, 258, 333]) {
    rect(x, 0, 1.7, 128, '#554f4689');
    rect(x + 2, 0, 1, 128, '#fff6db91');
  }
  // Gradients write the night mask. Frames, parapets and grille shadows remain solid.
  function glass(x, y, w, h, panes, trim) {
    rect(x - 4, y - 5, w + 9, h + 13, '#37302a61');
    rect(x - 2, y - 3, w + 5, h + 7, '#494943');
    rect(x, y, w, h, trim);
    for (let i = 0; i < panes; i++) {
      const l = x + 3 + i * (w - 3) / panes, span = (w - 3) / panes - 3;
      const tint = ctx.createLinearGradient(0, y, 0, y + h);
      tint.addColorStop(0, '#41484f');
      tint.addColorStop(.24, ['#a7afb3', '#879195', '#99a2a9', '#959a9b'][i % 4]);
      tint.addColorStop(.64, i === 0 ? '#939c9e' : '#79868d');
      tint.addColorStop(.75, '#5e696e');
      tint.addColorStop(1, '#454c51');
      rect(l, y + 3, span, h - 6, tint);
      rect(l, y + 3, span, 5, '#141d253c');
      if (!i) {
        rect(l, y + 3, span * .28, h - 6, '#f2e7ca55');
        rect(l + span * .15, y + 3, 1, h - 6, '#ddd2b27a');
      }
    }
    rect(x - 3, y + h, w + 7, 2, '#e1ded2');
    rect(x - 4, y + h + 3, w + 8, 3, '#211e1a47');
  }
  glass(early ? 23 : 26, 27, early ? 83 : 76, 64, early ? 3 : 2, frame);
  if (early) rect(24, 45, 28, 2, frame);
  // A glazed upper half and a concrete breast. Open balconies reuse only the breast.
  rect(128, 0, 128, 83, '#32393b');
  glass(133, 5, 118, 73, early ? 5 : 4, early ? '#c1bdb5' : frame);
  rect(128, 0, 128, 10, '#211f2150');
  // Keep the parapet in the same concrete as the rest of the block.
  rect(128, 80, 128, 48, wall);
  rect(128, 80, 128, 48, '#24252412');
  rect(128, 80, 128, 4, '#545457');
  rect(128, 84, 128, 3, '#f8f6df90');
  rect(128, 87, 128, 5, '#302d2848');
  if (relief) {
    // Moulded concrete ribs taper to a point under the sill.
    for (let x = 132; x < 252; x += 15) {
      for (let j = 0; j < 6; j++) {
        const w = 7 - j;
        rect(x + 7 - w, 90 + j * 5, w, 5, '#ffffff63');
        rect(x + 7, 90 + j * 5, w, 5, '#25262355');
      }
    }
  } else {
    const pitch = early ? 5 : 8;
    for (let x = 130; x < 254; x += pitch) rect(x, 89, 1, 33, early ? '#635d552e' : '#fff7df35');
    if (!early) for (let y = 93; y < 123; y += 7) rect(130, y, 124, 1, '#5e564b2b');
  }
  rect(128, 122, 128, 4, '#e4dfd1');
  rect(128, 126, 128, 2, '#434744');
  // Stagger the slots of the precast stair screen. A painted recess avoids a
  // separate mesh for each hole in a nine-storey flight.
  rect(256, 0, 75, 128, wall);
  rect(256, 0, 75, 128, '#ffffff24');
  for (let row = 0; row < 7; row++) {
    for (let x = 260, col = 0; x < 326; col++) {
      const w = [4, 8, 4, 4, 10, 5][(row * 2 + col) % 6];
      if (x + w > 328) break;
      rect(x, 3 + row * 18, w, 13, '#636568');
      rect(x, 3 + row * 18, w, 4, '#343a3b');
      rect(x, 16 + row * 18, w, 1, '#f4f0e2');
      x += w + 3;
    }
  }
  rect(332, 0, 52, 128, relief ? '#eeeadd' : '#86857d');
  glass(338, 42, 40, 35, 2, frame);
}

// Compute in footprint space while the tile is built. Only the walls use texture
// coordinates. Horizontal surfaces and entrance canopies share the roof batch.
export function panelBlock(ring, family, levels, sill, top, seed, tint, drop, vertex) {
  const early = family === 'panel-balcony', loggia = family === 'panel-loggia';
  const storey = (top - sill) / levels, sign = THREE.ShapeUtils.isClockWise(ring) ? -1 : 1;
  const detailed = drop < .5 && storey > 2.1 && levels > 1;
  const sides = ring.map((a, i) => ring[(i + 1) % ring.length].clone().sub(a));
  const axis = sides.reduce((u, v) => v.lengthSq() > u.lengthSq() ? v : u).clone().normalize();
  const projections = sides.map((edge, i) => {
    if (early || edge.length() < 2.7 || edge.length() > 7.6) return false;
    const out = new THREE.Vector2(edge.y, -edge.x).normalize().multiplyScalar(sign);
    return sides[(i + sides.length - 1) % sides.length].dot(out) > .65
      && sides[(i + 1) % sides.length].dot(out) < -.65;
  });
  const cores = projections.map((raised, i) => raised && loggia && levels >= 8 && sides[i].length() >= 4.5);
  const mappedCores = cores.some(Boolean);
  const caps = [], doors = [];
  const shade = tint.clone().multiplyScalar(.62);
  function face(a, b, low, high, cell, offset, color = tint) {
    const u = offset + cell[0] / 384, v = offset + cell[1] / 384;
    const y = sill + low * storey, z = sill + high * storey;
    vertex(a, y, u, low, color); vertex(b, y, v, low, color); vertex(b, z, v, high, color);
    vertex(a, y, u, low, color); vertex(b, z, v, high, color); vertex(a, z, u, high, color);
  }
  function wall(a, b, length, index, exterior) {
    const along = b.clone().sub(a).normalize();
    const out = new THREE.Vector2(along.y * sign, -along.x * sign);
    const alignment = along.dot(axis);
    const n = Math.max(1, Math.round(length / panelBays[family]));
    const stepped = !early && !loggia;
    const gable = !stepped && Math.abs(alignment) < .6;
    const raised = exterior && projections[index];
    const core = exterior && cores[index];
    const entrySide = exterior && (core || !mappedCores && alignment > .72 && length >= (stepped ? 6 : 12));
    const sections = Math.max(1, Math.round(length / (early ? 14.4 : levels >= 8 ? 23 : 18)));
    const columns = core ? 1 : n;
    let previousDeck = false;
    for (let i = 0; i < columns; i++) {
      const p = i ? a.clone().lerp(b, i / columns) : a;
      const q = i + 1 === columns ? b : a.clone().lerp(b, (i + 1) / columns);
      const k = Math.floor((i + .5) * sections / columns);
      const center = Math.floor((k + .5) * columns / sections);
      const stair = !gable && entrySide && (core || i === center && !raised);
      const distance = Math.abs(i - center);
      const solid = gable || length < (stepped ? 2.7 : 2.15);
      const deck = exterior && !stair && !solid && levels > 1 && storey > 2.1 &&
        (stepped ? raised || columns >= 3 && (i === 0 || columns >= 5 && i === columns - 1)
          : length > 8 && (early ? distance === 1 : distance >= (levels >= 8 ? 2 : 1) && distance <= 2));
      const key = index * 64 + i;
      const hash = Math.imul((seed ^ Math.imul(key + 1, 0x9e3779b1)) >>> 0, 0x45d9f3b) >>> 0;
      if (stair) {
        face(p, q, 0, levels, loggia && levels >= 8 ? screen : landing, key);
        if (storey > 2.1 && levels > 1 && drop < 1) doors.push([p, q, out]);
      } else if (!deck || !detailed && !early) {
        const cell = solid ? concrete : deck ? balcony : hash & 256 ? reversedWindow : windowBay;
        face(p, q, 0, levels, cell, key);
      } else {
        // Later blocks already have their projecting sections in the outline.
        // Keep their panels inside it, including on shared end walls.
        const recess = early ? .9 : loggia ? -1.12 : -.78;
        const delta = out.clone().multiplyScalar(recess);
        const l = p.clone().add(delta), r = q.clone().add(delta);
        const bottom = early ? 1 : 0;
        if (bottom) face(p, q, 0, bottom, windowBay, key);
        if (!previousDeck) face(p, l, bottom, levels, concrete, key, shade);
        face(r, q, bottom, levels, concrete, key, shade);
        // Keep the projecting silhouette and ground-floor windows at L1.
        // The individual open floor is only visible at close range.
        if (!detailed) {
          face(l, r, bottom, levels, balcony, key);
          caps.push([p, q, r, l, bottom], [p, q, r, l, levels]);
          previousDeck = true;
          continue;
        }
        // Keep stretches of closed glazing in one quad. One open floor per
        // stack exposes the back wall and undersides at street level.
        const opened = bottom + ((hash >>> 12) % (levels - bottom));
        const frontL = early ? l : p.clone().addScaledVector(out, -.2);
        const frontR = early ? r : q.clone().addScaledVector(out, -.2);
        const backL = early ? p : l, backR = early ? q : r;
        // Only the glass varies in the texture. A vertex tint here also dyes
        // the frames and concrete and disappears when the stack simplifies.
        if (opened > bottom) face(frontL, frontR, bottom, opened, balcony, key);
        if (opened + 1 < levels) face(frontL, frontR, opened + 1, levels, balcony, key);
        face(frontL, frontR, opened, opened + .365, balcony, key);
        face(backL, backR, opened, opened + 1, windowBay, key, shade);
        caps.push([frontL, frontR, backR, backL, opened]);
        if (opened + 1 < levels) caps.push([frontL, frontR, backR, backL, opened + 1]);
        if (early && opened !== bottom) caps.push([p, q, r, l, bottom]);
        if (early) caps.push([p, q, r, l, levels]);
        else caps.push([p, q, frontR, frontL, bottom]);
      }
      previousDeck = deck;
    }
  }
  function fittings(quad, elevation, spans) {
    const slab = new THREE.Color('#aeaca2'), jamb = new THREE.Color('#69665b'), door = new THREE.Color('#50372e');
    function flat(a, b, c, d, y, color) {
      for (const p of [a, b, c, a, c, d]) vertex(p, y, 0, 0, color);
    }
    for (const [a, b, c, d, floor] of caps) flat(a, b, c, d, sill + storey * floor, slab);
    // On sloping streets the foundation can be exposed for several metres.
    // Place small ventilation grilles just below the ground floor.
    if (detailed) for (const [a, b, length, exterior] of spans) {
      if (!exterior || length < 5) continue;
      const dir = b.clone().sub(a).normalize();
      const normal = new THREE.Vector2(dir.y, -dir.x).multiplyScalar(sign * .04);
      for (let x = 2.5; x < length - 1; x += 5.2) {
        const p = a.clone().addScaledVector(dir, x).add(normal);
        if (sill - elevation(p.x, -p.y) < 1.25) continue;
        quad(p, p.clone().addScaledVector(dir, .96), sill - .84, sill - .84, sill - .42, sill - .42, jamb);
      }
    }
    for (const [a, b, out] of doors) {
      const middle = a.clone().lerp(b, .5);
      const dir = b.clone().sub(a).normalize();
      const base = elevation(middle.x, -middle.y);
      const head = Math.min(top, sill + storey * .81);
      if (head < base + 1.4) continue;
      function strip(width, depth, y, z, color) {
        const c = middle.clone().addScaledVector(out, depth);
        const p = c.clone().addScaledVector(dir, -width * .5), q = c.clone().addScaledVector(dir, width * .5);
        quad(p, q, y, y, z, z, color);
        return [p, q];
      }
      if (detailed) strip(1.95, .04, base, head, jamb);
      strip(1.57, .09, base, head - .12, door);
      if (detailed) strip(.08, .11, base, head - .12, jamb);
      const width = Math.min(3.3, a.distanceTo(b));
      const [l, r] = strip(width, 1.3, head, head + .19, slab);
      flat(l, r, r.clone().addScaledVector(out, -1.3), l.clone().addScaledVector(out, -1.3), head + .19, slab);
    }
  }
  return {wall, fittings};
}
