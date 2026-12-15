// Pixel comparison for reference screenshots (docs/MUNICIPAL.md, Class A).
// A pixel "differs" when any RGBA channel differs by more than `tolerance` (default 2 of 255).
// An image passes when the share of differing pixels is at most `maxShare` (default 0.1%).
export const TOLERANCE = 2;
export const MAX_SHARE = 0.001;

export function diffImages(a, b, {tolerance = TOLERANCE, maxShare = MAX_SHARE, diffImage = false} = {}) {
  if (a.width !== b.width || a.height !== b.height) {
    return {width: b.width, height: b.height, reference_size: [a.width, a.height], size_mismatch: true,
      pixels: b.width * b.height, differing_pixels: b.width * b.height, share: 1, max_channel_delta: 255,
      pass: false, diff: null};
  }
  const pixels = a.width * a.height;
  const da = a.data, db = b.data;
  const diff = diffImage ? new Uint8Array(pixels * 4) : null;
  let differing = 0, maxDelta = 0;
  for (let p = 0, i = 0; p < pixels; p++, i += 4) {
    const d = Math.max(Math.abs(da[i] - db[i]), Math.abs(da[i + 1] - db[i + 1]),
      Math.abs(da[i + 2] - db[i + 2]), Math.abs(da[i + 3] - db[i + 3]));
    if (d > maxDelta) maxDelta = d;
    const differs = d > tolerance;
    if (differs) differing++;
    if (diff) {
      if (differs) { diff[i] = 255; diff[i + 1] = 0; diff[i + 2] = 0; }
      else {
        // Faded grey copy of the reference so the red marks keep their context.
        const grey = 175 + Math.round((0.299 * da[i] + 0.587 * da[i + 1] + 0.114 * da[i + 2]) * 0.3);
        diff[i] = diff[i + 1] = diff[i + 2] = grey;
      }
      diff[i + 3] = 255;
    }
  }
  const share = pixels ? differing / pixels : 0;
  return {width: a.width, height: a.height, size_mismatch: false, pixels, differing_pixels: differing, share,
    max_channel_delta: maxDelta, pass: share <= maxShare,
    diff: diff && {width: a.width, height: a.height, data: diff}};
}
