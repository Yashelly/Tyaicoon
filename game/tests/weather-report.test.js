// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {providers} from '../src/snow-report.js';
import {CONDITIONS, FIELDS, checkReport, fieldHours, freshReport, fromSnowReading, mergeReports, modelled, nextExpiry,
  reportProviders, wmoWeather} from '../src/weather-report.js';

const hour = 3600;
const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const openMeteo = reportProviders['open-meteo'];
const omSettings = openMeteo.settings({}, {lat: 50, lon: 20});
const readOpenMeteo = name => openMeteo.read(fixture(`open-meteo-weather/${name}.json`), omSettings);
const omTime = Date.UTC(2026, 0, 20, 14, 45) / 1000;
const synopTime = Date.UTC(2026, 0, 20, 18) / 1000, snowTime = Date.UTC(2026, 0, 20, 6) / 1000;

test('Open-Meteo request asks every report variable in SI units for the point', () => {
  const url = new URL(openMeteo.request(omSettings, 'https://example.org/'));
  assert.equal(url.origin + url.pathname, 'https://api.open-meteo.com/v1/forecast');
  assert.equal(url.searchParams.get('latitude'), '50.0000');
  assert.equal(url.searchParams.get('wind_speed_unit'), 'ms');
  assert.equal(url.searchParams.get('timezone'), 'GMT');
  const current = url.searchParams.get('current').split(',');
  for (const name of ['temperature_2m', 'precipitation', 'weather_code', 'visibility', 'wind_gusts_10m', 'snow_depth']) {
    assert.ok(current.includes(name), name);
  }
  assert.equal(openMeteo.settings({}, null), null);
});

test('Open-Meteo rain fills every field with its time, source and the modelled flag', () => {
  const report = readOpenMeteo('rain');
  assert.deepEqual(Object.keys(report.sources), ['om']);
  assert.equal(report.sources.om.modelled, true);
  assert.deepEqual(report.sources.om.fields, FIELDS);
  assert.equal(report.sources.om.attribution, 'Weather data by Open-Meteo.com');
  assert.deepEqual(report.temperature, {value: 7.1, time: omTime, from: 'om'});
  assert.deepEqual(report.conditions, {value: 'rain', raw: 'wmo:61', time: omTime, from: 'om'});
  assert.deepEqual(report.precipitation,
    {rate: 0.8, type: 'rain', intensity: 'light', shower: false, period: 900, time: omTime, from: 'om'});
  assert.deepEqual(report.visibility, {value: 2280, time: omTime, from: 'om'});
  assert.deepEqual(report.wind, {speed: 1.1, direction: 266, gust: 2.5, period: 3600, time: omTime, from: 'om'});
  assert.deepEqual(report.cloud, {cover: 1, time: omTime, from: 'om'});
  assert.deepEqual(report.snow, {depth: 0, cover: 0, state: 'clear', time: omTime, from: 'om'});
  assert.equal(modelled(report, 'wind'), true);
});

test('Open-Meteo zeros are readings: dry, calm and a clear sky, with snow lying', () => {
  const report = readOpenMeteo('calm');
  assert.deepEqual(report.conditions, {value: 'clear', raw: 'wmo:0', time: omTime, from: 'om'});
  assert.deepEqual(report.precipitation, {rate: 0, period: 900, time: omTime, from: 'om'});
  assert.deepEqual(report.wind, {speed: 0, gust: 0.4, period: 3600, time: omTime, from: 'om'});
  assert.equal(report.cloud.cover, 0);
  assert.deepEqual(report.snow, {depth: 12, cover: 1, state: 'snow', time: omTime, from: 'om'});
});

test('Open-Meteo amounts give the type when the code has none; north is 0 degrees', () => {
  const report = readOpenMeteo('sleet');
  assert.equal(report.conditions.value, 'cloudy');
  assert.equal(report.precipitation.type, 'sleet');
  assert.equal(report.precipitation.rate, 1.2);
  assert.equal(report.precipitation.intensity, undefined);
  assert.equal(report.wind.direction, 0);
  assert.equal(report.cloud.cover, 0.96);
  assert.equal(report.snow.depth, 2);
  assert.equal(report.snow.cover, 0.5);
});

test('Open-Meteo values in other units or missing are left out, not zeroed', () => {
  const report = readOpenMeteo('partial');
  assert.deepEqual(Object.keys(report).filter(name => FIELDS.includes(name)), ['conditions', 'visibility', 'cloud']);
  assert.equal(report.conditions.value, 'fog');
  assert.equal(report.visibility.value, 180);
  assert.equal(readOpenMeteo('error'), null);
});

test('WMO codes map to the closed vocabulary', () => {
  assert.deepEqual(wmoWeather(3), {conditions: 'cloudy'});
  assert.deepEqual(wmoWeather(56), {conditions: 'drizzle', type: 'freezing-drizzle', intensity: 'light', shower: false});
  assert.deepEqual(wmoWeather(86), {conditions: 'snow', type: 'snow', intensity: 'heavy', shower: true});
  assert.deepEqual(wmoWeather(99), {conditions: 'thunderstorm', type: 'hail', intensity: 'heavy', shower: true});
  assert.equal(wmoWeather(4), null);
  assert.equal(wmoWeather('61'), null);
  for (const code of [0, 1, 2, 3, 45, 48, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 71, 73, 75, 77, 80, 81, 82, 85, 86,
    95, 96, 97, 99]) {
    assert.ok(CONDITIONS.includes(wmoWeather(code).conditions), String(code));
  }
});

