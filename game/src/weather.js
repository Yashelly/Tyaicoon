// SPDX-License-Identifier: GPL-3.0-or-later
// Keep the object stable. Materials already in the scene share it with newly streamed tiles.
// `sunward` is where the noon sun stands: 1 for the south (z up), -1 for the north.
export const weather = {snow: 0, ice: 0, sunward: 1};
let requestRender;

// Shallow cover leaves open water. Derive ice once per change, including manual overrides.
export function iceCover(snow) {
  const t = Math.max(0, Math.min(1, (snow - 0.3) / 0.7));
  return t * t * (3 - 2 * t);
}

export function onWeatherChange(render) {
  requestRender = render;
}

export function setWeather({snow}) {
  if (!Number.isFinite(snow)) throw new TypeError('snow must be a finite number');
  const amount = Math.max(0, Math.min(1, snow));
  if (weather.snow === amount) return;
  weather.snow = amount;
  weather.ice = iceCover(amount);
  requestRender?.();
}
