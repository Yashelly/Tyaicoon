// SPDX-License-Identifier: GPL-3.0-or-later
import {stationState, stationTrack, timetable} from './rail-service.js';
import {createRailDmu} from './rail-dmu.js';
import {createRailTrain} from './rail-train.js';
import {createRailPeople} from './rail-people.js';
import {createRailPlatform} from './rail-platform.js';
import './rail-station.css';

function hhmm(t) {
  return [Math.floor(t / 3600), Math.floor(t / 60) % 60].map(n => String(n).padStart(2, '0')).join(':');
}

function board(watch, focus, follow) {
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
      const {profile, calls} = station;
      button.querySelector('strong').textContent = profile.name;
      panel.querySelector('.rail-date').textContent = profile.date + ' · Scheduled service';
      panel.querySelector('small').textContent = profile.source + '. ' + (profile.evidence ?? 'Modeled passengers and train movements.');
      list.replaceChildren(...calls.map(call => {
        const row = document.createElement('button');
        row.type = 'button';
        const arrival = call.kind === 'terminal' || call.estimatedDeparture;
        const text = hhmm(arrival ? call.arrival : call.departure);
        for (const value of [text, call.number, arrival ? 'From ' + (call.origin ?? call.destination) : 'To ' + call.destination, 'Watch']) {
          const field = document.createElement('span');
          field.textContent = value;
          row.append(field);
        }
        row.onclick = () => { expand(false); watch(call); };
        return row;
      }));
      active = undefined;
    }
    const next = matches ? station.calls.find(c => c.departure >= time) : null;
    const value = state ? state.number + ' · ' + state.phase : next ?
      'Next ' + hhmm(next.estimatedDeparture ? next.arrival : next.departure) : 'Timetable';
    if (value !== label.textContent) label.textContent = value;
    const current = state?.number ?? next?.number ?? null;
    if (active !== current) {
      active = current;
      const index = station.calls.findIndex(c => c.number === current);
      for (const [i,row] of [...list.children].entries()) row.classList.toggle('is-current', i === index);
      if (index >= 0) list.scrollTop = index * 36;
    }
  }
  panel.hidden = true;
  return {paint, open: () => expand(true), dispose: () => panel.remove()};
}

export function createRailLayer({profiles, scene, model, clock, controls, phone, showBoard, reducedMotion}) {
  const stations = profiles.map(profile => {
    const track = stationTrack(profile, model);
    return {profile, track, centre:track.pose(0), calls:timetable(profile)};
  });
  let current, train, people, platform, last, lastSecond, lastDate, snapshot;
  let following = false;
  function cancelFollow() { following = false; lastSecond = null; }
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
    clock.playAt(current.profile.date, call.arrival - 12);
  }
  function follow() {
    if (following) { cancelFollow(); return; }
    if (!snapshot?.visible) return;
    following = true;
    last = lastSecond = null;
  }
  const ui = showBoard ? board(watch, focus, follow) : null;
  function pick(ray, distance = Infinity, featureId) {
    if (!ui || !current) return false;
    const roots = [platform.group];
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
    cancelFollow();
    people?.dispose();
    train?.dispose();
    platform?.dispose();
    train = people = platform = current = snapshot = last = lastSecond = lastDate = null;
  }
  function tick(camera) {
    let nearest, range = phone ? 480 : 850;
    for (const station of stations) {
      const d = Math.hypot(station.centre.x-controls.target.x, station.centre.z-controls.target.z);
      if (d < range) { range = d; nearest = station; }
    }
    let changed = false;
    if (nearest !== current) {
      clear();
      current = nearest;
      changed = true;
      if (!current) ui?.paint(null);
      else {
        const args = {scene, profile:current.profile, pose:current.track.pose, phone};
        platform = createRailPlatform(args);
        train = args.profile.consist?.style === 'dmu' && args.profile.consist.cars === 1
          ? createRailDmu(args) : createRailTrain(args);
        people = createRailPeople(args);
      }
    }
    if (!current) return changed;
    const {track, calls, centre, profile} = current;
    const time = clock.localSeconds(), date = clock.serviceDate();
    const detail = Math.hypot(centre.x-camera.position.x, centre.z-camera.position.z, centre.y-camera.position.y) < (phone ? 180 : 260);
    if (last === time && lastDate === date && snapshot?.detail === detail) return changed;
    const state = stationState(calls, time, date === profile.date, profile);
    const half = (profile.consist?.length_m ?? 40) / 2;
    const visible = !!state && state.offset > track.start-half && state.offset < track.end+half;
    if (following && (!visible || snapshot?.state?.number !== state.number)) cancelFollow();
    if (following) {
      const centre = track.pose(state.offset);
      controls.flyTo({target:{x:centre.x,y:centre.y+1.6,z:centre.z},distance:phone ? 54 : 31}, {instant:true});
    }
    const animate = visible || snapshot?.visible || (detail && !!state) || snapshot?.people?.total;
    if (animate || changed) {
      train.update(d => track.pose(d + state.offset), state?.doorOpen, visible, state?.direction);
      people.update(track.pose, state, detail && !!state);
    }
    if (lastSecond !== Math.floor(time) || lastDate !== date) {
      ui?.paint(current, state, time, date === profile.date, visible, following);
      lastSecond = Math.floor(time);
    }
    last = time;
    lastDate = date;
    snapshot = {id:profile.id, time, date, detail, visible, following, state, people:people.counts, calls:calls.length};
    return Boolean(changed || animate);
  }
  return {tick, pick, stats:()=>snapshot, dispose() {
    controls.removeEventListener('input', cancelFollow);
    clear();
    ui?.dispose();
  }};
}
