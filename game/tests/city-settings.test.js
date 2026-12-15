// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {citySettings} from '../src/city-settings.js';
import {route} from '../src/walk-autopilot.js';

test('a host can supply a camera path without changing the engine', () => {
  const original = citySettings.walk;
  try {
    citySettings.walk = [['quay', 10, 20, 200, 3000]];
    assert.deepEqual(route(), citySettings.walk);
    delete citySettings.walk;
    assert.deepEqual(route([1, 2, 3, 4])[0].slice(1, 3), [2, 3]);
  } finally {
    if (original) citySettings.walk = original;
  }
});
