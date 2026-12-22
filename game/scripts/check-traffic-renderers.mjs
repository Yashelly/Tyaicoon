// SPDX-License-Identifier: GPL-3.0-or-later
// Run against serve-traffic-lab.mjs with a local tiled city with far traffic.
// The timed viewer never maps a GPU buffer. Readback is confined to this check.
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {PNG} from 'pngjs';

const labUrl = new URL(process.argv[2] ?? 'http://127.0.0.1:5173/traffic-lab.html');
for (const key of ['day', 'paused', 'view', 'recovered']) labUrl.searchParams.delete(key);
labUrl.searchParams.set('test', '1');
const browser = await chromium.launch({channel: 'chrome', headless: true});
const errors = [];
const shots = new Map();
const route = [
  [2620, 0, 0], [2000, .35, 0], [1500, .85, 0], [840, 1.2, 0],
  [230, -1.3, 0], [70, -.3, 0], [11100, 0, 0], [2620, .33, 700],
  [2620, .33, 100000], [2620, .33, 700], [2000, .4, -750], [2620, 0, 0],
];

async function load(mode, noAdapter = false) {
  const page = await browser.newPage({viewport: {width: 1080, height: 660}});
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  if (noAdapter) await page.addInitScript(() => {
    Object.defineProperty(navigator, 'gpu', {value: undefined});
  });
  labUrl.searchParams.set('mode', mode);
  await page.goto(labUrl.href);
  await page.waitForFunction(() => window.lab || window.labError, null, {timeout: 60000});
  const result = await page.evaluate(() => window.lab?.actual ?? window.labError);
  assert.equal(result, noAdapter ? 'gl' : mode, 'Check the actual graphics backend');
  return page;
}

async function verifySelection(page) {
  const counts = await page.evaluate(async views => {
    const {createFarTraffic} = await import('/src/far-traffic.js');
    const {trafficOptions, camera, draw, pose, selection, renderer} = window.lab;
    const reference = await createFarTraffic({...trafficOptions, scene: new trafficOptions.scene.constructor()});
    const {ids, segments, dashArgs, tintArgs} = selection.buffers;
    const read = async attribute => new Uint32Array(await renderer.getArrayBufferAsync(attribute));
    const quad = reference.group.children.find(mesh => mesh.isMesh).geometry;
    const along = reference.group.children.find(mesh => mesh.isLineSegments).geometry.attributes.along.array;
    const counts = [];
    for (const [step, view] of views.entries()) {
      const t = 61200 + step / 8;
      pose(...view);
      draw(t);
      reference.frame(camera, t, {y: -1}, renderer.domElement.height, t * 1000);
      const order = await read(ids), args = await read(dashArgs), lines = await read(tintArgs);
      const n = quad.instanceCount;
      if (args[0] !== quad.index.count || args[1] !== n || lines[0] !== n * 2 || lines[1] !== 1) {
        throw Error('Incorrect indirect counts at step ' + step + ' (' + args[1] + ' vs ' + n + ')');
      }
      for (let i = 0; i < n; i++) {
        if (order[i] >= order.length || (i && order[i] <= order[i-1])) throw Error('Unstable traffic order');
        if (segments.array[12 * order[i] + 11] !== along[2 * i + 1]) throw Error('Incorrect line length');
        for (const [field, name] of ['p0', 'p1', 'piece'].entries()) {
          const values = quad.attributes[name].array;
          for (let k = 0; k < 3; k++) {
            if (values[i * 3 + k] !== segments.array[12 * order[i] + 4 * field + k]) {
              throw Error('Different segment at step ' + step + ', index ' + i);
            }
          }
        }
      }
      counts.push(n);
    }
    reference.dispose();
    return counts;
  }, route);
  assert.ok(counts.includes(0) && counts[0] > 0 && counts[0] === counts.at(-1));
  console.log('Ordered CPU and GPU segments match', counts);
}

