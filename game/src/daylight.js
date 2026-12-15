import {sunDirection} from './sun.js';

// Snapshot columns are UTC, global horizontal, direct normal and diffuse horizontal W/m².
export function radiationAt(rows, instant) {
  let previous;
  for (const [utc, ...values] of rows ?? []) {
    const time = Date.parse(utc);
    if (time > instant) {
      if (previous && time - previous.time === 3600000) {
        const fraction = (instant - previous.time) / 3600000;
        return previous.values.map((v, i) => v + fraction * (values[i] - v));
      }
      break;
    }
    previous = {time, values};
  }
  return previous && instant - previous.time < 3600000 ? previous.values : null;
}

// Crossings of the standard apparent upper-limb horizon during this civil day.
export function solarEvents(start, end, lat, lon) {
  const events = {};
  const above = time => sunDirection(time, lat, lon).geometricElevation >= -0.833;
  let previous = start, up = above(start);
  for (let t = start; t < end;) {
    t = Math.min(end, t + 600000);
    const next = above(t);
    if (next !== up) {
      let lo = previous, hi = t;
      while (hi - lo > 1000) {
        const mid = (lo + hi) / 2;
        if (above(mid) === up) lo = mid;
        else hi = mid;
      }
      events[next ? 'rise' : 'set'] = hi;
    }
    previous = t;
    up = next;
  }
  return events;
}
