// Merged meshes keep, for each feature entry, the cumulative triangle count at which it ends.
// The entry that owns a triangle is the first one whose end lies beyond the triangle index.
export function entryIndexAt(ends, faceIndex) {
  let lo = 0,
    hi = ends.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ends[mid] <= faceIndex) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// Triangle range [start, end) written by entry `index`.
export function entryTriangles(ends, index) {
  return [index ? ends[index - 1] : 0, ends[index]];
}
