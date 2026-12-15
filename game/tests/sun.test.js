import assert from 'node:assert/strict';
import test from 'node:test';
import {quantizeSun, skyState, sunDirection} from '../src/sun.js';

// Test site: 54.7°N 25.3°E (any mid-latitude city; the game reads it from the city configuration).
const LAT = 54.7, LON = 25.3;

function noon(day) {
  let best = {elevation: -90};
  const start = Date.parse(day + 'T08:00:00Z');
  for (let minute = 0; minute <= 360; minute += 0.25) {
    const s = sunDirection(start + minute * 60000, LAT, LON);
    if (s.elevation > best.elevation) best = {...s, minute};
  }
  return {...best, utc: 8 * 60 + best.minute};
}

test('noon elevation at the solstices and equinox', () => {
  // Declination at the June 2026 solstice is +23.436°; refraction adds ~0.01° at 58.7°.
  const june = noon('2026-06-21');
  assert.ok(Math.abs(june.elevation - (90 - LAT + 23.436)) < 0.05, `June ${june.elevation}`);
  assert.ok(Math.abs(june.azimuth - 180) < 0.5, `June azimuth ${june.azimuth}`);
  const december = noon('2026-12-21');
  assert.ok(Math.abs(december.elevation - (90 - LAT - 23.436) - 0.08) < 0.05, `December ${december.elevation}`);
  // March equinox 2026-03-20 14:46 UTC: declination at local noon is about -0.05°.
  const march = noon('2026-03-20');
  assert.ok(Math.abs(march.elevation - 35.3) < 0.1, `March ${march.elevation}`);
});

test('equation of time and solar noon', () => {
  // Solar noon UTC = 720 − 4·longitude − EoT minutes. EoT ≈ +16.4 min on 3 Nov, −14.2 min on 11 Feb.
  const nov = noon('2026-11-03');
  assert.ok(Math.abs(nov.equationOfTime - 16.45) < 0.3, `EoT Nov ${nov.equationOfTime}`);
  assert.ok(Math.abs(nov.utc - (720 - 4 * LON - 16.45)) < 0.5, `noon ${nov.utc}`);
  const feb = noon('2026-02-11');
  assert.ok(Math.abs(feb.equationOfTime + 14.2) < 0.3, `EoT Feb ${feb.equationOfTime}`);
});

test('direction vector uses the game frame: x east, y up, z south', () => {
  const morning = sunDirection(Date.parse('2026-06-21T03:00:00Z'), LAT, LON);
  assert.ok(morning.azimuth > 60 && morning.azimuth < 100, String(morning.azimuth));
  assert.ok(morning.vector.x > 0.5, 'morning sun is in the east');
  const midday = sunDirection(Date.parse('2026-06-21T10:20:00Z'), LAT, LON);
  assert.ok(midday.vector.z > 0.4 && Math.abs(midday.vector.x) < 0.05, 'noon sun is in the south (+z)');
  const {x, y, z} = midday.vector;
  assert.ok(Math.abs(Math.hypot(x, y, z) - 1) < 1e-12);
  assert.ok(Math.abs(Math.asin(y) * 180 / Math.PI - midday.elevation) < 1e-9);
  const night = sunDirection(Date.parse('2026-12-21T22:00:00Z'), LAT, LON);
  assert.ok(night.elevation < -40 && night.vector.y < 0);
});

test('quantised sun steps only after the step angle', () => {
  const first = quantizeSun({x: 0, y: 1, z: 1}, null);
  assert.ok(Math.abs(Math.hypot(first.x, first.y, first.z) - 1) < 1e-12);
  const tilt = deg => ({x: Math.sin(deg * Math.PI / 180) * Math.SQRT1_2, y: Math.SQRT1_2, z: Math.cos(deg * Math.PI / 180) * Math.SQRT1_2});
  // 0.2° of azimuth at 45° elevation is ~0.14° of arc: no step.
  assert.equal(quantizeSun(tilt(0.2), first), first);
  assert.equal(quantizeSun(tilt(0.34), first), first);
  const stepped = quantizeSun(tilt(0.4), first);
  assert.notEqual(stepped, first);
  // A finer step setting reacts earlier.
  assert.notEqual(quantizeSun(tilt(0.2), first, 0.1), first);
  // Over a real afternoon, steps come about once per real minute at 0.25°.
  let q = null, steps = 0;
  const t0 = Date.parse('2026-06-21T12:00:00Z');
  for (let s = 0; s <= 3600; s += 5) {
    const next = quantizeSun(sunDirection(t0 + s * 1000, LAT, LON).vector, q);
    if (next !== q) steps++;
    q = next;
  }
  assert.ok(steps >= 45 && steps <= 70, `steps per hour ${steps}`);
});

test('sky state reproduces the fixed daytime constants and turns the sun off at night', () => {
  // main.js today: sun at (-0.65, 0.9, -0.38) → elevation 50.08°.
  const fixed = Math.atan2(0.9, Math.hypot(0.65, 0.38)) * 180 / Math.PI;
  for (const elevation of [fixed, 12, 30, 58.7]) {
    const s = skyState(elevation);
    assert.equal(s.sky, 0xdce5e9);
    assert.equal(s.fog, 0xdce5e9);
    assert.equal(s.hemisphereSky, 0xeef2fa);
    assert.equal(s.hemisphereGround, 0x78766e);
    assert.equal(s.hemisphereIntensity, 2.12);
    assert.equal(s.sun, 0xfff6ea);
    assert.equal(s.sunIntensity, 2.13);
    assert.equal(s.exposure, 1);
    assert.equal(s.sunVisible, true);
    assert.equal(s.night, 0);
  }
  const night = skyState(-20);
  assert.equal(night.sunVisible, false);
  assert.equal(night.sunIntensity, 0);
  assert.equal(night.sky, 0x182739);
  assert.ok(night.exposure > 1 && night.night === 1);
  // Smooth: no jump larger than a small amount for 0.05° of elevation anywhere.
  let previous = skyState(-20);
  for (let e = -19.95; e < 60; e += 0.05) {
    const s = skyState(e);
    assert.ok(Math.abs(s.sunIntensity - previous.sunIntensity) < 0.03, `sun at ${e}`);
    assert.ok(Math.abs(s.hemisphereIntensity - previous.hemisphereIntensity) < 0.02, `hemisphere at ${e}`);
    assert.ok(Math.abs(s.exposure - previous.exposure) < 0.005, `exposure at ${e}`);
    for (const key of ['sky', 'sun', 'hemisphereSky']) {
      for (const shift of [16, 8, 0]) assert.ok(Math.abs(((s[key] >> shift) & 255) - ((previous[key] >> shift) & 255)) <= 3, `${key} at ${e}`);
    }
    previous = s;
  }
});
