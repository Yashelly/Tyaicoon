// SPDX-License-Identifier: GPL-3.0-or-later
import * as THREE from 'three';

// Reusable entrance sections, in metres. The site fit can shorten a landing
// or omit the steps without changing the construction on neighbouring bays.
const sections = {
  open:      {canopy: 1.30, thickness: .16, landing: 1.20, returnDepth: .96},
  recessed:  {canopy: 1.30, thickness: .19, landing:  .64, returnDepth: .22},
  sheltered: {canopy: 1.40, thickness: .21, landing: 1.32, returnDepth: 1.06},
  raised:    {canopy: 1.30, thickness: .19, landing: 1.24, returnDepth: .58},
  tower:     {canopy: 1.65, thickness: .27, landing: 1.55, returnDepth: 1.18},
  glazed:    {canopy: 1.22, thickness: .09, landing: 1.14, returnDepth: .18},
};

const doorPaint = ['#513b32', '#474c4e', '#495858', '#59433a', '#41494b'];
const concrete = new THREE.Color('#b6b3a9'), riser = new THREE.Color('#89877f');
const frame = new THREE.Color('#353737'), steel = new THREE.Color('#686d6e');
const glass = new THREE.Color('#94a5aa'), darkGlass = new THREE.Color('#48555a');
const metal = new THREE.Color('#c4c6bf'), lamp = new THREE.Color('#fff5d6');

// Estimates by construction, never by address or by a random choice per door.
export function panelEntranceType(family, levels) {
  if (family === 'panel-renovated' || family === 'contemporary') return 'glazed';
  if (family === 'panel-tower') return 'tower';
  if (family === 'panel-balcony') return 'open';
  if (family === 'panel-relief') return levels >= 8 ? 'raised' : 'recessed';
  return 'sheltered';
}

// On a low ordinary storey, use the space up to the slab instead of reserving
// room for stair glazing. Generic panel balconies hang 12 cm below that slab.
export function compactApartmentHead(family, sill, storey) {
  const underside = sill + storey - (family === 'panel' ? .12 : 0);
  return underside - sections.sheltered.thickness - .03;
}

// Test a rectangle in doorway coordinates against the rest of the outline.
// A sloping return can enter the landing even when both front corners look clear.
export function obstructed(outline, sides, index, middle, dir, out, half, depth) {
  return sides.some((edge, i) => {
    if (i === index) return false;
    const x = outline[i].x - middle.x, y = outline[i].y - middle.y;
    const u = x * dir.x + y * dir.y, v = u + edge.dot(dir);
    if (Math.min(u,v) > half || Math.max(u,v) < -half) return false;
    const z = x * out.x + y * out.y, w = z + edge.dot(out);
    return Math.min(z,w) < depth && Math.max(z,w) > .001;
  });
}

