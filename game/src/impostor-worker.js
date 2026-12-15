// docs/MUNICIPAL.md: the CPU post-processing of the tree impostor atlas (un-premultiply, dilation,
// frame fill, coverage-preserving mips) off the main thread. Receives the read-back pixels, answers
// {color, normal, mips} with every buffer transferred, or {error}.
import {finishAtlasPixels} from './tree-impostors.js';

self.onmessage = ({data}) => {
  try {
    const {color, normal, layout, names, settings} = data;
    const result = finishAtlasPixels(color, normal, layout, names, settings);
    const transfer = [result.color.buffer, result.normal.buffer, ...(result.mips ?? []).slice(1).map((m) => m.data.buffer)];
    self.postMessage(result, transfer);
  } catch (error) {
    self.postMessage({error: error?.stack ?? String(error)});
  }
};
