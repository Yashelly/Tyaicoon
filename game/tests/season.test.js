// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {startLight} from '../src/city-clock.js';
import {startInstant} from '../src/start-time.js';
import {followSeasons, seasonOf} from '../src/season.js';
import {onWeatherChange, setWeather, weather} from '../src/weather.js';

const south = {summer: '12-01', autumn: '03-01', winter: '06-01', spring: '09-01'};

test('season starts include their first day and work across New Year and leap day', () => {
  for (const [day, expected] of Object.entries({
    '02-29': 'winter', '03-14': 'winter', '03-15': 'spring', '05-31': 'spring', '06-01': 'summer',
    '09-14': 'summer', '09-15': 'autumn', '11-30': 'autumn', '12-01': 'winter', '01-01': 'winter',
  })) assert.equal(seasonOf('2028-' + day), expected, day);
  assert.equal(seasonOf('2028-02-29', south), 'summer');
  assert.equal(seasonOf('2028-03-01', south), 'autumn');
  assert.equal(seasonOf('2028-07-01', south), 'winter');
  const names = Object.keys(south), starts = Object.values(south);
  for (let i = 0; i < 4; i++) {
    const calendar = Object.fromEntries(names.map((name, j) => [name, starts[(j - i + 4) % 4]]));
    for (const day of ['12-31', '01-01']) assert.equal(seasonOf('2026-' + day, calendar), names[i]);
  }
});

test('a calendar needs four distinct annual dates in cyclic order', () => {
  const invalid = [{}, {...south, fall: '03-01'}];
  for (const autumn of ['02-29', '04-31', '6-01', '06-01', '08-01', 3]) invalid.push({...south, autumn});
  for (const starts of invalid) {
    assert.throws(() => seasonOf('2026-03-01', starts), RangeError);
  }
  assert.throws(() => seasonOf('2026-02-29'), RangeError);
});

test('a date alone runs from the current local hour and takes precedence over a saved session', () => {
  const start = startInstant({spec: {timeZone: 'Etc/GMT-2', date: '2026-07-01'}, search: '?date=2026-01-15',
    now: Date.parse('2026-06-30T23:10:00Z'), saved: {instant: 0, speed: 0}});
  assert.equal(new Date(start.instant).toISOString(), '2026-01-14T23:10:00.000Z');
  assert.equal(start.speed, 1);
  assert.equal(start.live, false);
});

test('default snow changes with the season and an override redraws the paused view', () => {
  const show = followSeasons(new URLSearchParams(), south);
  let draws = 0;
  onWeatherChange(() => draws++);
  try {
    show('2026-06-01');
    assert.equal(weather.snow, 1);
    setWeather({snow: 0.25});
    show('2026-06-02');
    assert.equal(weather.snow, 0.25);
    assert.equal(draws, 2);
    show('2026-09-01');
    assert.equal(weather.snow, 0);
    assert.throws(() => setWeather({snow: NaN}), TypeError);
    setWeather({snow: 2});
    assert.equal(weather.snow, 1);
    setWeather({snow: -1});
    assert.equal(weather.snow, 0);
  } finally { onWeatherChange(null); }
});

test('the opening follows the city day, with summer for fixed times and captures unless requested', () => {
  const scene = {bbox: [0, 0, 1, 1], clock: {date: '2026-01-15', timeZone: 'Etc/GMT-2'}};
  const now = Date.parse('2026-11-30T23:10:00Z');
  function snow(search) {
    const light = startLight(scene, {search, now});
    followSeasons(new URLSearchParams(search))(light.date);
    return weather.snow;
  }
  assert.equal(snow(''), 1, 'already December in the city');
  for (const query of ['time=12:00', 'time=08:10:11', 'shots=1', 'bench=1', 'perf=report', 'season=summer',
    'time=12:00&date=2026-02-30', 'date=2026-07-01']) assert.equal(snow('?' + query), 0, query);
  assert.equal(snow('?date=2026-01-01&time=13:00'), 1);
  assert.equal(snow('?bench=1&season=winter'), 1);
  assert.equal(snow('?date=2026-01-01&season=summer'), 0);
});