// Keep all fittings in the existing roof batch. Sample a blank texel between
// the seams of the felt, tile and metal maps, including on vertical surfaces.
export function panelEntrances(doors, {family, levels, seed, entranceColor, detailed, vertex, elevation,
                                      sign, sill, storey, top, outline, sides, headLimit = sill + storey * .81,
                                      walkEndAt, estimatedWalkAt, ordinary = false}) {
  if (!doors.length) return;
  const type = panelEntranceType(family, levels);
  const glazed = type === 'glazed', tower = type === 'tower', open = type === 'open';
  const door = new THREE.Color(doorPaint[(seed >>> 9) % doorPaint.length]);
  const leaf = door.clone().multiplyScalar(1.72);
  const shadow = door.clone().multiplyScalar(.62);
  const surround = new THREE.Color(entranceColor || '#bcb8ac');
  const cheek = surround.clone().lerp(concrete, .28);
  const reveal = cheek.clone().multiplyScalar(.58);
  const soffit = glazed ? steel : new THREE.Color('#88857c');
  const {canopy: projection, thickness: slab, landing: depth, returnDepth} = sections[type];
  function paint(p, y, color) {
    vertex(p, y, 44/128, 56/128, color);
  }
  for (const [order, [a, b, out, index, doorIndex]] of doors.entries()) {
    const middle = a.clone().lerp(b, .5);
    const dir = b.clone().sub(a).normalize();
    const terrain = elevation(middle.x, -middle.y);
    const end = walkEndAt?.(middle.x, -middle.y, out.x, -out.y) ?? estimatedWalkAt?.(doorIndex, middle, out, order);
    // A mapped footway can end above the terrain. Use its actual surface if
    // the frame and canopy still fit below the next window or balcony.
    let limit = end && ordinary ? compactApartmentHead(family, sill, storey) : headLimit;
    let thickness = slab;
    if (end && ordinary && family === 'brick' && end.height > terrain && end.height + 2.12 > limit) {
      // The brick texture has 30.5 clear pixels below the next window frame.
      // Keep a margin for filtering. Fit a thin hood or just the frame where
      // a pitched roof has compressed the storeys above the footpath.
      const clear = sill + storey * (1 + 29 / 128) - .03;
      const room = clear - (end.height + 2.12);
      if (room >= 0) {
        thickness = room >= slab ? slab : room >= .09 ? .09 : 0;
        limit = clear - thickness;
      }
    }
    // Supplied panel stairs have a blank first storey up to the next slab.
    // Use that space for a compact porch on a high courtyard frontage. Keep
    // the balcony lip on ordinary panels and never lift an existing footway.
    if (end?.draw && (!ordinary || family === 'panel') && end.height + 2.12 > limit) {
      const ceiling = Math.min(top, sill + storey - (ordinary ? .12 : 0)) - .03;
      const room = ceiling - Math.max(end.height, end.peak) - 2.12;
      if (room >= .09) {
        thickness = room >= slab ? slab : .09;
        limit = ceiling - thickness;
      }
    }
    const paved = end && end.height > terrain && end.height + 2.12 <= Math.min(top, limit);
    const estimated = paved && end.draw;
    const base = paved ? end.height : terrain;
    // Size from pavement, even on a foundation a full storey high downhill.
    const head = Math.min(top, paved ? limit : headLimit, base + 2.55);
    if (head < base + 1.4) continue;
    const half = Math.min(1.65, a.distanceTo(b) / 2);
    // Use the same left and right when the source ring is reversed.
    const at = (x, z) => middle.clone().addScaledVector(dir, sign * x).addScaledVector(out, z);
    function wall(p, q, y, h, color, upper = color, slope = 0) {
      paint(p, y, color); paint(q, y + slope, color); paint(q, h + slope, upper);
      paint(p, y, color); paint(q, h + slope, upper); paint(p, h, upper);
    }
    function front(x, width, z, y, h, color, upper) {
      wall(at(x - width/2, z), at(x + width/2, z), y, h, color, upper);
    }
    function deck(width, rear, front, y, color, underside = false, x = 0, slope = 0) {
      const w = (underside ? -.5 : .5) * width;
      const p = at(x-w, front), q = at(x+w, front), r = at(x+w, rear), s = at(x-w, rear);
      paint(p, y + slope, color); paint(q, y + slope, color); paint(r, y, color);
      paint(p, y + slope, color); paint(r, y, color); paint(s, y, color);
    }
    if (thickness) {
      const fascia = glazed ? frame : thickness < slab ? steel : concrete;
      front(0, half*2, projection, head, head + thickness, fascia);
      deck(half*2, 0, projection, head + thickness, fascia);
      if (detailed) {
        for (const x of [-half, half]) wall(at(x, 0), at(x, projection), head, head + thickness, fascia);
        deck(half*2, 0, projection, head, soffit, true);
        front(0, half*2, projection + .012, head + thickness - .04, head + thickness, steel);
      }
    }
    if (!detailed) {
      front(0, 1.57, .09, base, head - .12, door);
      if (estimated) end.draw(0, 0);
      continue;
    }

    const w = Math.min(half - .045, tower ? 1.42 : 1.22);
    const ground = (x, z) => {
      const p = at(x, z);
      return elevation(p.x, -p.y) + (estimated ? base - terrain : 0);
    };
    // Only the raised pattern has a flight. Fit it to the ground at its foot;
    // a steep crossfall or a nearby return falls back to the shorter landing.
    const clear = d => !obstructed(outline, sides, index, middle, dir, out, w + .025, d + .04);
    const space = head - base >= 2.25 && w >= .96 && clear(depth);
    const foot = depth + .82;
    const corners = space ? [ground(-w, 0), ground(w, 0), ground(-w, depth), ground(w, depth)] : [];
    const highest = Math.max(paved ? end.peak + depth * end.slope : base, ...corners);
    const flight = space && type === 'raised' && (!paved || end.run > foot + .1);
    const low = flight ? ground(0, foot) : base;
    const raised = flight && head - low >= (estimated ? 2.48 : 2.46) && low >= base - .22
      && highest < low + .32 && clear(foot) && [-w, w].every(x => Math.abs(ground(x, foot) - low) <= .075
        && ground(x, depth) < low + .20 && ground(x, depth + .41) < low + .095);
    // Keep a low doorstep above the higher corner on modest longitudinal grades.
    // On a steep crossfall use only the framed opening.
    const lower = Math.min(terrain, ...corners, raised ? low : base) - .12;
    const stepTop = Math.max(base + .12, highest + .075);
    // Measure the exposed step on the low side of the paving, even where
    // the original ground is lower still. Never build a tall plinth there.
    const footLevel = estimated ? Math.min(base, ...corners) : lower + .12 + (base - terrain);
    const hasStep = raised || space && stepTop < head - (estimated ? 2.12 : 2.08)
      && stepTop - footLevel <= .33;
    const landing = raised ? low + .36 : hasStep ? stepTop : base;
    // Keep the steps against the landing. Omit an estimate that would leave
    // too little headroom under the first window or balcony.
    if (estimated) end.draw(raised ? foot : hasStep ? depth : 0, hasStep ? w : 0);

    // The frame keeps the same centre at both detail levels. Fill the space
    // between the side walls so stair glazing cannot show through the jambs.
    front(0, space ? w*2 - .025 : 1.95, .04, terrain, head, surround);
    front(0, 1.57, .09, base, head - .12, door);
    if (head - landing >= 2.08) {
      const compact = head - landing < 2.21;
      const lintel = Math.min(head - (compact ? .08 : .17), landing + 2.08);
      front(0, 1.51, .10, landing + .02, lintel + .025, shadow);
      front(.225, 1.01, .115, landing + .04, lintel, leaf, door);
      front(-.518, .42, .115, landing + .04, lintel, leaf, door);
      if (tower && head - lintel > .28) front(0, 1.46, .11, lintel + .055, head - .16, darkGlass, glass);
      if (glazed || tower) front(-.518, .32, .132, landing + .32, lintel - .09, darkGlass, glass);
      if (glazed) {
        front(.225, .82, .132, landing + .42, lintel - .09, darkGlass, glass);
        front(.225, .82, .14, landing + .95, landing + 1.01, frame);
      } else {
        // Pressed steel door with two recessed panels and a solid kick plate.
        for (const [bottom, top] of [[landing + .27, landing + .86], [landing + .97, lintel - .11]]) {
          front(.275, .75, .122, bottom, top, shadow);
          front(.275, .69, .13, bottom + .035, top - .03, door, leaf);
        }
      }
      front(.225, 1.01, .125, landing + .035, landing + .15, steel);
      front(-.19, .06, .13, landing + .93, landing + 1.28, frame);
      front(-.19, .04, .18, landing + .95, landing + 1.26, metal);
      for (const y of [.95, 1.23]) wall(at(-.19, .11), at(-.19, .18), landing + y, landing + y + .03, steel);
      // On an opaque door the narrow fixed leaf carries the entry phone.
      // Keep it off the glass on the other two patterns.
      const phone = glazed || tower ? -.86 : -.515;
      front(phone, .16, .14, landing + 1.12, landing + 1.49, frame);
      front(phone, .115, .15, landing + 1.17, landing + 1.30, metal);
      front(phone, .1, .15, landing + 1.39, landing + 1.435, glass);
      if (compact && thickness) deck(.34, .27, .39, head - .008, lamp, true);
      else if (!compact) front(0, .32, .095, head - .115, head - .045, lamp);
    }
    if (!space) continue;
    // An early open porch has a single windbreak. Later stairwells have
    // concrete returns, or just a slim frame inside an existing recess.
    const reach = hasStep ? returnDepth : .18;
    for (const side of [-1, 1]) {
      const edge = side * w, inner = side * Math.max(.94, w - (glazed ? .085 : .18));
      const end = open && side === 1 ? .18 : reach;
      const bottom = hasStep ? landing : lower;
      wall(at(inner, .02), at(inner, end), bottom, head, reveal, cheek);
      wall(at(inner, end), at(edge, end), bottom, head, cheek);
      wall(at(edge, end), at(edge, .01), bottom, head, cheek);
    }
    if (!hasStep) continue;
    function step(start, end, y, bottom) {
      deck(w*2, start, end, y, concrete);
      // Cast nosing across the full width. Split the face to avoid overlaying
      // a second strip on the riser.
      front(0, w*2, end, bottom, y - .035, riser);
      front(0, w*2, end, y - .035, y, concrete);
      for (const x of [-w, w]) wall(at(x, start), at(x, end), lower, y, riser);
    }
    step(0, depth, landing, raised ? landing - .12 : lower);
    const grate = Math.min(depth - .05, .76);
    deck(.82, .24, grate, landing + .009, frame);
    for (let i = 1; i < 5; i++) {
      const z = .24 + i * (grate - .24) / 5;
      deck(.78, z, z + .028, landing + .016, riser);
    }
    if (!raised) continue;
    step(depth, depth + .41, low + .24, low + .12);
    step(depth + .41, foot, low + .12, lower);
    for (const side of [-1, 1]) {
      const x = side * (w - .092);
      for (const z of [.62, depth - .055, foot - .055]) {
        const y = z < depth ? landing : low + .12;
        front(x, .05, z, y, y + .90, frame);
        for (const edge of [x - .025, x + .025]) wall(at(edge, z), at(edge, z + .05), y, y + .90, steel);
      }
      // An infill upright sits on each tread and terminates under the rail.
      for (const d of [.205, .615]) {
        const z = depth + d, y = low + (d < .41 ? .24 : .12);
        const rail = landing + .87 - d * .24 / .82;
        front(x, .03, z, y, rail, frame);
        wall(at(x, z), at(x, z + .03), y, rail, steel);
      }
      deck(.05, .62, depth, landing + .90, steel, false, x);
      deck(.05, depth, foot, landing + .90, steel, false, x, -.24);
      for (const h of [.48, .90]) {
        const y = landing + h;
        wall(at(x, .62), at(x, depth), y - .05, y, frame);
        wall(at(x, depth), at(x, foot), y - .05, y, frame, frame, -.24);
      }
    }
  }
}
