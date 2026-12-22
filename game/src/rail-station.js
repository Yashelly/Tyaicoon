// SPDX-License-Identifier: GPL-3.0-or-later
import {stationState, stationTrack, timetable} from './rail-service.js';
import {prepareJourneys, journeyState, rideCamera} from './rail-journey.js';
import {createRailDmu} from './rail-dmu.js';
import {createRailTrain} from './rail-train.js';
import {createRailPeople} from './rail-people.js';
import {createRailPlatform} from './rail-platform.js';
import './rail-station.css';

function hhmm(t) {
  return [Math.floor(t / 3600), Math.floor(t / 60) % 60].map(n => String(n).padStart(2, '0')).join(':');
}

function board(watch, focus, follow, rideJourney, findJourney) {
  const panel = document.createElement('section');
  panel.className = 'rail-board';
  panel.setAttribute('aria-label', 'Railway station');
  panel.innerHTML = `<button type="button" class="rail-toggle" aria-expanded="false">
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
      <rect x="5" y="3" width="14" height="15" rx="4"/><path d="M5 11h14M12 3v8M9 18l-3 4m9-4 3 4M8 14.5h2m4 0h2"/>
    </svg><strong></strong><span></span></button>
    <div class="rail-sheet" hidden><div class="rail-date"></div><div class="rail-list"></div>
    <button class="rail-follow" type="button" hidden>Follow train</button>
    <button class="rail-focus" type="button">View platform</button>
    <small></small></div>`;
  const button = panel.querySelector('.rail-toggle'), sheet = panel.querySelector('.rail-sheet');
  const list = panel.querySelector('.rail-list'), label = button.querySelector('span');
  const ride = panel.querySelector('.rail-follow');
  ride.onclick = () => { expand(false); follow(); };
  let previous, active;
  function expand(on) {
    button.setAttribute('aria-expanded', String(on));
    sheet.hidden = !on;
    if (on) {
      const row = list.querySelector('.is-current');
      list.scrollTop = row ? Math.max(0, row.offsetTop - list.offsetTop - 36) : 0;
    }
  }
  button.onclick = () => expand(sheet.hidden);
  panel.querySelector('.rail-focus').onclick = () => { expand(false); focus(); };
  panel.onkeydown = event => {
    if (event.key === 'Escape') { expand(false); button.focus(); event.stopPropagation(); }
  };
  document.body.append(panel);
  function paint(station, state, time, matches, visible, following) {
    panel.hidden = !station;
    if (!station) { expand(false); return; }
    ride.hidden = !visible;
    ride.textContent = following ? 'Stop following' : 'Follow train';
    if (station !== previous) {
      previous = station;
      const {profile} = station;
      const calls = station.calls.filter(c => !c.pass);
      button.querySelector('strong').textContent = profile.name;
      panel.querySelector('.rail-date').textContent = profile.date + ' · Scheduled service';
      panel.querySelector('small').textContent = profile.source + '. ' + (profile.evidence ?? 'Modeled passengers and train movements.');
      list.replaceChildren(...calls.map(call => {
        const row = document.createElement('div');
        row.className = 'rail-row';
        const watchButton = document.createElement('button');
        watchButton.type = 'button';
        watchButton.className = 'rail-watch';
        const arrival = call.kind === 'terminal' || (!call.kind && call.estimatedDeparture);
        const text = hhmm(arrival ? call.arrival : call.departure);
        for (const value of [text, call.number, arrival ? 'From ' + (call.origin ?? call.destination) : 'To ' + call.destination, 'Watch']) {
          const field = document.createElement('span');
          field.textContent = value;
          watchButton.append(field);
        }
        watchButton.onclick = () => { expand(false); watch(call); };
        row.append(watchButton);
        const journey = findJourney(station, call);
        if (journey) {
          const rideButton = document.createElement('button');
          rideButton.type = 'button';
          rideButton.className = 'rail-ride';
          rideButton.textContent = 'Ride';
          const start = journey.stops[0].station.profile.name;
          const end = journey.stops.at(-1).station.profile.name;
          rideButton.title = start + ' → ' + end;
          if (start !== (call.origin ?? start) || end !== call.destination) {
            const route = document.createElement('small');
            route.textContent = 'Ride ' + start + ' → ' + end;
            watchButton.children[2].append(route);
          }
          rideButton.setAttribute('aria-label', 'Ride train ' + call.number);
          rideButton.onclick = () => { expand(false); rideJourney(journey); };
          row.append(rideButton);
        }
        return row;
      }));
      active = undefined;
    }
    const next = matches ? station.calls.find(c => !c.pass && c.departure >= time) : null;
    const value = state ? state.number + ' · ' + state.phase : next ?
      'Next ' + hhmm(next.estimatedDeparture ? next.arrival : next.departure) : 'Timetable';
    if (value !== label.textContent) label.textContent = value;
    const current = state?.number ?? next?.number ?? null;
    if (active !== current) {
      active = current;
      const index = station.calls.filter(c => !c.pass).findIndex(c => c.number === current);
      for (const [i,row] of [...list.children].entries()) row.classList.toggle('is-current', i === index);
      if (index >= 0) list.scrollTop = Math.max(0, list.children[index].offsetTop - 38);
    }
  }
  panel.hidden = true;
  return {paint, open: () => expand(true), dispose: () => panel.remove()};
}

