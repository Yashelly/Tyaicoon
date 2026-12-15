// docs/MUNICIPAL.md: the compute part of one tile off the main thread. Receives {id, tile, info},
// answers {id, result, timings} with every typed array transferred, or {id, error}.
// HLOD parents (3.1): {id, parent: {urls, buffers, level, column, row}, info} parses the leaves' render files
// (`buffers`, prefetched and transferred by the main thread; fetched here where missing) and
// runs hlod-bake.js parentOutput (merge, computeTile, light field); it answers with the result plus `slim`, the
// little the main thread needs of the merged data (feature ids for picking references, lamps, terrain windows).
// With `parent.baked` ({url, generator}, docs/MUNICIPAL.md) the same output is read from the file
// game/scripts/bake-parents.mjs wrote at build time instead; when that fails (missing file, another generator)
// the answer is {id, bakedFailed: reason} and the builder asks again without `baked`.
import {computeTile, transferables} from './geometry.js';
import {parcelRaster, terrainParcels} from './land-cover.js';
import {parentOutput, decodeBaked} from './hlod-bake.js';
import {compactNormals, wrapV1} from './tile-build.js';

const decoder = new TextDecoder();

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Tile request failed (${response.status}): ${url}`);
  return response.json();
}

// The parcel map is rasterised here; the RGBA bytes (alpha is the detail class, so they must stay
// unpremultiplied) are transferred and wrapped in a DataTexture on the main thread.
function raster(result, parcels) {
  if (result.landCover && parcels?.length && typeof OffscreenCanvas !== 'undefined') {
    let canvas;
    try {
      result.landCover.raster = parcelRaster(parcels, result.landCover, (w, h) => (canvas = new OffscreenCanvas(w, h)));
    } finally {
      // getImageData returned an independent buffer. Release the backing
      // store before the next tile rather than waiting for worker GC.
      if (canvas) canvas.width = 0;
    }
  }
}

async function bakedParent(baked) {
  const t0 = performance.now();
  const response = await fetch(baked.url);
  if (!response.ok) throw new Error(`Baked parent request failed (${response.status}): ${baked.url}`);
  // Inflated while it downloads (the file is stored gzip-compressed, bake-parents.mjs).
  const bytes = await (baked.encoding === 'gzip' ? new Response(response.body.pipeThrough(new DecompressionStream('gzip'))) : response).arrayBuffer();
  const t1 = performance.now();
  const {value} = await decodeBaked(bytes, {generator: baked.generator});
  return {...value, timings: {fetch: t1 - t0, decode: performance.now() - t1}};
}

// Narrow the attributes before transfer. The main thread never receives
// both the full and compact copies. Landmark highlights retain float normals.
function compact(result) {
  for (const item of result.items) {
    if (item.type === 'mesh' || item.type === 'batch') compactNormals(item.geometry);
  }
}

self.onmessage = async ({data}) => {
  const {id, info} = data;
  try {
    const t0 = performance.now();
    if (data.parent) {
      const {urls, level, column, row, baked} = data.parent;
      let output = null;
      if (baked) {
        try {
          output = await bakedParent(baked);
        } catch (error) {
          self.postMessage({id, bakedFailed: error?.message ?? String(error)});
          return;
        }
      } else {
        // `buffers`: the inputs the main thread prefetched (parent-prefetch.js), transferred; null entries
        // (failed downloads) are fetched here.
        const {buffers} = data.parent;
        const children = await Promise.all(urls.map((url, i) => buffers?.[i] ? JSON.parse(decoder.decode(buffers[i])) : fetchJson(url)));
        const fetched = performance.now();
        output = parentOutput(children, {level, column, row}, info);
        output.timings.fetch = fetched - t0;
      }
      const t1 = performance.now();
      raster(output.result, output.parcels);
      if (info.lean) compact(output.result);
      const timings = {...output.timings, raster: performance.now() - t1, baked: Boolean(baked)};
      self.postMessage({id, result: output.result, slim: output.slim, timings}, [...transferables(output.result)]);
      return;
    }
    let tile = data.tile, fetchMs = 0;
    if (data.url) {
      const scene = await fetchJson(data.url);
      if (scene?.version !== 1 || !scene.buildings) {
        self.postMessage({id, notScene: true});
        return;
      }
      tile = wrapV1(scene);
      fetchMs = performance.now() - t0;
    }
    const t1 = performance.now();
    const result = computeTile(tile, info);
    const t2 = performance.now();
    raster(result, result.landCover ? terrainParcels(tile) : null);
    if (info.lean && !tile.v1) compact(result);
    const t3 = performance.now();
    self.postMessage({id, result, timings: {fetch: fetchMs, compute: t2 - t1, raster: t3 - t2}}, [...transferables(result)]);
  } catch (error) {
    self.postMessage({id, error: error?.stack ?? String(error)});
  }
};
