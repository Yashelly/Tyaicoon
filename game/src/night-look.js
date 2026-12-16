// The readable night (docs/evidence/night-look/REPORT.md, once ?night=2): the night grade, window light by use and
// hour, and the night lighting inventory (docs/FIELDWORK.md). The default since 2026-12-11 (project's decision,
// integration/2026-12-11); ?night=1 keeps the earlier night for comparison. Comments elsewhere still say "?night=2"
// for this look.
// The scene may carry window_profiles and facades itself (harness/building_activity.py writes them on the next build);
// a scene built before that uses the city configuration bundled with the viewer, chosen by the configured clock site
// lying near the scene's centre, as city-clock.js does for the daylight profiles. The inventory catalog of the same
// city (configs/<city>-night-lighting.json, harness/night_lighting.py) is loaded only with ?night=2.
import {setSkyLook, setTwilightFloor} from './sun.js';
import {nightLook, setNightLook} from './building-light.js';

const configs = import.meta.env
  ? Object.entries(import.meta.glob('../../configs/*-building-activity.json', {eager: true, import: 'default'})) : [];
const catalogs = import.meta.env ? import.meta.glob('../../configs/*-night-lighting.json', {import: 'default'}) : {};

// Lit structures without a wall wash: bridge decks by outline ID, and points (monuments, towers, lit buildings
// outside the detailed tiles). Read by night-structures.js and the base layer.
export const nightStructures = {bridges: new Map(), points: [], records: [], ready: false};

export function nightLookVersion(params) {
  return params.get('night') === '1' ? 1 : 2;
}

const BANDS = {crown: 'crown', signage: 'signage'};
// One record of the catalog as a wall wash (building-light.js, architecture.js).
export function recordWash(record) {
  return {tint: record.tint, strength: record.strength, falloff: BANDS[record.lit] ?? record.falloff ?? 'even'};
}

export function splitCatalog(catalog) {
  const lit = new Map(), bridges = new Map(), points = [];
  for (const record of catalog?.records ?? []) {
    if (record.kind === 'bridge') {
      if (record.footprint) bridges.set(record.footprint, record);
    } else if (record.kind === 'building' && record.footprint) {
      lit.set(record.footprint, recordWash(record));
    } else if (record.point) {
      points.push(record);
    }
  }
  return {lit, bridges, points};
}

// A published atlas may predate a reviewed local lighting table. Only
// replace a dated table with a newer one for the same clock site.
export function windowProfiles(scene, bundled) {
  const local = bundled?.window_profiles, stored = scene.window_profiles;
  if (!stored) return local ?? null;
  const sameSite = ['latitude','longitude','timeZone'].every(key =>
    scene.clock?.[key] != null && scene.clock[key] === bundled?.clock?.[key]);
  if (sameSite && local?.reviewed > stored.reviewed) return local;
  return stored;
}

export async function applyNightLook(data, params) {
  if (nightLookVersion(params) !== 2) return false;
  setSkyLook(2);
  setTwilightFloor(params.get('twilight') !== '0');
  const [w, s, e, n] = data.bbox ?? [0, 0, 0, 0];
  const lon = (w + e) / 2, lat = (s + n) / 2;
  const [path, bundled] = configs.find(([, {clock}]) => clock && Math.abs(clock.longitude - lon) < 0.3 && Math.abs(clock.latitude - lat) < 0.3) ?? [];
  const load = path && catalogs[path.replace('-building-activity.json', '-night-lighting.json')];
  const catalog = load ? await load().catch(() => null) : null;
  const {lit, bridges, points} = splitCatalog(catalog);
  Object.assign(nightStructures, {bridges, points, records: catalog?.records ?? [], ready: true});
  setNightLook({window_profiles: windowProfiles(data, bundled),
    facades: {...bundled?.facades, ...data.facades}, lit});
  // Review aid: &tone=0 keeps the night grade without the follow-up 2 tone (roof saturation, darker grass).
  nightLook.tone = params.get('tone') !== '0';
  return true;
}
