import assert from 'node:assert/strict';
import test from 'node:test';
import {rasterParcels} from '../src/land-cover.js';

test('unmapped parcel pixels retain the unknown class for base-map fallback', () => {
  const canvas = (width, height) => {
    const context = {
      fillStyle: '',
      fillRect() {},
      getImageData() {
        const red = Number(/rgb\((\d+),0,0\)/.exec(this.fillStyle)?.[1] ?? 147);
        return {data: Uint8ClampedArray.from({length: width * height * 4}, (_, i) => i % 4 === 0 ? red : 255)};
      },
    };
    return {width, height, getContext: () => context};
  };
  const pixels = rasterParcels([], [0, 0, 1, 1], 2, 2, canvas);
  assert.deepEqual([...pixels].filter((_, index) => index % 4 === 3), [255, 255, 255, 255]);
});
