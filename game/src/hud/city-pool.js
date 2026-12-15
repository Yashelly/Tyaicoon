// The city line of a details view (game/README.md, 3.2): exactly one line, labelled with the city's name ("In Tyaicoon"), taken
// from a small pool for the kind of thing and rotating so that it does not repeat on consecutive selections. Pure functions over the
// `city` file of the facts bundle, so they run in node tests; nothing here names a city: the entries are written against the keys of
// docs/MUNICIPAL.md and an entry whose facts the bundle does not carry is simply not in the pool.
//
// Rotation: an entry related to a measure a line of the thing used is preferred (a route's length calls for the longest and shortest
// routes); otherwise the next in order, from an index derived from the feature id, so a thing is stable across sessions; never an entry
// seen in the last three views; a "right now" entry at most every third view.
import {number, plural, km, rankText, seriesAt, sumSeries} from './fact-text.js';

const v = fact => fact?.value;

// One entry: {id, measures, live, text, fact}. `c` is the city file ({city, districts}); `ctx`: {seconds, mode, district, routes}.
// A pool belongs to the kind: transit things get transit lines, streets street lines, buildings building and district lines; an address count
// never reaches a vehicle or a stop. Only a kind whose pool the bundle leaves empty falls back to the general one.
function general(c) {
  const city = c?.city ?? {}, out = [];
  const addr = city.addresses, streets = city.streets_with_addresses;
  if (v(addr) && v(streets)) out.push({id: 'addresses', measures: ['addresses', 'street'], text: `${number(v(addr))} addresses on ${number(v(streets))} streets`, fact: addr});
  out.push(...districtExtremes(c), ...mapEntries(c));
  return out;
}
function districtExtremes(c) {
  const districts = Object.entries(c?.districts ?? {}).map(([name, d]) => [name, v(d.addresses)]).filter(([, n]) => Number.isFinite(n));
  if (districts.length < 3) return [];
  const top = districts.reduce((a, b) => (b[1] > a[1] ? b : a)), low = districts.reduce((a, b) => (b[1] < a[1] ? b : a));
  return [{id: 'district_extremes', measures: ['district', 'addresses'], text: `${top[0]} has the most addresses of the ${districts.length} districts, ${number(top[1])}; ${low[0]} the fewest, ${number(low[1])}`, fact: c.districts[top[0]].addresses}];
}
function mapEntries(c) {
  const city = c?.city ?? {}, out = [];
  const tall = city.tallest_on_map;
  if (v(tall)?.floors) out.push({id: 'tallest', measures: ['floors'], text: `The tallest building on this map has ${plural(v(tall).floors, 'floor')}${v(tall).address ? `, on ${v(tall).address}` : ''}`, fact: tall});
  if (v(city.buildings_on_map)) out.push({id: 'buildings_on_map', measures: ['floors'], text: `${number(v(city.buildings_on_map))} buildings are modelled on this map so far`, fact: city.buildings_on_map});
  return out;
}

// Building and district lines: the district of the thing, with its rank where it is sharp, and what is on this map.
function buildings(c, {district} = {}) {
  const out = [...mapEntries(c)], d = district && c?.districts?.[district];
  if (d && v(d.buildings_registered)) out.push({id: 'district_buildings', measures: ['district'], text: `${district} has ${number(v(d.buildings_registered))} registered buildings`, fact: d.buildings_registered});
  if (d && v(d.platforms)) { const r = rankText(d.platforms.rank, 'districts'); out.push({id: 'district_platforms', measures: ['district', 'stops'], text: `${district} has ${plural(v(d.platforms), 'platform')}${r ? `, ${r}` : ''}`, fact: d.platforms}); }
  out.push(...districtExtremes(c));
  return out;
}

