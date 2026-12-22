// SPDX-License-Identifier: GPL-3.0-or-later
import {stationState} from './rail-service.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

// Distances follow the projected track, including its bends. Extrapolate at the ends
// so the entire consist remains on the same heading at terminal stops.
export function journeyPath(track, model) {
  const points = track.map(p => model.project(p)), edges = [], marks = [0];
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    const [x,z] = points[i-1], [ex,ez] = points[i];
    const d = Math.hypot(ex-x, ez-z);
    if (d > .001) {
      edges.push({x,z,dx:(ex-x)/d,dz:(ez-z)/d,start:length,end:length+d});
      length += d;
    }
    marks.push(length);
  }
  if (!edges.length) throw Error('Journey needs a track with positive length');
  function pose(distance) {
    const e = edges.find(e => distance <= e.end) ?? edges.at(-1);
    const x = e.x + e.dx * (distance-e.start), z = e.z + e.dz * (distance-e.start);
    return {x,z,y:model.elevation(x,z)+.34,yaw:Math.atan2(e.dx,e.dz)};
  }
  return {pose, marks, length};
}

// Integrate acceleration, cruise and braking. Fit the peak speed to the
// scheduled interval; an infeasible interval uses the minimum physical duration.
export function journeyMotion(distance, duration, elapsed, passingStart = false, passingEnd = false) {
  const a = passingStart ? Infinity : .55, b = passingEnd ? Infinity : .75, vmax = 33.3;
  if (distance <= 0) return 0;
  if (passingStart && passingEnd) return distance * clamp(elapsed / duration, 0, 1);
  const k = .5 / a + .5 / b;
  const peak = Math.min(vmax, Math.sqrt(distance / k));
  const minimum = distance / peak + k * peak;
  const total = Math.max(duration, minimum);
  const v = 2 * distance / (total + Math.sqrt(Math.max(0, total*total-4*k*distance)));
  const t = clamp(elapsed / Math.max(duration, .001), 0, 1) * total, up = v/a, down = v/b;
  if (t < up) return .5*a*t*t;
  if (t > total-down) return distance - .5*b*(total-t)**2;
  return clamp(v*(t-.5*up), 0, distance);
}

export function prepareJourneys(journeys, stations, model) {
  const byId = new Map(stations.map(s => [s.profile.id,s]));
  return journeys.flatMap(input => {
    const path = journeyPath(input.track, model);
    const stops = input.stops.map(stop => {
      const station = byId.get(stop.station);
      const call = station?.calls.find(c => String(c.number) === String(input.number) && station.profile.date === input.date);
      if (!call || !Number.isInteger(stop.at) || path.marks[stop.at] === undefined) return null;
      const at = path.marks[stop.at], yaw = path.pose(at).yaw;
      const side = (station.profile.side === -1 ? -1 : 1) *
        (Math.cos(wrap(yaw - station.centre.yaw)) < 0 ? -1 : 1);
      return {station,call,at,side};
    });
    if (stops.length < 2 || stops.some((s,i) => !s || (i && (s.at <= stops[i-1].at || s.call.arrival < stops[i-1].call.departure)))) return [];
    return [{number:String(input.number),date:input.date,consist:input.consist,path,stops}];
  });
}

export function journeyState(journey, time) {
  const {stops,path} = journey;
  if (time < stops[0].call.arrival || time > stops.at(-1).call.departure) return null;
  let index = 0;
  while (index < stops.length-1 && time > stops[index].call.departure) {
    const a = stops[index], b = stops[index+1];
    if (time < b.call.arrival) {
      const distance = a.at + journeyMotion(b.at-a.at, b.call.arrival-a.call.departure, time-a.call.departure, a.call.pass, b.call.pass);
      return {number:journey.number,date:journey.date,distance,total:path.length,phase:'En route',...path.pose(distance),stop:null,doorOpen:0};
    }
    index++;
  }
  const stop = stops[index];
  if (stop.call.pass) return {number:journey.number,date:journey.date,distance:stop.at,total:path.length,
    phase:'Passing',...path.pose(stop.at),stop:null,doorOpen:0};
  const local = stationState([stop.call], time, true, stop.station.profile);
  return {number:journey.number,date:journey.date,distance:stop.at,total:path.length,
    phase:local?.phase ?? 'At platform',...path.pose(stop.at),stop,doorOpen:local?.doorOpen ?? 0};
}

// Look across the consist from the boarding side. Sample a longer chord than
// the wheelbase so closely spaced switch nodes do not jerk the camera around.
export function rideCamera(trip, state, portrait, reducedMotion) {
  const d = state.distance;
  const from = trip.path.pose(d - 55), to = trip.path.pose(d + 55);
  const yaw = Math.atan2(to.x-from.x, to.z-from.z);
  const nearest = Math.min(...trip.stops.map(stop => Math.abs(stop.at-d)));
  const t = clamp(nearest / 150, 0, 1);
  const open = t*t*(3-2*t);
  const regional = trip.consist?.style === 'regional';
  const distance = (portrait ? (regional ? 128 : 72) : (regional ? 43 : 31)) + 7 * open;
  return {target:{x:state.x,y:state.y+1.6,z:state.z},distance,
    ...(!reducedMotion && {azimuth:yaw + trip.stops[0].side * (2.12 + .25*open), polar:1.16 - .43*open})};
}
