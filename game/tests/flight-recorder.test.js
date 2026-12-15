import test from 'node:test';
import assert from 'node:assert/strict';
import {createFlightRecorder, describeFlight} from '../src/flight-recorder.js';

function memoryStorage() {
  const map = new Map();
  return {getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k)};
}

test('the last tile events survive into the next load, and the panel names what was building', () => {
  const storage = memoryStorage();
  let clock = 1000;
  const now = () => clock;
  const first = createFlightRecorder({storage, limit: 5, now});
  assert.equal(first.previous, null);
  const MB = 1048576;
  first.record({type: 'built', key: '3,3', bytes: 44 * MB, ms: 210, total: 300 * MB});
  for (let i = 0; i < 6; i++) { clock += 500; first.record({type: 'unload', key: `9,${i}`, bytes: 2 * MB}); }
  clock += 400;
  first.record({type: 'start', key: '4,3', predicted: 65 * MB, total: 280 * MB, pending: 0, credit: 0, load: 280 * MB, ceiling: 320 * MB});
  assert.equal(first.events().length, 5, 'only the last events are kept');
  // The tab is killed here: no pagehide. The next load reads what was written.
  const second = createFlightRecorder({storage, now});
  assert.equal(second.previous.events.length, 5);
  assert.deepEqual(second.previous.events.at(-1), {t: 3400, type: 'start', key: '4,3', predicted: 65, total: 280, pending: 0, credit: 0, load: 280, ceiling: 320});
  const lines = describeFlight(second.previous);
  assert.match(lines[0], /last tile event 3 s after it started \(\d\d:\d\d:\d\d\)/);
  assert.match(lines[1], /building at the end: 4,3 ~65 MB/);
  assert.equal(createFlightRecorder({storage, now}).previous.events.length, 0, 'each load starts a fresh log');
});

test('a blocked storage never breaks the page', () => {
  const storage = {getItem() { throw new Error('blocked'); }, setItem() { throw new Error('full'); }};
  const recorder = createFlightRecorder({storage});
  recorder.record({type: 'held', key: '1,1', predicted: 1});
  assert.equal(recorder.previous, null);
  assert.deepEqual(describeFlight(null), ['previous load: no tile events kept']);
});
