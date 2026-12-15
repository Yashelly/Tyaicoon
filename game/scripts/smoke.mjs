// SPDX-License-Identifier: GPL-3.0-or-later
import {chromium} from 'playwright-core';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createInterface} from 'node:readline';

const [site, output = 'output/smoke', ...options] = process.argv.slice(2);
if (!site) throw Error('Pass the packaged site directory followed by an optional screenshot directory.');
const server = spawn('python3', ['-u','-m','http.server','0','--bind','127.0.0.1','--directory',resolve(site)],
  {stdio:['ignore','pipe','ignore']});
let browser;
try {
  const [line] = await once(createInterface({input:server.stdout}), 'line');
  const origin = 'http://127.0.0.1:'+line.match(/port (\d+)/)[1];
  browser = await chromium.launch({channel:process.env.CHROME_CHANNEL || 'chrome', headless:true,
    args:process.platform==='darwin' ? ['--enable-gpu','--use-angle=metal','--ignore-gpu-blocklist'] : ['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page = await browser.newPage({viewport:{width:1050,height:690}});
  const errors = [], loaded = [];
  page.on('pageerror', e => {console.error(e.message); errors.push(e.message);});
  page.on('console', m => {if (['warning','error'].includes(m.type())) console.log(m.text().slice(0,200));});
  page.on('response', r => r.status() >= 400 ? errors.push(r.url()) : loaded.push(r.url()));
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin===origin) return route.continue();
    errors.push(route.request().url());
    return route.abort();
  });
  await mkdir(output,{recursive:true});
  await page.goto(origin+'/?perf=1&time=13:30&season=summer',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.__sceneReady && window.__viewer?.camera,null,{timeout:60000});
  await page.evaluate(()=>window.__sceneReady);
  await page.waitForTimeout(1200);
  const shot = name => page.screenshot({path:resolve(output,name+'.png')});
  const snapshot = () => page.evaluate(()=>({pose:window.__viewer.camera.pose().distance,
    cars:window.__viewer.debug.traffic.snapshot().slice(0,3),
    count:document.getElementById('traffic-state')?.textContent}));
  const start = await snapshot();
  if (options.includes('--harbor')) {
    const transit = await page.evaluate(()=>window.__viewer.debug.traffic.transitStats());
    console.log("Shuttle service",JSON.stringify(transit)?.slice(0,320));
    assert(transit?.candidates > 0, 'No shuttle at the demonstration time');
    assert(loaded.some(url=>url.includes('/transit-')), 'Missing timetable request');
  }
  console.log('Initial view',JSON.stringify(start).slice(0,500));
  await shot('home');
  if (options.includes('--harbor')) {
    await page.mouse.click(471,295);
    await page.waitForTimeout(1400);
    await shot('card');
    assert.equal(await page.evaluate(()=>window.__viewer.camera.selected()?.id),'building-osm-way-1');
    assert((await page.locator('body').innerText()).includes("square to an octagon"), 'Missing tower story');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
  }
  await page.mouse.move(525,345);
  await page.mouse.wheel(0,-230);
  await page.waitForTimeout(1100);
  await page.evaluate(()=>window.__viewer.camera.settle());
  const end = await snapshot();
  assert.notEqual(start.pose,end.pose);
  if(options.includes('--traffic')){
    assert(start.cars.length>0 && end.cars.length>0, 'No traffic');
    assert.notDeepEqual(start.cars,end.cars);
  }
  await page.mouse.click(450,305);
  await page.waitForTimeout(950);
  const selection=await page.evaluate(()=>window.__viewer.camera.selected()?.id);
  console.log('Selected',selection);
  await shot('detail');
  await page.setViewportSize({width:390,height:780});
  await page.waitForTimeout(650);
  await shot('mobile');
  assert(loaded.some(url=>url.includes('-tiles/tile-')));
  assert.deepEqual(errors,[]);
  console.log('Rendered',loaded.length,'requests on loopback.');
} finally {
  await browser?.close();
  server.kill();
}
