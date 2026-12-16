// SPDX-License-Identifier: GPL-3.0-or-later
import {checkProfile} from './lib/check-profile.mjs';
const {host, required} = checkProfile('fountains');
// Run against ./city preview after building the requested scene and the production viewer.
import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {launch, parseArgs, withParams} from './lib/browser.mjs';

const opts = parseArgs(process.argv.slice(2), {
  url: 'http://127.0.0.1:8765', area: host.area, site: host.site,
  out: 'output/playwright/fountains', mode: 'survey',
});
required(opts, 'area');
required(opts, 'site');

const game = opts.mode === 'game';
const {instance} = await launch();
const errors = [], external = [];
try {
  const page = await instance.newPage({viewport: {width: 1360, height: 820}, deviceScaleFactor: 1});
  page.setDefaultTimeout(120000);
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('request', r => {
    if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== new URL(opts.url).origin) external.push(r.url());
  });
  const scenePath = '/generated/' + opts.area + '/scene.json';
  const data = await (await page.request.get(new URL(scenePath, opts.url).href)).json();
  const view = data.fountain_views.find(v => v.id.includes(opts.site) || v.site === opts.site);
  assert.ok(view, 'Missing reviewed camera for ' + opts.site);
  const target = data.fountains.features.find(f => f.id === opts.site);
  assert.ok(target, 'Missing fountain feature ' + opts.site);
  const dir = join(opts.out, opts.area);
  await mkdir(dir, {recursive: true});
  const ready = async () => {
    await page.waitForFunction(() => window.__viewer?.camera && window.__sceneReady);
    await page.evaluate(() => window.__viewer.ready());
    await page.addStyleTag({content: '#map > :not(#viewport), .map-top, .map-bottom, #perf-overlay { visibility:hidden!important }'});
  };
  const url = withParams(opts.url, {scene: scenePath, survey: game ? '0' : '1', view: view.id, time: '12:00', perf: '1'});
  await page.goto(url); await ready();
  const canvas = page.locator('#viewport canvas');
  const count = () => page.evaluate(site => {
    let count = 0;
    window.__viewer.debug.scene.getObjectByName('Fountains')?.traverseVisible(obj => {
      if (obj.isMesh && obj.userData.feature?.id === site) count++;
    });
    return count;
  }, opts.site);
  const dry = await count();
  assert.ok(dry > 0, 'Dry fountain geometry missing');
  await canvas.screenshot({path: join(dir, opts.site + '-dry.png')});
  if (game) {
    await page.goto(withParams(url, {season: 'summer'}));
  } else {
    await page.locator('#fountain-season').click();
    await page.waitForURL(/season=summer/);
  }
  await ready();
  const wet = await count();
  assert.ok(wet > dry, 'The summer scenario should add visible water');
  assert.match(await page.locator('#clock-date').textContent(), new RegExp(data.fountains.scenarioDate));
  await canvas.screenshot({path: join(dir, opts.site + '-summer.png')});
  // Project native rendered triangles from the preset. Pick in the same camera the player sees.
  const pixels = await page.evaluate(site => {
    const {camera, scene, THREE} = window.__viewer.debug;
    const rect = document.querySelector('#viewport canvas').getBoundingClientRect();
    const points = [];
    scene.getObjectByName('Fountains').traverseVisible(mesh => {
      if (!mesh.isMesh || mesh.userData.feature?.id !== site || mesh.isInstancedMesh) return;
      const geometry = mesh.geometry, attr = geometry.attributes.position, indices = geometry.index;
      const faces = Math.floor((indices?.count ?? attr.count) / 3);
      for (let i = 0; i < faces; i += Math.max(1, Math.floor(faces / 16))) {
        const pos = new THREE.Vector3();
        for (let j = 0; j < 3; j++) pos.add(new THREE.Vector3().fromBufferAttribute(attr, indices ? indices.getX(i * 3 + j) : i * 3 + j));
        mesh.localToWorld(pos.divideScalar(3)).project(camera);
        if (pos.z < -1 || pos.z > 1 || Math.abs(pos.x) > .96 || Math.abs(pos.y) > .96) continue;
        points.push({x: rect.left + rect.width * (.5 + pos.x / 2), y: rect.top + rect.height * (.5 - pos.y / 2), d: Math.hypot(pos.x,pos.y)});
      }
    });
    return points.sort((a,b) => a.d - b.d).slice(0, 40);
  }, opts.site);
  const inspector = page.locator('#inspection');
  let picked = false;
  for (const {x,y} of pixels) {
    await page.mouse.click(x,y);
    if ((await inspector.textContent()).includes(opts.site)) {picked = true; break;}
  }
  assert.ok(picked, 'Fountain could not be selected in the preset camera');
  assert.match(await inspector.textContent(), /Summer simulation/);
  assert.ok(await inspector.locator('a[href*="openstreetmap.org"]').count() >= 1);
  assert.deepEqual(errors, []); assert.deepEqual(external, []);
  const report = {area: opts.area, mode: opts.mode, id: opts.site, view: view.name, dryMeshes: dry, summerMeshes: wet,
    selected: await inspector.locator('h3').textContent(), externalRequests: external, pageErrors: errors};
  await writeFile(join(dir, opts.site + '.json'), JSON.stringify(report,null,2) + '\n');
  process.stdout.write(JSON.stringify(report) + '\n');
} finally {
  await instance.close();
}
