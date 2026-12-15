// Sun position, shadow-direction quantisation and sky lighting as functions of sun elevation.
// Pure functions without three.js so they run in node tests and in a worker.
//
// Game frame: x east, y up, z south (geometry.js projects north to -z). `vector` points from the
// ground towards the sun, which is what DirectionalLight.position expects relative to its target.
// Latitude and longitude come from the city configuration or the scene bbox; nothing here is
// specific to one city.

const rad = Math.PI / 180;
const deg = 180 / Math.PI;
const wrap360 = value => ((value % 360) + 360) % 360;

// NOAA Solar Calculator (Meeus, "Astronomical Algorithms", low-precision solar coordinates).
// Accuracy is about 0.01° for years 1800–2100, well inside the 0.1° the shadows need.
// `date` is a Date or epoch milliseconds (UTC instant; civil time zones are the caller's concern).
export function sunDirection(date, latitudeDeg, longitudeDeg) {
  const ms = date instanceof Date ? date.getTime() : Number(date);
  const julianDay = ms / 86400000 + 2440587.5;
  const t = (julianDay - 2451545) / 36525;
  const meanLongitude = wrap360(280.46646 + t * (36000.76983 + t * 0.0003032));
  const meanAnomaly = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const eccentricity = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const m = meanAnomaly * rad;
  const centre = Math.sin(m) * (1.914602 - t * (0.004817 + 0.000014 * t))
    + Math.sin(2 * m) * (0.019993 - 0.000101 * t) + Math.sin(3 * m) * 0.000289;
  const omega = (125.04 - 1934.136 * t) * rad;
  const apparentLongitude = (meanLongitude + centre - 0.00569 - 0.00478 * Math.sin(omega)) * rad;
  const meanObliquity = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const obliquity = (meanObliquity + 0.00256 * Math.cos(omega)) * rad;
  const declination = Math.asin(Math.sin(obliquity) * Math.sin(apparentLongitude));
  const y = Math.tan(obliquity / 2) ** 2;
  const l0 = meanLongitude * rad;
  const equationOfTime = 4 * deg * (y * Math.sin(2 * l0) - 2 * eccentricity * Math.sin(m)
    + 4 * eccentricity * y * Math.sin(m) * Math.cos(2 * l0) - 0.5 * y * y * Math.sin(4 * l0)
    - 1.25 * eccentricity * eccentricity * Math.sin(2 * m));
  const minutesUtc = ((ms % 86400000) + 86400000) % 86400000 / 60000;
  const trueSolarMinutes = wrap360((minutesUtc + equationOfTime + 4 * longitudeDeg) / 4) * 4;
  const hourAngle = (trueSolarMinutes / 4 - 180) * rad;
  const latitude = latitudeDeg * rad;
  const cosZenith = Math.min(1, Math.max(-1, Math.sin(latitude) * Math.sin(declination)
    + Math.cos(latitude) * Math.cos(declination) * Math.cos(hourAngle)));
  const geometricElevation = 90 - Math.acos(cosZenith) * deg;
  const azimuth = wrap360(Math.atan2(Math.sin(hourAngle),
    Math.cos(hourAngle) * Math.sin(latitude) - Math.tan(declination) * Math.cos(latitude)) * deg + 180);
  const elevation = geometricElevation + refraction(geometricElevation);
  const e = elevation * rad, a = azimuth * rad;
  return {
    azimuth, // degrees clockwise from north
    elevation, // apparent (refracted) degrees above the horizon
    geometricElevation,
    declination: declination * deg,
    equationOfTime, // minutes
    vector: {x: Math.cos(e) * Math.sin(a), y: Math.sin(e), z: -Math.cos(e) * Math.cos(a)},
  };
}

// NOAA atmospheric refraction approximation, degrees.
function refraction(elevation) {
  if (elevation > 85) return 0;
  const te = Math.tan(elevation * rad);
  let arcSeconds;
  if (elevation > 5) arcSeconds = 58.1 / te - 0.07 / te ** 3 + 0.000086 / te ** 5;
  else if (elevation > -0.575) arcSeconds = 1735 + elevation * (-518.2 + elevation * (103.4 + elevation * (-12.79 + elevation * 0.711)));
  else arcSeconds = -20.772 / te;
  return arcSeconds / 3600;
}

