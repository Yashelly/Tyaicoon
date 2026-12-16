// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {installReplayClock, launch, parseArgs} from './lib/browser.mjs';

// Pin the service day and advance the wall clock in small increments. Large
// seeks rebuild the simulation and cannot establish how long one car waited.
const options = parseArgs(process.argv.slice(2));
const url = new URL(options.url);
const start = Date.parse(options.at);
const seconds = Number(options.seconds ?? 360);
if (!Number.isFinite(start) || !Number.isInteger(seconds) || seconds < 12)
  throw Error('Provide --url, --at with a timezone and --seconds of at least 12.');
const output = options.output ?? 'output/playwright/traffic-camera';
url.searchParams.set('perf', '1');
const hour = String(options.at).match(/T(\d{2}:\d{2}:\d{2})/);
if (!hour || !/(Z|[+-]\d\d:\d\d)$/.test(options.at))
  throw Error('Use an ISO timestamp in the scene timezone, including seconds and UTC offset.');
const [h,m,s] = hour[1].split(':').map(Number);
const serviceSeconds = h * 3600 + m * 60 + s;
url.searchParams.set('time', hour[1].slice(0,5));
const {instance} = await launch();
try {
  await mkdir(output, {recursive:true});
  const page = await instance.newPage({viewport:{width:1440,height:900}});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await installReplayClock(page, options.at);
  await page.goto(url.href);
  await page.waitForFunction(t => document.querySelector('#traffic-state')?.dataset.network === 'lane simulation'
    && Number(document.querySelector('#traffic-state')?.dataset.sampledSeconds) === t, serviceSeconds-s, {timeout:90000});
  await page.evaluate(at => window.setReplayWallTime(at), options.at);
  await page.locator('#clock-speed').selectOption('1');
  const result = await page.evaluate(async ({start, seconds, serviceSeconds}) => {
    const {traffic, streaming, controls} = window.__viewer.debug;
    const recent = new Map(), reappeared = new Set();
    const origin = new Map(), moved = new Set(), longStops = new Set(), workerTimes = new Set();
    let anchors = new Map(), longest = 0, empty = 0, samples = 0, maxAge = 0;
    function observe(t, watchContinuity=false) {
      const current = new Map(), poses = traffic.snapshot();
      empty += Number(!poses.length);
      samples++;
      for (const car of poses) {
        if (watchContinuity) {
          const last = recent.get(car.id);
          if (last && last.sample < samples-1 && t-last.t <= 1 && Math.hypot(car.x-last.x,car.z-last.z) < 3)
            reappeared.add(car.id);
          recent.set(car.id,{x:car.x,z:car.z,t,sample:samples});
        }
        if (!origin.has(car.id)) origin.set(car.id, [car.x,car.z]);
        const [x,z] = origin.get(car.id);
        if (Math.hypot(x-car.x,z-car.z) >= 2) moved.add(car.id);
        let anchor = anchors.get(car.id);
        if (!anchor || Math.hypot(anchor.x-car.x,anchor.z-car.z) >= 2) anchor = {x:car.x,z:car.z,t};
        const wait = t-anchor.t;
        if (wait >= 180) longStops.add(car.id);
        longest = Math.max(longest,wait);
        current.set(car.id,anchor);
      }
      anchors = current;
    }
    const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
    for (let i=0; i<60; i++) {
      observe(traffic.seconds()-serviceSeconds,true);
      const sample = traffic.simulation.sampledSeconds;
      if (Number.isFinite(sample)) {
        workerTimes.add(sample);
        maxAge = Math.max(maxAge, Math.abs(traffic.seconds()-sample));
      }
      await sleep(200);
    }
    for (let t=20; t<=seconds; t+=5) {
      window.setReplayWallTime(new Date(start+t*1000).toISOString());
      const deadline = performance.now()+15000;
      while ((traffic.simulation.sampledSeconds ?? 0)<serviceSeconds+t && performance.now()<deadline) await sleep(40);
      if ((traffic.simulation.sampledSeconds ?? 0)<serviceSeconds+t) throw Error('Traffic worker timed out');
      await sleep(90);
      observe(t);
    }
    return {center:streaming.model.unproject(controls.target.x,controls.target.z), seconds, samples,
      nearStationaryReappearances:reappeared.size, liveWorkerSamples:workerTimes.size, maxLiveSampleAge:maxAge, emptySamples:empty,
      distinctCars:origin.size, movedTwoMetres:moved.size, longestObservedStopSeconds:longest,
      carsStationary180s:longStops.size};
  }, {start,seconds,serviceSeconds});
  await page.screenshot({path:join(output,'camera.png')});
  await writeFile(join(output,'camera.json'),JSON.stringify({url:url.href,at:options.at,...result,errors},null,2)+'\n');
  assert.deepEqual(errors,[]);
  assert.ok(result.liveWorkerSamples>2 && result.movedTwoMetres>0,'Expected live traffic to move in this view');
  if (options.maxLongStops != null) assert.ok(result.carsStationary180s <= Number(options.maxLongStops));
} finally {
  await instance.close();
}
