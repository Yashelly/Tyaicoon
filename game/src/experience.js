// The experience block of a scene manifest (game/README.md, game/README.md): home view, camera
// bounds, zoom range and opening hour. The harness writes it (harness/experience.py) with defaults derived from
// the data and overrides from the city configuration. Scenes built before the block existed get the same
// generic derivation here, so every scene opens in 3D. Nothing in this file names a place.

export const EXPERIENCE_VERSION = 1;
const FOV_DEG = 42;
const rad = Math.PI / 180;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// Bearing in degrees clockwise from north from one [lon, lat] to another (local flat approximation).
export function bearing(from, to) {
  const dx = (to[0] - from[0]) * Math.cos((from[1] + to[1]) / 2 * rad);
  const dy = to[1] - from[1];
  return ((Math.atan2(dx, dy) / rad) % 360 + 360) % 360;
}

function insideBbox([lon, lat], [w, s, e, n]) {
  return lon >= w && lon <= e && lat >= s && lat <= n;
}

// Home view from the data alone: the first landmark inside the scene (looking the way its curated camera
// looks), otherwise the centre of the scene, looking north.
export function derivedHome(data, extent) {
  const bbox = data.bbox;
  const landmark = (data.landmarks ?? []).find(l => Number.isFinite(l.lon) && insideBbox([l.lon, l.lat], bbox));
  const distance = clamp(extent * 0.2, 250, 1500);
  if (landmark) {
    const camera = landmark.camera ?? {};
    const look = camera.look_at ?? [landmark.lon, landmark.lat];
    const heading = camera.eye ? bearing(camera.eye, look) : 0;
    return {lon: look[0], lat: look[1], distance_m: distance, heading_deg: heading, tilt_deg: 55, source: `derived: first landmark (${landmark.id})`};
  }
  return {lon: (bbox[0] + bbox[2]) / 2, lat: (bbox[1] + bbox[3]) / 2, distance_m: distance, heading_deg: 0, tilt_deg: 55,
    source: 'derived: centre of the scene bbox'};
}

// Resolve the block into scene metres. `project([lon, lat]) -> [x, z]` is the scene projection.
export function resolveExperience(data, project, {aspect = 16 / 10} = {}) {
  const block = data.experience?.version === EXPERIENCE_VERSION ? data.experience : null;
  const bbox = block?.bounds?.bbox ?? data.bbox;
  const corners = [[bbox[0], bbox[1]], [bbox[2], bbox[3]]].map(project);
  const bounds = {
    minX: Math.min(corners[0][0], corners[1][0]), maxX: Math.max(corners[0][0], corners[1][0]),
    minZ: Math.min(corners[0][1], corners[1][1]), maxZ: Math.max(corners[0][1], corners[1][1]),
  };
  const width = bounds.maxX - bounds.minX, depth = bounds.maxZ - bounds.minZ;
  const extent = Math.max(width, depth);
  // Whole bounds in view from straight above, with a little room.
  const halfFov = FOV_DEG / 2 * rad;
  const fits = Math.max(depth / 2, width / 2 / Math.max(0.3, aspect)) / Math.tan(halfFov) * 1.15;
  const zoom = block?.zoom ?? {};
  const minDistance = zoom.min_distance_m ?? 6;
  const maxDistance = Math.max(minDistance * 4, zoom.max_distance_m ?? fits);
  const strategicDistance = zoom.strategic_distance_m ?? clamp(maxDistance * 0.5, Math.min(6000, maxDistance), 20000);
  const home = block?.home ?? derivedHome(data, extent);
  const [x, z] = project([home.lon, home.lat]);
  return {
    source: block ? 'manifest' : 'derived in the viewer (scene has no experience block)',
    bounds,
    boundsMargin: clamp(extent * 0.04, 150, 1500),
    minDistance,
    maxDistance,
    strategicDistance,
    home: {
      target: {x, z},
      distance: clamp(home.distance_m, minDistance, maxDistance),
      azimuth: -(home.heading_deg ?? 0) * rad,
      polar: clamp(home.tilt_deg ?? 55, 0, 89) * rad,
      source: home.source ?? (block ? 'manifest' : 'derived'),
    },
    defaultHour: /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(block?.default_hour ?? '') ? block.default_hour : null,
  };
}