const angleBetween = (a, b) => {
  const la = Math.hypot(a.x, a.y, a.z), lb = Math.hypot(b.x, b.y, b.z);
  const c = (a.x * b.x + a.y * b.y + a.z * b.z) / (la * lb);
  return Math.acos(Math.min(1, Math.max(-1, c))) * deg;
};

// Shadow direction with hysteresis: keep `prevQuantized` until the true direction has moved by
// at least `stepDeg`, then jump to the true direction. Returns the same object when nothing
// changed, so `quantizeSun(d, q) !== q` means "a sun step happened".
export function quantizeSun(dir, prevQuantized, stepDeg = 0.25) {
  if (prevQuantized && angleBetween(dir, prevQuantized) < stepDeg) return prevQuantized;
  const length = Math.hypot(dir.x, dir.y, dir.z);
  return {x: dir.x / length, y: dir.y / length, z: dir.z / length};
}

// Lighting as smooth functions of apparent sun elevation (degrees). Above the twilight bands every
// value equals the constants main.js used for its fixed sun (elevation ≈ 50°), so the daytime look
// is unchanged. Colours are 0xRRGGBB sRGB integers for THREE.Color.setHex(); blends are done in
// linear light, like THREE.Color.lerp. Curves for background and intensities match city-clock.js.
export const SUN_OFF_ELEVATION = -0.8;
const DAY = {sky: 0xdce5e9, hemisphereSky: 0xeef2fa, hemisphereGround: 0x78766e, hemisphereIntensity: 2.12,
  sun: 0xfff6ea, sunIntensity: 2.13, exposure: 1, zenith: 0x8fb3d9};

// ?night=2 (docs/evidence/night-look/REPORT.md): the night as a cool, dim day. main.js sets it once, before the
// first paint; every caller of skyState (city-clock.js, sky-dome.js) then gets the same grade.
let look = 1;
export function setSkyLook(value) {
  look = value === 2 ? 2 : 1;
}
export const skyLook = () => look;

export function skyState(elevation, hold = 0) {
  return look === 2 ? coolNightState(elevation, hold) : defaultSkyState(elevation);
}

function defaultSkyState(elevation) {
  const day = smooth(-6, 8, elevation);
  const sky = mix(mix(0x182739, 0xa9948b, smooth(-8, 0, elevation)), DAY.sky, smooth(-1, 8, elevation));
  const sunIntensity = DAY.sunIntensity * smooth(SUN_OFF_ELEVATION, 7, elevation);
  return {
    sky,
    fog: sky,
    // Top of the sky dome (sky-dome.js); the horizon is `sky`, which the haze also uses.
    zenith: mix(mix(0x070d18, 0x3c4d70, smooth(-12, 0, elevation)), DAY.zenith, smooth(0, 12, elevation)),
    hemisphereSky: mix(0x8a9cc0, DAY.hemisphereSky, smooth(-6, 6, elevation)),
    hemisphereGround: mix(0x3c3d42, DAY.hemisphereGround, smooth(-6, 6, elevation)),
    hemisphereIntensity: elevation >= 8 ? DAY.hemisphereIntensity : 0.25 + 1.87 * day,
    sun: mix(0xff9f5c, DAY.sun, smooth(0, 10, elevation)),
    sunIntensity: elevation >= 7 ? DAY.sunIntensity : sunIntensity,
    sunVisible: elevation > SUN_OFF_ELEVATION,
    exposure: DAY.exposure + 0.25 * (1 - smooth(-12, 0, elevation)),
    // 0 at night, 1 by day (city-clock.js dims water with it).
    day,
    // 1 at night, 0 by day: street-lamp power, as city-clock.js uses it.
    night: 1 - smooth(-5, 1, elevation),
  };
}

// Night grade 2. Synthetic values, tuned by eye against the 00:00 / 12:00 luminance share recorded in the report.
// Night (sun below -12°): a blue moon-and-sky fill bright enough that roofs, streets, water and lawns keep their
// tones; a weak cool directional moon (MOON, a fixed stylised direction, not an ephemeris); a deep blue dome with a
// faint warm glow at the horizon (city light), and haze the colour of the night sky. Blue hour: sun 0° to -12°.
export const NIGHT = {fog: 0x23304c, blueHour: 0x51658f, sunset: 0xb39a90, zenith: 0x0b1630, blueZenith: 0x2c4378,
  glow: 0x3a2616, hemisphereSky: 0x7c97dc, hemisphereGround: 0x2f3749, hemisphereIntensity: 0.72,
  moon: 0xa6bdf2, moonIntensity: 0.3, moonAzimuth: 160, moonElevation: 36, water: 0.38};