async function checkRecovery(page) {
  const pose = await page.evaluate(() => {
    const {pose, controls, camera, renderer} = window.lab;
    pose(1820, .73, 100);
    document.querySelector('#light').click();
    const current = [...camera.position, ...controls.target];
    renderer.backend.device.destroy();
    return current;
  });
  await page.waitForURL(url => url.searchParams.has('recovered'));
  const saved = new URL(page.url()).searchParams;
  assert.ok(saved.has('paused'));
  assert.equal(Number(saved.get('view').split(',')[6]), 17 * 3600);
  await page.waitForFunction(() => window.lab?.actual === 'legacy', null, {timeout: 60000});
  const recovered = await page.evaluate(() => {
    const {controls, camera} = window.lab;
    return [...camera.position, ...controls.target];
  });
  assert.ok(recovered.every((x, i) => Math.abs(x - pose[i]) < 0.0001));
  assert.equal(await page.locator('canvas').count(), 1);
  assert.equal(await page.locator('#light').textContent(), 'Night');
  assert.equal(await page.locator('#pause').textContent(), 'Resume');
  const expected = errors.findIndex(message => message.includes('WebGPU Device Lost:') && message.includes('destroyed'));
  if (expected >= 0) errors.splice(expected, 1);
}

// Compare the traffic contribution against the empty scene on the SAME
// backend. Different MSAA sample locations also affect building edges.
function difference(a, b, backgroundA, backgroundB) {
  let total = 0, changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    let delta = 0;
    for (let j = i; j < i + 3; j++) {
      delta = Math.max(delta, Math.abs(a[j] - (backgroundA?.[j] ?? 0) - b[j] + (backgroundB?.[j] ?? 0)));
    }
    total += delta;
    if (delta > 10) changed++;
  }
  return {mean: total * 4 / a.length, changed};
}

try {
  for (const mode of ['legacy', 'gl', 'gpu', 'compute']) {
    const page = await load(mode);
    const capture = async (time, day, layer, radius = 2620) => {
      await page.evaluate(([time, day, layer, radius]) => {
        const {traffic, draw, pose} = window.lab;
        for (const mesh of traffic.group.children) {
          mesh.visible = layer === 'both' || layer === (mesh.isMesh ? 'dashes' : 'tint');
        }
        pose(radius, .48);
        draw(time, day);
      }, [time, day, layer, radius]);
      return PNG.sync.read(await page.screenshot()).data;
    };
    const empty = await capture(61200, false, 'none');
    const night = await capture(61200, false, 'both');
    const motion = await capture(61200.2, false, 'both');
    const day = await capture(61200.2, true, 'both');
    assert.ok(difference(night, empty).changed > 50, 'No visible traffic');
    assert.ok(difference(night, motion).changed > 10, 'Traffic did not move');
    assert.ok(difference(motion, day).changed > 50, 'Traffic did not change at sunrise');
    const reference = shots.get(mode === 'compute' ? 'gpu' : 'legacy');
    if (reference) {
      const deltas = [
        difference(reference.day, day, reference.empty, empty),
        difference(reference.night, night, reference.empty, empty),
      ];
      console.log(mode, deltas);
      // Rasterization and the legacy paint hash can vary across graphics APIs.
      for (const delta of deltas) assert.ok(delta.mean < (mode === 'compute' ? .05 : 2));
    }
    const signals = [];
    for (const radius of [2620, 11100]) {
      const base = radius === 2620 ? empty : await capture(61200, false, 'none', radius);
      for (const layer of ['dashes', 'tint']) {
        for (const daylight of [false, true]) {
          const image = await capture(61200, daylight, layer, radius);
          const strength = difference(base, image).mean;
          if (reference) {
            const expected = reference.signals[signals.length];
            assert.ok(Math.abs(strength - expected) < expected * .2 + .002,
              mode + ' ' + layer + ' at ' + radius + ' m, day=' + daylight + ': ' + strength + ' vs ' + expected);
          }
          signals.push(strength);
        }
      }
    }
    shots.set(mode, {day, night, empty, signals});
    if (mode === 'compute') {
      await verifySelection(page);
      await checkRecovery(page);
    }
    await page.close();
  }
  const fallback = await load('compute', true);
  assert.equal(await fallback.locator('canvas').count(), 1);
  await fallback.evaluate(() => window.lab.draw(61300));
  await fallback.close();
  assert.deepEqual(errors, []);
  console.log('Traffic renderer checks passed in Chrome', browser.version());
} finally {
  await browser.close();
}
