// The shareable state of a view: where the camera is and what hour it is, as two URL parameters that the game
// reads on load. `cam` is `lon,lat,distance_m,heading_deg,tilt_deg` (the target ground point, the same pose as
// the experience block's home view); `time` is the city's local `HH:MM`, which city-clock.js already reads; `names=1`
// says the names on the map are on (they are off by default).

const rad = Math.PI / 180;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const wrap360 = degrees => ((degrees % 360) + 360) % 360;

export function encodeCamera({lon, lat, distance, azimuth, polar}) {
  const heading = Math.round(wrap360(-azimuth / rad)) % 360;
  const tilt = Math.round(Math.min(89, Math.max(0, polar / rad)));
  return [lon.toFixed(5), lat.toFixed(5), Math.round(distance), heading, tilt].join(',');
}

// Parse `cam`; null for anything that is not five finite numbers inside the WGS84 box.
export function decodeCamera(text) {
  if (typeof text !== 'string') return null;
  const parts = text.split(',').map(Number);
  if (parts.length !== 5 || text.split(',').some(part => part.trim() === '') || !parts.every(Number.isFinite)) return null;
  const [lon, lat, distance, heading, tilt] = parts;
  if (Math.abs(lon) > 180 || Math.abs(lat) > 90 || distance <= 0 || tilt < 0 || tilt > 89.9) return null;
  return {lon, lat, distance, azimuth: -wrap360(heading) * rad, polar: tilt * rad};
}

export const validTime = text => typeof text === 'string' && TIME.test(text);

// The URL for the present view: only `cam` and `time` change; every other parameter stays. `time: null` (the city is
// live) removes the hour, so the link opens live.
// `names: true` adds `names=1` (the names on the map are on); false removes it.
export function shareUrl(href, {camera, time, names}) {
  const url = new URL(href);
  if (camera) url.searchParams.set('cam', encodeCamera(camera));
  if (time && validTime(time)) url.searchParams.set('time', time);
  else if (time === null) url.searchParams.delete('time');   // live: the link carries no hour
  if (names === true) url.searchParams.set('names', '1');
  else if (names === false) url.searchParams.delete('names');
  return url;
}

// Preserve the native share sheet on touch-first devices. Dismissal is a decision to stop.
export async function shareView({device, touch, title, url, copy}) {
  const data = {title, url};
  if (touch && typeof device.share === 'function') {
    try {
      if (!device.canShare || device.canShare(data)) {
        await device.share(data);
        return 'shared';
      }
    } catch (error) {
      if (error?.name === 'AbortError') return 'cancelled';
    }
  }
  return await copy(url) ? 'copied' : 'manual';
}
