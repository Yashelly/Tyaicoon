// Oncoming-lane admission for a turning scheduled vehicle (traffic/knot-corrections, flag `busAdmission`).
//
// A bus or trolleybus that turns across lanes running against its own direction may start across them only when it
// can finish: its whole body, 2 m beyond the far side of those lanes, must be free of every other body. Otherwise it
// waits with its front before the first such lane, like at a red light (the caller limits the step; the trip keeps
// its own clock and is never hidden, moved along its route or dropped). Once any part of the body is on such a lane
// the rule no longer applies: a vehicle already across finishes its movement.
//
// The rule is local: it reads the vehicle's own path ahead (samples 3 m apart, already built for intents) and the
// lanes those samples cover, so its cost per step is bounded by the path horizon, not by the size of the city.

export const ADMISSION_TURN_DEG = 45;      // only a junction movement: the path ahead turns at least this much
export const ADMISSION_AGAINST_DEG = 120;  // a lane against the vehicle's heading by more than this is "oncoming"
export const ADMISSION_EXIT_M = 2;         // free room beyond the oncoming lanes
export const ADMISSION_CLAIM_S = 45;       // after this long waiting, the vehicle keeps its full intent horizon
export const ADMISSION_HORIZON_M = 48;     // path read ahead for the rule

const cosAgainst = Math.cos(ADMISSION_AGAINST_DEG * Math.PI / 180);
const cosTurn = Math.cos(ADMISSION_TURN_DEG * Math.PI / 180);

// Group path bodies (each {aheadM, part, ...}) into samples in order of distance ahead.
export function pathSamples(path) {
  const byAhead = new Map();
  for (const body of path) {
    let list = byAhead.get(body.aheadM);
    if (!list) byAhead.set(body.aheadM, list = []);
    list.push(body);
  }
  return [...byAhead.entries()].sort((a, b) => a[0] - b[0])
    .map(([aheadM, bodies]) => ({aheadM, bodies: bodies.sort((a, b) => (a.part ?? 0) - (b.part ?? 0))}));
}

// True when a row's lane at its metre runs against the body heading by more than ADMISSION_AGAINST_DEG.
export function rowAgainst(row, body, laneTangent) {
  if (!row?.lane) return false;
  const t = laneTangent(row.lane, row.m);
  return t.dx * body.dx + t.dz * body.dz < cosAgainst;
}

// The distance (metres along the route from the current front) the vehicle may advance, or Infinity when the rule
// does not restrict it.
//   front:      the current front body
//   rowsNow:    the vehicle's current lane rows
//   samples:    pathSamples(path ahead)
//   occupancy:  bodies -> lane rows those bodies cover (laneOccupancy)
//   laneTangent:(lane, m) -> {dx, dz}
//   occupied:   body -> true when another body (car or other vehicle) overlaps it
export function admissionAllowance({front, rowsNow, samples, occupancy, laneTangent, occupied}) {
  if (!front || !samples.length) return Infinity;
  // A junction movement: the path ahead turns by at least ADMISSION_TURN_DEG somewhere within the horizon.
  if (!samples.some(s => s.bodies[0].dx * front.dx + s.bodies[0].dz * front.dz < cosTurn)) return Infinity;
  // Already on an oncoming lane: finish the movement.
  if (rowsNow.some(row => rowAgainst(row, front, laneTangent))) return Infinity;
  const against = s => occupancy(s.bodies).some(row => s.bodies.some(body => rowAgainst(row, body, laneTangent)));
  let first = -1;
  for (let i = 0; i < samples.length; i++) if (against(samples[i])) { first = i; break; }
  if (first < 0) return Infinity;
  let clear = -1;
  for (let i = first + 1; i < samples.length; i++) if (!against(samples[i])) { clear = i; break; }
  // The far side lies beyond the horizon: the rule cannot judge it and does not hold the vehicle.
  if (clear < 0) return Infinity;
  // Exit room: the whole body at the first clear sample, and pushed on to ADMISSION_EXIT_M beyond it, free of
  // every other body. Without it the front stops at the last sample before the oncoming lanes.
  const stopAt = first > 0 ? samples[first - 1].aheadM : 0;
  const reach = samples[clear].aheadM + ADMISSION_EXIT_M;
  for (let i = clear; i < samples.length && samples[i].aheadM <= reach + 1e-9; i++)
    if (samples[i].bodies.some(occupied)) return stopAt;
  const pushed = reach - samples[clear].aheadM;
  if (samples[clear].bodies.some(body => occupied({...body, x: body.x + body.dx * pushed, z: body.z + body.dz * pushed})))
    return stopAt;
  return Infinity;
}
