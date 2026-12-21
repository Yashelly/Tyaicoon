// SPDX-License-Identifier: GPL-3.0-or-later
// Live snow on the ground (docs/WEATHER.md): the viewer asks the city's snow feed (deploy/live-snow.js or any service
// answering the same JSON) for a reading and lets it replace the calendar's snow while it is valid and the clock is
// live. Without a reading, with a stale one or with the feed unreachable, the calendar's snow stands.
import {clearWeather, setWeather} from './weather.js';
import {fixedView} from './season.js';

const MIN_INTERVAL = 300;

// The city's settings, from the scene's experience.weather.snow, or null when it has none.
export function snowSettings(experience) {
  const snow = experience?.weather?.snow;
  if (!snow?.url || !Array.isArray(snow.stations) || !snow.stations.length) return null;
  return {
    url: snow.url,
    stations: snow.stations.map(String),
    hours: Number.isFinite(snow.hours) && snow.hours > 0 ? snow.hours : 24,
    interval: Math.max(MIN_INTERVAL, Number.isFinite(snow.interval) ? snow.interval : 1800),
    attribution: snow.attribution ?? '',
  };
}

// Pinned views keep their snow: an explicit season, ?snow=, a chosen date, a fixed time, screenshots, benchmarks and
// ?weather=calendar.
export function liveSnowWanted(params) {
  return !['season', 'snow', 'date'].some(key => params.has(key)) && !fixedView(params) &&
    params.get('weather') !== 'calendar';
}

export function snowRequest(settings, base = globalThis.location?.href) {
  const url = new URL(settings.url, base);
  url.searchParams.set('stations', settings.stations.join(','));
  url.searchParams.set('hours', String(settings.hours));
  return url.href;
}

// The answer's reading while it is valid at `now` (Unix seconds): within `hours` of its observation time and not
// from the future. Anything else is no reading.
export function validReading(answer, {now, hours}) {
  const reading = answer?.version === 1 ? answer.reading : null;
  if (!reading || typeof reading.station !== 'string' || !Number.isFinite(reading.time)) return null;
  if (!Number.isFinite(reading.cover) || reading.cover < 0 || reading.cover > 1) return null;
  if (reading.time > now + 3600 || now >= reading.time + hours * 3600) return null;
  return {...reading, attribution: reading.attribution ?? answer.attribution};
}

// Poll the feed every `interval` seconds and apply the reading whenever the city time changes. `clock` is the city
// clock (city-clock.js), or null for a scene without one. Returns {stop, reading}.
export function followSnowReports({settings, params, clock = null, fetch = globalThis.fetch,
  now = () => Date.now() / 1000, timers = globalThis, events = globalThis.document, base} = {}) {
  if (!settings || !liveSnowWanted(params)) return null;
  let answer = null, shown = false, timer = null, stopped = false;
  const reading = () => validReading(answer, {now: now(), hours: settings.hours});
  function apply() {
    const usable = clock?.live !== false ? reading() : null;
    if (usable) {
      setWeather({snow: usable.cover}, {live: true, ...usable});
      shown = true;
    } else if (shown) {
      clearWeather();
      shown = false;
    }
  }
  async function poll() {
    try {
      const response = await fetch(snowRequest(settings, base));
      if (!response.ok) throw Error(`snow feed ${response.status}`);
      answer = await response.json();
    } catch (error) {
      // Keep the last answer: its reading carries its own validity.
      console.warn('Snow report unavailable:', error?.message ?? error);
    }
    if (stopped) return;
    apply();
    timer = timers.setTimeout(poll, settings.interval * 1000);
  }
  events?.addEventListener('city-time-change', apply);
  const started = poll();
  return {
    started,
    reading,
    stop() {
      stopped = true;
      timers.clearTimeout(timer);
      events?.removeEventListener('city-time-change', apply);
      if (shown) clearWeather();
      shown = false;
    },
  };
}