function transit(c, {seconds = 0, mode = null, routes = null} = {}) {
  const city = c?.city ?? {}, out = [];
  const modes = Object.keys(v(city.vehicles_out) ?? {});
  const peaks = v(city.peak_vehicles) ?? {};
  const word = m => (m === 'trolleybus' ? 'trolleybuses' : 'buses');
  const useModes = mode && modes.includes(mode) ? [mode] : modes;
  for (const m of useModes) {
    const now = seriesAt(v(city.vehicles_out)[m], seconds), peak = peaks[m];
    if (now !== null) out.push({id: `on_road_${m}`, measures: ['on_road', 'route_trips'], live: true, text: `${number(now)} ${word(m)} ${now === 1 ? 'is' : 'are'} scheduled to be on the road now`, fact: city.vehicles_out});
    if (peak) out.push({id: `peak_${m}`, measures: ['on_road'], text: `The timetable's peak for ${word(m)} is ${number(peak.vehicles)} on the road, at ${peak.at}`, fact: city.peak_vehicles});
  }
  if (!mode && modes.length > 1) {
    const total = seriesAt(sumSeries(modes.map(m => v(city.vehicles_out)[m])), seconds);
    if (total !== null) out.push({id: 'on_road_all', measures: ['on_road'], live: true, text: `${number(total)} buses and trolleybuses are scheduled to be on the road now`, fact: city.vehicles_out});
  }
  const rt = v(city.routes);
  if (rt && rt.bus !== undefined) out.push({id: 'routes', measures: ['routes', 'route_length'], text: `${plural(rt.bus, 'bus route')} and ${plural(rt.trolleybus ?? 0, 'trolleybus route')} run in the city`, fact: city.routes});
  const longest = v(city.longest_route), shortest = v(city.shortest_route);
  for (const m of useModes) {
    if (longest?.[m] && shortest?.[m]) out.push({id: `lengths_${m}`, measures: ['route_length'],
      text: `The longest ${m} route is the ${longest[m].ref}, ${km(longest[m].length_m)}; the shortest the ${shortest[m].ref}, ${km(shortest[m].length_m)}`, fact: city.longest_route});
  }
  // The busiest route of each mode, from the routes file (the one with the most trips on the service day).
  for (const m of useModes) {
    const best = Object.values(routes ?? {}).find(r => v(r?.mode) === m && r?.trips?.rank?.position === 1);
    if (best) out.push({id: `busiest_route_${m}`, measures: ['route_trips', 'route_length'], text: `The busiest ${m} route is the ${v(best.ref)}: ${number(v(best.trips))} trips a day`, fact: best.trips});
  }
  const busiest = v(city.busiest_platform);
  if (busiest?.departures) out.push({id: 'busiest_platform', measures: ['departures', 'stops'], text: `The busiest platform is ${busiest.name}: ${number(busiest.departures)} departures a day on ${plural(busiest.routes, 'route')}`, fact: city.busiest_platform});
  const name = v(city.busiest_stop_name);
  if (name?.departures) out.push({id: 'busiest_name', measures: ['departures', 'stops'], text: `${name.name} is the busiest stop name: ${number(name.departures)} departures a day across its platforms`, fact: city.busiest_stop_name});
  if (v(city.platforms) && v(city.stop_names)) out.push({id: 'platforms', measures: ['stops'], text: `${number(v(city.platforms))} platforms under ${number(v(city.stop_names))} stop names`, fact: city.platforms});
  if (v(city.trips)) out.push({id: 'trips', measures: ['route_trips', 'departures'], text: `The timetable has ${number(v(city.trips))} trips on the service day`, fact: city.trips});
  return out;
}

function streets(c) {
  const city = c?.city ?? {}, out = [];
  const most = v(city.most_addresses_street);
  if (most && v(city.streets_with_addresses)) out.push({id: 'most_addresses', measures: ['addresses', 'street'], text: `${number(v(city.streets_with_addresses))} streets have addresses; ${most.name} has the most, ${number(most.addresses)}`, fact: city.most_addresses_street});
  if (v(city.single_address_streets)) out.push({id: 'single_address', measures: ['addresses', 'street'], text: `${number(v(city.single_address_streets))} streets have a single address`, fact: city.single_address_streets});
  const addr = city.addresses;
  if (v(addr) && v(city.streets_with_addresses)) out.push({id: 'addresses', measures: ['addresses', 'street'], text: `${number(v(addr))} addresses on ${number(v(city.streets_with_addresses))} streets`, fact: addr});
  return out;
}

// The pool for a kind of thing. A kind whose pool the bundle leaves empty gets the general one (the report lists the keys it lacks).
export function poolFor(kind, c, ctx = {}) {
  let pool;
  if (kind === 'vehicle') pool = transit(c, ctx);
  else if (kind === 'stop') pool = transit(c, {...ctx, mode: null});
  else if (kind === 'street' || kind === 'bridge') pool = streets(c);
  else if (kind === 'building') { pool = buildings(c, ctx); if (pool.length < 4) pool = [...pool, ...general(c).filter(e => !pool.some(p => p.id === e.id))]; }
  else pool = [];
  return pool.length ? pool : general(c);
}

const hash = s => { let h = 2166136261; for (const ch of String(s)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return h >>> 0; };

// Rotation state of a session: the last three entries and the views since a "right now" entry.
export const newRotation = () => ({recent: [], sinceLive: 3, last: null});

// Chooses the entry for the selection `seed` (the feature id). The same selection asked again gets the same entry: the choice is
// remembered until another selection is made. `related`: measures the thing's lines used.
export function chooseCity(entries, rotation, {seed, related = []}) {
  if (!entries.length) return null;
  if (rotation.last?.seed === seed) return entries.find(e => e.id === rotation.last.id) ?? null;
  let candidates = entries.filter(e => !rotation.recent.includes(e.id));
  // Every entry was seen in the last three views (a small pool): the one seen longest ago, and never the one of the view just before.
  if (!candidates.length) {
    const others = entries.filter(e => e.id !== rotation.recent.at(-1));
    const age = e => rotation.recent.indexOf(e.id);   // 0 = seen longest ago
    candidates = others.length ? [others.sort((x, y) => age(x) - age(y))[0]] : entries;
  }
  if (rotation.sinceLive < 3) { const calm = candidates.filter(e => !e.live); if (calm.length) candidates = calm; }
  const linked = candidates.filter(e => e.measures?.some(m => related.includes(m)));
  const pool = linked.length ? linked : candidates;
  const entry = pool[hash(seed) % pool.length];
  rotation.recent.push(entry.id);
  while (rotation.recent.length > 3) rotation.recent.shift();
  rotation.sinceLive = entry.live ? 0 : rotation.sinceLive + 1;
  rotation.last = {seed, id: entry.id};
  return entry;
}
