// SPDX-License-Identifier: GPL-3.0-or-later
import {checkProfile} from './lib/check-profile.mjs';
const {host, required} = checkProfile('monuments');
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {launch, parseArgs} from './lib/browser.mjs';

const args = parseArgs(process.argv.slice(2), {
  url: 'http://127.0.0.1:8765',
  areas: host.areas,
  output: 'output/playwright/monument-rollout',
});
required(args, 'areas');

const origin = new URL(args.url).origin;
const {instance} = await launch(args);
try {
  await mkdir(args.output, {recursive: true});
  for (const area of args.areas.split(',')) {
    const page = await instance.newPage({viewport: {width: 1000, height: 670}});
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => {
      if (/^https?:/.test(request.url()) && new URL(request.url()).origin !== origin)
        errors.push(request.url());
    });
    const scenePath = '/generated/' + encodeURIComponent(area) + '/scene.json';
    const response = await page.request.get(origin + scenePath);
    assert.ok(response.ok(), 'Missing scene for ' + area);
    const views = (await response.json()).monument_views;
    await page.goto(origin + '/?scene=' + scenePath + '&shots=1');
    await page.waitForFunction(() => window.__viewer && window.__sceneReady, null, {timeout: 120000});
    if (views.length) {
      await page.locator('#monument-test').click();
      for (const view of views) {
        const button = page.locator('button[data-view="' + view.id + '"]');
        assert.ok(!(await button.innerText()).includes(view.name));
        await button.click();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await page.screenshot({path: join(args.output, view.id + '.jpg'), quality: 81});
      }
      await page.getByText('Show names', {exact: true}).click();
    }
    assert.equal(await page.locator('#monument-views button').count(), views.length);
    assert.deepEqual(errors, []);
    console.log(area, views.length);
    await page.close();
  }
} finally {
  await instance.close();
}