const moonVector = (() => {
  const e = NIGHT.moonElevation * rad, a = NIGHT.moonAzimuth * rad;
  return {x: Math.cos(e) * Math.sin(a), y: Math.sin(e), z: -Math.cos(e) * Math.cos(a)};
})();

// ?twilight=0 (night-look.js): the night parts ramp with the sun's elevation alone, as first built, for comparison.
let twilightFloor = true;
export const setTwilightFloor = on => { twilightFloor = Boolean(on); };
export const twilightHold = () => twilightFloor;

// `hold` (0–1, start-time.js lightAt): how far the night is held on with the sun near the horizon, because the
// daylight there is still weaker than the night's own light (December mornings and afternoons, docs/evidence/
// twilight-fill). Every night part (sky and fog colour, hemisphere colour and fill, exposure lift, moon) takes the
// larger of its own ramp and `hold`, so the frame never sinks below the night level and changes in one continuous
// step. With the sun up the held fill is warm (golden hour) rather than blue. hold is 0 wherever daylight is
// brighter than the night, as on any summer evening or day, and then every value is the first version's.
function coolNightState(elevation, hold = 0) {
  const base = defaultSkyState(elevation);
  const own = 1 - smooth(-10, 0, elevation), share = Math.max(own, hold);
  // With the sun up the held sky is a low warm sun's, not the night's blue: warm turns to blue as the sun sets.
  const warmth = 0.8 * smooth(-3, 1, elevation);
  const fog = mix(base.sky, mix(mix(NIGHT.fog, NIGHT.blueHour, smooth(-12, -2, elevation)), NIGHT.sunset, warmth), share);
  // The fill starts in the last minutes before sunset (1.5°) and is full from -3°, or held on by `hold`.
  const fill = Math.max(1 - smooth(-3, 1.5, elevation), hold);
  const nightSky = mix(NIGHT.hemisphereSky, NIGHT.sunset, warmth);
  return {
    ...base,
    sky: fog,
    fog,
    // The dome's zenith and the city glow follow the sun alone (own), so a held afternoon keeps its day dome.
    zenith: mix(base.zenith, mix(NIGHT.zenith, NIGHT.blueZenith, smooth(-12, -2, elevation)), own),
    // Warm city glow added near the horizon of the dome.
    glow: mix(0x000000, NIGHT.glow, own),
    hemisphereSky: mix(base.hemisphereSky, nightSky, share),
    hemisphereGround: mix(base.hemisphereGround, NIGHT.hemisphereGround, share),
    // city-clock.js uses at least this hemisphere intensity (its radiation-scaled value is lower at night).
    nightFill: NIGHT.hemisphereIntensity * fill,
    exposure: DAY.exposure + 0.25 * Math.max(1 - smooth(-12, 0, elevation), hold),
    moon: NIGHT.moon,
    moonIntensity: NIGHT.moonIntensity * fill,
    moonVector,
    waterFloor: 0.12 + (NIGHT.water - 0.12) * share,
    // Street lamps, lit windows and the night tone come on with the held night too.
    night: Math.max(base.night, hold),
  };
}

function smooth(lo, hi, x) {
  if (x <= lo) return 0;
  if (x >= hi) return 1;
  const t = (x - lo) / (hi - lo);
  return t * t * (3 - 2 * t);
}

const toLinear = c => c < 0.04045 ? c * 0.0773993808 : Math.pow(c * 0.9478672986 + 0.0521327014, 2.4);
const toSrgb = c => c < 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 0.41666) - 0.055;

export const mixColor = (a, b, t) => mix(a, b, t);
function mix(a, b, t) {
  if (t <= 0) return a;
  if (t >= 1) return b;
  let out = 0;
  for (const shift of [16, 8, 0]) {
    const x = toLinear(((a >> shift) & 255) / 255), y = toLinear(((b >> shift) & 255) / 255);
    out |= Math.round(Math.min(1, Math.max(0, toSrgb(x + (y - x) * t))) * 255) << shift;
  }
  return out;
}