test('a SYNOP-filled report keeps every field and each field expires on its own', () => {
  const report = checkReport(fixture('weather-report/synop.json'));
  assert.deepEqual(report, {...fixture('weather-report/synop.json'),
    sources: {s: {...fixture('weather-report/synop.json').sources.s}}});
  assert.equal(modelled(report, 'temperature'), false);
  const evening = freshReport(report, synopTime + hour / 2);
  assert.deepEqual(Object.keys(evening).filter(name => FIELDS.includes(name)), FIELDS);
  assert.equal(nextExpiry(report, synopTime + hour / 2), synopTime + 3 * hour);
  // Three hours on, only the morning's snow is left, until 24 hours after 06 UTC.
  const night = freshReport(report, synopTime + 3 * hour);
  assert.deepEqual(Object.keys(night).filter(name => FIELDS.includes(name)), ['snow']);
  assert.equal(nextExpiry(report, synopTime + 3 * hour), snowTime + 24 * hour);
  assert.equal(freshReport(report, snowTime + 24 * hour), null);
  assert.equal(nextExpiry(report, snowTime + 24 * hour), null);
  // A city's own hours, per field or for all others.
  assert.equal(fieldHours('snow', {snow: 6}), 6);
  assert.equal(fieldHours('wind', {other: 1}), 1);
  assert.deepEqual(Object.keys(freshReport(report, synopTime + 2 * hour, {other: 1})).filter(n => FIELDS.includes(n)),
    ['snow']);
  // A field from more than an hour ahead is dropped.
  assert.equal(freshReport(report, synopTime - 2 * hour).temperature, undefined);
});

test('broken fields are dropped one by one and zeros lose what does not apply', () => {
  const report = checkReport(fixture('weather-report/broken.json'));
  assert.deepEqual(Object.keys(report.sources), ['w']);
  assert.deepEqual(Object.keys(report).filter(name => FIELDS.includes(name)), ['precipitation', 'wind']);
  assert.deepEqual(report.precipitation, {rate: 0, period: 3600, time: 1768917600, from: 'w'});
  assert.deepEqual(report.wind, {speed: 0, gust: 1.2, period: 3600, time: 1768917600, from: 'w'});
});

test('a field its source does not list is dropped, and a field may override modelled', () => {
  const answer = {version: 1, sources: {a: {provider: 'x', fields: ['temperature']}},
    temperature: {value: 3, time: 1, from: 'a', modelled: true}, cloud: {cover: 0.5, time: 1, from: 'a'}};
  const report = checkReport(answer);
  assert.equal(report.cloud, undefined);
  assert.equal(modelled(report, 'temperature'), true);
  assert.equal(report.sources.a.modelled, false);
  assert.equal(checkReport({version: 2, sources: {}}), null);
  assert.equal(checkReport(null), null);
});

test('a snow-only reading becomes a report with only snow', () => {
  const synop = fromSnowReading({station: '00102', time: snowTime, depth: 24, cover: 1, state: 'snow', group: '47024',
    source: 'https://example.org/file.txt', attribution: 'Synthetic SYNOP'});
  assert.deepEqual(synop, {version: 1,
    sources: {snow: {provider: 'synop', modelled: false, fields: ['snow'], station: '00102',
      source: 'https://example.org/file.txt', attribution: 'Synthetic SYNOP'}},
    snow: {depth: 24, cover: 1, state: 'snow', time: snowTime, from: 'snow'}});
  const model = fromSnowReading(providers['open-meteo'].read(fixture('open-meteo-snow/snow.json'),
    {source: 'https://open-meteo.com/', attribution: 'Weather data by Open-Meteo.com'}));
  assert.equal(model.sources.snow.provider, 'open-meteo');
  assert.equal(modelled(model, 'snow'), true);
  assert.equal(model.snow.depth, 12);
  assert.equal(fromSnowReading(null), null);
  assert.deepEqual(providers.synop.fields, ['snow']);
  assert.deepEqual(providers['open-meteo'].fields, ['snow']);
});

test('merging gives observed snow from the snow block and the rest from the model', () => {
  const snow = fromSnowReading({station: '00102', time: snowTime, depth: 24, cover: 1, state: 'snow',
    source: 'https://example.org/file.txt', attribution: 'Synthetic SYNOP'});
  const merged = mergeReports(snow, readOpenMeteo('rain'));
  assert.equal(merged.snow.from, 'snow');
  assert.equal(merged.snow.depth, 24);
  assert.equal(merged.temperature.from, 'om');
  assert.equal(modelled(merged, 'snow'), false);
  assert.equal(modelled(merged, 'temperature'), true);
  assert.deepEqual(Object.keys(merged.sources), ['snow', 'om']);
  // Clashing source keys are renamed.
  const twice = mergeReports(fromSnowReading({time: 1, depth: 0, cover: 0, state: 'clear'}),
    checkReport({version: 1, sources: {snow: {provider: 'y', fields: ['cloud']}}, cloud: {cover: 0, time: 1, from: 'snow'}}));
  assert.equal(twice.cloud.from, 'snow1');
  assert.equal(twice.sources.snow1.provider, 'y');
});

test('the generic report provider reads any service answering the shape', () => {
  const provider = reportProviders.report;
  assert.equal(provider.settings({}), null);
  const settings = provider.settings({url: '/api/weather'});
  assert.equal(provider.request(settings, 'https://example.org/city/'), 'https://example.org/api/weather');
  assert.equal(provider.read(fixture('weather-report/synop.json')).conditions.value, 'sleet');
  assert.equal(provider.read({error: true}), null);
});
