// SPDX-License-Identifier: GPL-3.0-or-later
// Live snow on the ground (docs/WEATHER.md): the viewer asks the city's snow provider for a reading and lets it replace
// the calendar's snow while it is valid and the clock is live. Without a reading, with a stale one or with the
// provider unreachable, the calendar's snow stands.
import {clearWeather, setWeather} from './weather.js';
import {fixedView} from './season.js';

const MIN_INTERVAL = 300;

// The share of the ground covered for a depth in cm: 1 cm or more covers it all, less a quarter, 0 is clear.
export const coverOfDepth = depth => depth >= 1 ? 1 : depth > 0 ? 0.25 : 0;

// A provider turns the city's settings into a request and the answer into a reading
// {time, depth, cover, state, source, ...}, or null when the answer says nothing about snow on the ground.
// `settings` checks and completes the profile's block, returning null when the provider cannot be used.
export const providers = {
  // Station observations through the edge adapter deploy/live-snow.js (or any service answering its JSON).
  synop: {
    settings(snow) {
      if (!snow.url || !Array.isArray(snow.stations) || !snow.stations.length) return null;
      return {url: snow.url, stations: snow.stations.map(String), attribution: snow.attribution ?? '',
        source: snow.source ?? snow.url};
    },
    request(settings, base) {
      const url = new URL(settings.url, base);
      url.searchParams.set('stations', settings.stations.join(','));
      url.searchParams.set('hours', String(settings.hours));
      return url.href;
    },
    read(answer) {
      const reading = answer?.version === 1 ? answer.reading : null;
      if (!reading || typeof reading.station !== 'string') return null;
      return {...reading, attribution: reading.attribution ?? answer.attribution};
    },
  },
  // Open-Meteo's current snow depth for one point (https://open-meteo.com/en/docs): model data, asked by the browser
  // directly. Free for non-commercial use under CC BY 4.0, with a link to Open-Meteo where the data is shown.
  'open-meteo': {
    settings(snow, centre) {
      const lat = snow.lat ?? centre?.lat, lon = snow.lon ?? centre?.lon;
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      return {url: snow.url ?? 'https://api.open-meteo.com/v1/forecast', lat, lon,
        attribution: snow.attribution ?? 'Weather data by Open-Meteo.com', source: snow.source ?? 'https://open-meteo.com/'};
    },
    request(settings, base) {
      const url = new URL(settings.url, base);
      url.searchParams.set('latitude', settings.lat.toFixed(4));
      url.searchParams.set('longitude', settings.lon.toFixed(4));
      url.searchParams.set('current', 'snow_depth');
      url.searchParams.set('timezone', 'GMT');
      return url.href;
    },
    read(answer, settings) {
      const metres = answer?.current?.snow_depth, at = answer?.current?.time;
      if (answer?.current_units?.snow_depth !== 'm' || !Number.isFinite(metres) || metres < 0) return null;
      const time = /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(at ?? '') ? Date.parse(at + 'Z') / 1000 : NaN;
      if (!Number.isFinite(time)) return null;
      const depth = Math.round(metres * 1000) / 10;
      return {provider: 'open-meteo', lat: answer.latitude, lon: answer.longitude, time, depth,
        cover: coverOfDepth(depth), state: depth > 0 ? 'snow' : 'clear', modelled: true,
        source: settings.source, attribution: settings.attribution};
    },
  },
};

// The city's settings, from the scene's experience.weather.snow, or null when it has none or its provider cannot be
// used. `centre` ({lat, lon}) is the default point of a point provider: the scene's centre.
export function snowSettings(experience, centre = null) {
  const snow = experience?.weather?.snow;
  const name = snow?.provider ?? 'synop', provider = providers[name];
  const own = snow && provider?.settings(snow, centre);
  if (!own) return null;
  return {
    ...own,
    provider: name,
    hours: Number.isFinite(snow.hours) && snow.hours > 0 ? snow.hours : 24,
    interval: Math.max(MIN_INTERVAL, Number.isFinite(snow.interval) ? snow.interval : 1800),
  };
}

// Pinned views keep their snow: an explicit season, ?snow=, a chosen date, a fixed time, screenshots, benchmarks and
// ?weather=calendar.
export function liveSnowWanted(params) {
  return !['season', 'snow', 'date'].some(key => params.has(key)) && !fixedView(params) &&
    params.get('weather') !== 'calendar';
}

export function snowRequest(settings, base = globalThis.location?.href) {
  return providers[settings.provider].request(settings, base);
}

// The provider's reading while it is valid at `now` (Unix seconds): within `hours` of its observation time and not
// from the future. Anything else is no reading.
export function validReading(answer, settings, now) {
  const reading = answer == null ? null : providers[settings.provider].read(answer, settings);
  if (!reading || !Number.isFinite(reading.time)) return null;
  if (!Number.isFinite(reading.cover) || reading.cover < 0 || reading.cover > 1) return null;
  if (reading.time > now + 3600 || now >= reading.time + settings.hours * 3600) return null;
  return reading;
}

// Poll the provider every `interval` seconds and apply the reading whenever the city time changes. `clock` is the
// city clock (city-clock.js), or null for a scene without one. Returns {started, reading, stop}.
export function followSnowReports({settings, params, clock = null, fetch = globalThis.fetch,
  now = () => Date.now() / 1000, timers = globalThis, events = globalThis.document, base} = {}) {
  if (!settings || !liveSnowWanted(params)) return null;
  let answer = null, shown = false, timer = null, stopped = false;
  const reading = () => validReading(answer, settings, now());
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
      if (!response.ok) throw Error(`snow provider ${response.status}`);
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
