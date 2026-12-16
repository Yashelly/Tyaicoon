// SPDX-License-Identifier: GPL-3.0-or-later
import {PNG} from 'pngjs';

export function roofSamples(png, points, width, threshold=24) {
  const image = PNG.sync.read(png), dpr = image.width / width;
  const blackLayers = {}, allLayers = {};
  let black = 0;
  for (const p of points) {
    const x = Math.round(p.x*dpr), y = Math.round(p.y*dpr);
    if (!(x>=0 && x<image.width && y>=0 && y<image.height)) throw Error('Roof sample outside canvas');
    const i = (y * image.width + x) * 4;
    const key = p.material+':'+p.layer;
    allLayers[key] = (allLayers[key] ?? 0) + 1;
    if (image.data[i]<threshold && image.data[i+1]<threshold && image.data[i+2]<threshold) {
      black++;
      blackLayers[key] = (blackLayers[key] ?? 0) + 1;
    }
  }
  return {black, share:points.length ? black / points.length : 0, blackLayers, allLayers};
}
