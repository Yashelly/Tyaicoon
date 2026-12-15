// Decodes near-ground class maps off the main thread (near-ground.js): inflate and resample the tint per cell.
import {decodeClassMap} from './near-ground-atlas.js';

self.onmessage = async ({data: {id, buffer}}) => {
  try {
    const t0 = performance.now();
    const map = await decodeClassMap(buffer);
    self.postMessage({id, map, ms: performance.now() - t0}, [map.texels.buffer]);
  } catch (error) {
    self.postMessage({id, error: String(error)});
  }
};