export function createRailLayer({profiles, journeys = [], scene, model, clock, controls, phone, showBoard, reducedMotion}) {
  const stations = profiles.map(profile => {
    const track = stationTrack(profile, model);
    return {profile, track, centre:track.pose(0), calls:timetable(profile)};
  });
  const trips = prepareJourneys(journeys, stations, model);
  const findJourney = (station, call) => trips.find(j => j.date === station.profile.date &&
    j.number === String(call.number) && j.stops.some(s => s.station === station));
  for (const station of stations) station.localCalls = station.calls.filter(c => !findJourney(station,c));
  let current, train, people, platform, lastSecond, lastDate, snapshot;
  let journeyTrain, journeyOwner, journeyProfile, followedTrip, watchedTrip, followTime;
  let following = false;
  function cancelFollow() { following = false; watchedTrip = null; followedTrip = null; followTime = null; lastSecond = null; }
  controls.addEventListener('input', cancelFollow);
  function focus() {
    cancelFollow();
    const {centre:p, profile} = current;
    const side = profile.side, dx = Math.sin(p.yaw), dz = Math.cos(p.yaw);
    const scale = phone ? 2 : 1;
    const [x,y,z] = profile.cameraOffset ?? [side*dz*28 - dx*23, 12, -side*dx*28 - dz*23];
    controls.moveTo({x:p.x + scale*x, y:p.y+scale*y, z:p.z + scale*z},
      {x:p.x, y:p.y+1.6, z:p.z}, {instant:reducedMotion});
  }
  function watch(call) {
    focus();
    watchedTrip = findJourney(current, call);
    const first = watchedTrip?.stops[0].call;
    clock.playAt(current.profile.date, Math.max(first?.arrival ?? 0, call.arrival - 12));
  }
  function follow() {
    if (following) { cancelFollow(); return; }
    if (journeyOwner && snapshot?.journey) {
      followedTrip = journeyOwner;
      followTime = clock.localSeconds();
    } else if (!snapshot?.visible) return;
    following = true;
    lastSecond = null;
  }
  function rideJourney(journey) {
    cancelFollow();
    followedTrip = journey;
    following = true;
    const first = journey.stops[0].call;
    clock.playAt(journey.date, first.arrival, 8);
    followTime = first.arrival;
    lastSecond = null;
  }
  const ui = showBoard ? board(watch, focus, follow, rideJourney, findJourney) : null;
  function pick(ray, distance = Infinity, featureId) {
    if (!ui || !current) return false;
    const roots = [platform.group];
    if (journeyTrain?.group.visible) {
      journeyTrain.group.traverse(o => { if (o.isInstancedMesh) o.computeBoundingSphere(); });
      roots.push(journeyTrain.group);
    }
    if (train.group.visible) {
      // The instances move in world coordinates. Refresh the bounds only on a tap.
      train.group.traverse(o => { if (o.isInstancedMesh) o.computeBoundingSphere(); });
      roots.push(train.group);
    }
    const hit = ray.intersectObjects(roots,true)[0];
    if ((hit && hit.distance <= distance + .1) || (featureId && current.profile.building === featureId)) {
      ui.open();
      return true;
    }
    return false;
  }
  function clear() {
    people?.dispose();
    train?.dispose();
    platform?.dispose();
    train = people = platform = current = snapshot = lastSecond = lastDate = null;
  }
  function journeyStats({number,date,distance,total,x,y,z,phase}) {
    return {number,date,distance,total,x,y,z,phase};
  }
  function tick(camera) {
    const time = clock.localSeconds(), date = clock.serviceDate();
    // Only the closest active journey needs a rendered consist. A ride pins its own
    // service while the camera crosses areas far from a station.
    let trip, tripState, best = phone ? 650 : 1000;
    for (const candidate of trips) {
      if (candidate.date !== date) continue;
      const state = journeyState(candidate, time);
      if (!state) continue;
      const d = Math.hypot(state.x-controls.target.x, state.z-controls.target.z);
      if (candidate === followedTrip || (!followedTrip && candidate === watchedTrip) || d < best) {
        trip = candidate; tripState = state; best = d;
        if (candidate === followedTrip || (!followedTrip && candidate === watchedTrip)) break;
      }
    }
    if (following && followedTrip && (!tripState || trip !== followedTrip)) {
      const end = followedTrip.stops.at(-1), departure = end.call.departure;
      const naturalEnd = date === followedTrip.date && followTime !== null &&
        followTime <= departure && time >= departure && time-followTime <= 20;
      if (naturalEnd) {
        clock.playAt(date, departure, 1);
        const p = end.station.centre;
        controls.flyTo({target:{x:p.x,y:p.y+1.6,z:p.z}}, {instant:true});
      }
      cancelFollow();
    }
    let nearest, range = phone ? 480 : 850;
    for (const station of stations) {
      const d = Math.hypot(station.centre.x-controls.target.x, station.centre.z-controls.target.z);
      if (d < range) { range = d; nearest = station; }
    }
    if (!nearest && following && followedTrip) {
      nearest = [...followedTrip.stops].reverse().find(s => s.at <= tripState.distance)?.station ??
        followedTrip.stops[0].station;
    }
    let changed = false;
    if (nearest !== current) {
      clear();
      current = nearest;
      changed = true;
      if (!current) ui?.paint(null);
      else {
        const args = {scene, profile:current.profile, pose:current.track.pose, phone};
        current.centre = current.track.pose(0);
        platform = createRailPlatform(args);
        train = args.profile.consist?.style === 'dmu' && args.profile.consist.cars === 1
          ? createRailDmu(args) : createRailTrain(args);
        people = createRailPeople(args);
      }
    }
    if (current && Math.abs(current.track.pose(0).y - current.centre.y) > .04) {
      current.centre = current.track.pose(0);
      platform.dispose();
      platform = createRailPlatform({scene,profile:current.profile,pose:current.track.pose});
      changed = true;
    }
    if (trip !== journeyOwner) {
      journeyTrain?.dispose();
      journeyTrain = journeyProfile = null;
      journeyOwner = trip;
      changed = true;
      if (trip) {
        journeyProfile = {...trip.stops[0].station.profile,
          consist:trip.consist ?? trip.stops[0].station.profile.consist};
        const args = {scene, profile:journeyProfile, phone};
        journeyTrain = journeyProfile.consist?.style === 'dmu' && journeyProfile.consist.cars === 1
          ? createRailDmu(args) : createRailTrain(args);
      }
    }
    if (tripState) {
      journeyProfile.side = tripState.stop?.side ?? journeyProfile.side;
      journeyTrain.update(d => trip.path.pose(tripState.distance + d), tripState.doorOpen, true, 1);
    }
    if (following && followedTrip && tripState) {
      followTime = time;
      controls.flyTo(rideCamera(trip, tripState, camera.aspect < .85, reducedMotion), {instant:true});
    }
    if (!current) {
      snapshot = {time,date,following,visible:!!tripState,journey:tripState ? journeyStats(tripState) : null};
      return Boolean(changed || tripState);
    }
    const {track, calls, centre, profile} = current;
    const detail = Math.hypot(centre.x-camera.position.x, centre.z-camera.position.z, centre.y-camera.position.y) < (phone ? 180 : 260);
    // A continuous journey owns all its calls, including when it is off screen.
    const localCalls = current.localCalls;
    const localState = stationState(localCalls, time, date === profile.date, profile);
    const stop = tripState?.stop?.station === current ? tripState.stop : null;
    const state = stop ? {...stop.call, time, offset:0, doorOpen:tripState.doorOpen, phase:tripState.phase} : localState;
    const enRoute = following && tripState && !stop;
    const nextStop = enRoute && (trip.stops.find(s => s.at > tripState.distance) ?? trip.stops.at(-1));
    const status = enRoute ? {number:trip.number, phase:'→ ' + nextStop.station.profile.name} : state;
    const half = (profile.consist?.length_m ?? 40) / 2;
    const visible = !!localState && localState.offset > track.start-half && localState.offset < track.end+half;
    if (following && !followedTrip && (!visible || snapshot?.state?.number !== state?.number)) cancelFollow();
    if (following && !followedTrip && state) {
      const p = track.pose(state.offset);
      controls.flyTo({target:{x:p.x,y:p.y+1.6,z:p.z},distance:phone ? 46 : 36}, {instant:true});
    }
    if (visible || snapshot?.visible || changed) {
      train.update(d => track.pose(d + (localState?.offset ?? 0)), localState?.doorOpen, visible, localState?.direction);
    }
    // Waiting and dispersal are local to the station even as a connected train
    // approaches or leaves it. A pass has no passengers or door activity.
    const peopleState = state ?? (detail && date === profile.date ?
      stationState(calls, time, true, profile) : null);
    if (peopleState || snapshot?.people?.total) people.update(track.pose, peopleState, detail && !!peopleState);
    if (lastSecond !== Math.floor(time) || lastDate !== date || changed || snapshot?.following !== following) {
      ui?.paint(current, status, time, date === profile.date, visible || !!tripState, following);
      lastSecond = Math.floor(time);
    }
    lastDate = date;
    snapshot = {id:profile.id, time, date, detail, visible:visible || !!tripState, following, state, people:people.counts,
      calls:calls.length, journey:tripState ? journeyStats(tripState) : null};
    return Boolean(changed || visible || tripState || (detail && state));
  }
  return {tick, pick, get tracking() { return following; }, ride(number) {
    const journey = trips.find(j => j.number === String(number));
    if (!journey) return false;
    rideJourney(journey);
    return true;
  }, stats:()=>snapshot, dispose() {
    controls.removeEventListener('input', cancelFollow);
    cancelFollow();
    clear();
    journeyTrain?.dispose();
    ui?.dispose();
  }};
}
