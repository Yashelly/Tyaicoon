// Builds the near-ground atlas pixels off the main thread (near-ground.js requestAtlas).
import {atlasPixels} from './near-ground-atlas.js';

self.onmessage = ({data: {classes, size}}) => {
  const t0 = performance.now();
  const pixels = atlasPixels(classes, size);
  self.postMessage({pixels, ms: performance.now() - t0}, [pixels.buffer]);
};
