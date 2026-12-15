// yieldOutsideSweep (traffic/knot-corrections, B): helpers for where a car yields to a transit vehicle and whether it
// may enter a junction one is about to sweep. The swept area of a vehicle is its whole body through the movement:
// its current footprints, its published path ahead (3 m samples) and 0.5 m samples over the first 6 m, where the rear
// swing begins. Pure functions of collision indexes; traffic-drivers.js builds the indexes only with the flag on.
import {bodyOverlap} from './traffic-collisions.js';

export const SWEEP_CAP_M = 12;        // the yield point moves back at most one bus length
export const SWEEP_STEP_M = .5;
export const SWEEP_MIN_SPEED = .3;    // a vehicle slower than this does not hold a car out of a junction
export const SWEEP_MARGIN_S = 2;
export const SWEEP_ESCAPE_S = 30;     // after this long held, a vehicle this far from the overlap no longer holds it
export const SWEEP_ESCAPE_M = 25;

// Ids of the vehicles whose swept area the body overlaps (real overlap).
export function sweptIds(body, indexes) {
  const ids = new Set();
  for (const index of indexes) {
    if (!index) continue;
    const hits = index.hits;
    for (let i = 0, n = index.query(body); i < n; i++) if (bodyOverlap(body, hits[i], 0) > 0) ids.add(hits[i].id);
  }
  return ids;
}

// The last metre from `from` back (at most SWEEP_CAP_M, never behind `here`) at which bodyAt(m) lies outside every
// swept area. {metre: null} when the body at `here` is already inside one (the car does not yield there).
export function clearStopMetre(here, from, bodyAt, indexes) {
  if (sweptIds(bodyAt(here), indexes).size) return {metre: null, inside: true, capped: false};
  let s = Math.max(here, from);
  const floor = Math.max(here, from - SWEEP_CAP_M);
  while (s > floor && sweptIds(bodyAt(s), indexes).size) s -= SWEEP_STEP_M;
  const capped = s <= floor && s > here && sweptIds(bodyAt(s), indexes).size > 0;
  return {metre: Math.max(here, s), inside: false, capped};
}

// B2: does the car's clearance path (movementSweep samples {distance, body}) meet the published path of a vehicle
// moving faster than SWEEP_MIN_SPEED that reaches the overlap before the car has cleared it plus SWEEP_MARGIN_S?
// `waited` is how long the car has been held by this rule; after SWEEP_ESCAPE_S a vehicle at least SWEEP_ESCAPE_M
// from the overlap no longer holds it.
export function sweepArrival(path, carSpeed, waited, intents, heads) {
  if (!path.length) return {blocks: false, escape: false};
  const clearTime = (path.at(-1).distance ?? 0) / Math.max(carSpeed, 2) + SWEEP_MARGIN_S;
  let escape = false;
  const hits = intents.hits;
  for (const {body} of path) {
    for (let i = 0, n = intents.query(body); i < n; i++) {
      const b = hits[i], speed = heads.get(b.id)?.moving ?? 0;
      if (!(speed > SWEEP_MIN_SPEED) || bodyOverlap(body, b, 0) <= 0) continue;
      if ((b.aheadM ?? 0) / Math.max(speed, 1) >= clearTime) continue;
      if (waited >= SWEEP_ESCAPE_S && (b.aheadM ?? 0) >= SWEEP_ESCAPE_M) { escape = true; continue; }
      return {blocks: true, escape: false};
    }
  }
  return {blocks: false, escape};
}
