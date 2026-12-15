// Flight recorder for phone memory kills (game/README.md). The last tile events of this load (starts,
// builds, unloads, ceiling holds, each with the ceiling's estimate) are kept in sessionStorage next to the crash
// guard (device-profile.js). A WebContent kill leaves no pagehide, so after one the next load in the tab still finds
// the previous load's events and ?perf=1 shows them: what was building when the tab died, without a cable log.
// Whether sessionStorage survives a real kill is part of what this shows (it does if the panel appears).

import {citySettings} from './city-settings.js';
export const FLIGHT_KEY = citySettings.flightKey;
const KEY = FLIGHT_KEY;
const MB = bytes => Math.round((bytes ?? 0) / 1048576);

// storage: sessionStorage or a stand-in; limit: events kept; now: ms clock (Date.now, so times read across loads);
// build: this page's build ({commit, time}, build-id.js), kept with the events so a kill report names its build.
export function createFlightRecorder({storage = globalThis.sessionStorage, limit = 40, beatLimit = 60, now = () => Date.now(), build = null} = {}) {
  let previous = null;
  try {
    const raw = storage?.getItem(KEY);
    previous = raw ? JSON.parse(raw) : null;
  } catch { previous = null; }
  const log = {started: now(), build, events: [], beats: []};
  const write = () => { try { storage?.setItem(KEY, JSON.stringify(log)); } catch { /* full or blocked */ } };
  write();
  return {
    previous,
    started: log.started,
    events: () => log.events,
    // A compact event: type, key, MB figures of the tile and of the ceiling (estimate, pending, allowance, ceiling).
    record(event) {
      const entry = {t: now() - log.started, type: event.type, key: event.key};
      for (const name of ['bytes', 'predicted', 'total', 'pending', 'credit', 'load', 'ceiling']) {
        if (Number.isFinite(event[name])) entry[name] = MB(event[name]);
      }
      if (Number.isFinite(event.ms)) entry.ms = event.ms;
      if (typeof event.state === 'string') entry.state = event.state;
      log.events.push(entry);
      if (log.events.length > limit) log.events.shift();
      // Written at once: the event that matters is the last one before a kill, and a kill gives no later chance.
      write();
    },
    // Heartbeat (every 10 s from main.js): the trend of a long walk, which the last events alone do not show
    // (REPORT.md section 30). The last `beatLimit` beats are kept (ten minutes).
    beat(entry) {
      log.beats.push({t: now() - log.started, ...entry});
      if (log.beats.length > beatLimit) log.beats.shift();
      write();
    },
  };
}

// Text lines for the ?perf=1 panel shown on the load after a kill.
export function describeFlight(previous) {
  if (!previous?.events?.length) return ['previous load: no tile events kept'];
  const last = previous.events.at(-1);
  const clock = previous.started ? new Date(previous.started + last.t).toTimeString().slice(0, 8) : null;
  const build = previous.build?.commit ? ` (build ${previous.build.commit}${previous.build.time ? ` ${previous.build.time.slice(5, 16).replace('T', ' ')}Z` : ''})` : ' (build unknown)';
  const lines = [`previous load${build} ended unexpectedly; last tile event ${Math.round(last.t / 1000)} s after it started${clock ? ` (${clock})` : ''}`];
  const building = new Map();
  for (const e of previous.events) {
    if (e.type === 'start') building.set(e.key, e);
    if (e.type === 'built' || e.type === 'unload') building.delete(e.key);
  }
  if (building.size) lines.push(`building at the end: ${[...building.values()].map(e => `${e.key} ~${e.predicted} MB`).join(', ')}`);
  for (const e of previous.events.slice(-14)) {
    const figures = e.type === 'built' ? `${e.bytes} MB in ${e.ms} ms, tiles ${e.total} MB`
      : e.type === 'unload' ? `${e.bytes} MB`
        : e.type === 'cancel' ? `while ${e.state ?? 'loading'}`
        : `~${e.predicted} MB, load ${e.load}/${e.ceiling} MB (tiles ${e.total}, pending ${e.pending})`;
    lines.push(`${String(Math.round(e.t / 100) / 10).padStart(6)} s ${e.type.padEnd(6)} ${e.key} ${figures}`);
  }
  return lines;
}

// One line per heartbeat: what grew over the walk. Columns are documented in game/README.md.
export const BEAT_COLUMNS = 'time  tilesMB built/pending geo/tex/prog p90ms leafMs rebuilt(MB) cancels respawns holds heapMB  at  parents';
export function describeBeat(b) {
  const minutes = `${Math.floor(b.t / 60000)}:${String(Math.round(b.t / 1000) % 60).padStart(2, '0')}`;
  const where = b.lat != null ? ` ${b.lat.toFixed(4)},${b.lon.toFixed(4)} ${b.d}m` : '';
  return `${minutes.padStart(5)} ${String(b.tiles).padStart(4)} ${b.built}/${b.pending} ${b.geo}/${b.tex}/${b.programs} ` +
    `${b.p90 ?? '–'} ${b.leafMs ?? '–'} ${b.rebuilt}(${b.rebuiltMb}) ${b.cancels} ${b.respawns} ${b.holds} ${b.heap ?? '–'}${where}${b.parents ? ` ${b.parents}` : ''}`;
}
// The whole report as text, for "Copy report": events and heartbeats of the previous load.
export function flightReport(previous) {
  const lines = describeFlight(previous);
  if (previous?.beats?.length) lines.push('', 'heartbeat every 10 s:', BEAT_COLUMNS, ...previous.beats.map(describeBeat));
  lines.push('', 'all events:', ...(previous?.events ?? []).map(e => JSON.stringify(e)));
  return lines.join('\n');
}
