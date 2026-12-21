// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {followSnowReports, liveSnowWanted, snowRequest, snowSettings, validReading} from '../src/snow-report.js';
import {clearWeather, setDefaultWeather, setWeather, weather, weatherReport} from '../src/weather.js';

const hour = 3600, observed = Date.UTC(2026, 0, 20, 6) / 1000;
const experience = {weather: {snow: {url: '/api/snow', stations: ['00101', '00102'], hours: 24,
  attribution: 'Synthetic SYNOP'}}};
const settings = snowSettings(experience);
const answer = reading => ({version: 1, attribution: 'Synthetic SYNOP', reading});
const snowy = {station: '00102', time: observed, depth: 24, cover: 1, state: 'snow', group: '47024'};
const clear = {station: '00101', time: observed, depth: 0, cover: 0, state: 'clear', group: '31001'};

function harness(body, {live = true, at = observed + hour} = {}) {
  const asked = [], timers = [], events = new EventTarget();
  const run = {now: at, clock: {live}, body};
  const feed = followSnowReports({
    settings, params: new URLSearchParams(), clock: run.clock, base: 'https://city.test/game/',
    now: () => run.now,
    fetch: async url => {
      asked.push(url);
      if (run.body instanceof Error) throw run.body;
      return {ok: true, json: async () => run.body};
    },
    timers: {setTimeout: (f, ms) => timers.push([f, ms]), clearTimeout: () => {}},
    events,
  });
  return {run, feed, asked, timers, tick: () => events.dispatchEvent(new Event('city-time-change'))};
}

test('settings come from the experience block, and the request names the stations in order', () => {
  assert.equal(snowSettings({}), null);
  assert.equal(snowSettings({weather: {snow: {url: '/api/snow', stations: []}}}), null);
  assert.deepEqual(settings, {url: '/api/snow', stations: ['00101', '00102'], hours: 24, interval: 1800,
    attribution: 'Synthetic SYNOP'});
  assert.equal(snowSettings({weather: {snow: {...experience.weather.snow, interval: 10}}}).interval, 300);
  assert.equal(snowRequest(settings, 'https://city.test/game/'), 'https://city.test/api/snow?stations=00101%2C00102&hours=24');
});

test('pinned views keep the calendar', () => {
  assert.equal(liveSnowWanted(new URLSearchParams('')), true);
  assert.equal(liveSnowWanted(new URLSearchParams('live=1&view=home')), true);
  for (const query of ['season=winter', 'snow=0.4', 'date=2026-01-15', 'time=12:00', 'shots=1', 'bench=1',
    'perf=report', 'weather=calendar'])
    assert.equal(liveSnowWanted(new URLSearchParams(query)), false, query);
  assert.equal(followSnowReports({settings, params: new URLSearchParams('season=winter')}), null);
  assert.equal(followSnowReports({settings: null, params: new URLSearchParams()}), null);
});

test('a reading is valid for its window from the observation time', () => {
  const at = now => validReading(answer(snowy), {now, hours: 24});
  assert.equal(at(observed + 23 * hour).depth, 24);
  assert.equal(at(observed + 23 * hour).attribution, 'Synthetic SYNOP');
  assert.equal(at(observed + 24 * hour), null);
  assert.equal(at(observed - 2 * hour), null);
  assert.equal(validReading(answer(null), {now: observed, hours: 24}), null);
  assert.equal(validReading({version: 2, reading: snowy}, {now: observed, hours: 24}), null);
  assert.equal(validReading(answer({...snowy, cover: 2}), {now: observed, hours: 24}), null);
});

test('a live reading replaces the calendar while it is valid and the clock is live', async () => {
  setDefaultWeather({snow: 0.8}, {replaceReport: true});
  const {run, feed, asked, timers, tick} = harness(answer(clear));
  await feed.started;
  assert.equal(asked[0], 'https://city.test/api/snow?stations=00101%2C00102&hours=24');
  assert.equal(timers[0][1], 1800 * 1000);
  // A fresh explicit zero clears the calendar's deep snow.
  assert.equal(weather.snow, 0);
  assert.equal(weatherReport().station, '00101');
  assert.equal(weatherReport().live, true);
  // A calendar update does not end the report, so the reading stands.
  setDefaultWeather({snow: 0.9});
  assert.equal(weather.snow, 0);
  // The clock moved to another hour: the calendar.
  run.clock.live = false;
  tick();
  assert.equal(weather.snow, 0.9);
  assert.equal(weatherReport(), null);
  run.clock.live = true;
  tick();
  assert.equal(weather.snow, 0);
  // The reading goes stale: the calendar.
  run.now = observed + 25 * hour;
  tick();
  assert.equal(weather.snow, 0.9);
  feed.stop();
});

test('an unreachable feed keeps the last reading until it is stale, and no reading leaves the calendar', async () => {
  setDefaultWeather({snow: 0.1}, {replaceReport: true});
  const {run, feed, timers, tick} = harness(answer(snowy));
  await feed.started;
  assert.equal(weather.snow, 1);
  run.body = new Error('offline');
  const warn = console.warn;
  console.warn = () => {};
  await timers[0][0]();
  console.warn = warn;
  assert.equal(weather.snow, 1);
  run.body = answer(null);
  await timers[1][0]();
  assert.equal(weather.snow, 0.1);
  // A season change ends a report; the next city time puts it back.
  run.body = answer(snowy);
  await timers[2][0]();
  setDefaultWeather({snow: 0.3}, {replaceReport: true});
  assert.equal(weather.snow, 0.3);
  tick();
  assert.equal(weather.snow, 1);
  // Stopping returns to the calendar.
  feed.stop();
  assert.equal(weather.snow, 0.3);
});

test('a host report without details and clearWeather', () => {
  setDefaultWeather({snow: 0.5}, {replaceReport: true});
  setWeather({snow: 0.2});
  assert.deepEqual(weatherReport(), {});
  clearWeather();
  assert.equal(weather.snow, 0.5);
  assert.equal(weatherReport(), null);
});
