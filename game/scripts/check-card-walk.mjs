// SPDX-License-Identifier: GPL-3.0-or-later
// Exercise a local walk with real clicks and keep the two returns in one session.
// The fixture lists host IDs and map points for a matching city build.
import assert from 'node:assert/strict';
import {mkdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {launch, parseArgs, withParams} from './lib/browser.mjs';

const opts = parseArgs(process.argv.slice(2), {browser:'chrome', gpu:'metal', sizes:'phone,desktop'});
if (!opts.url || !opts.out || !opts.fixture) throw Error('Expected --url, --out and --fixture');
const hosts = JSON.parse(readFileSync(opts.fixture, 'utf8'));
mkdirSync(opts.out, {recursive:true});
const {instance} = await launch({headed:true, browser:opts.browser, gpu:opts.gpu});
try {
  for (const size of opts.sizes.split(',')) {
    const phone = size === 'phone';
    const context = await instance.newContext({
      viewport:phone ? {width:390,height:780} : {width:800,height:600},
      deviceScaleFactor:phone ? 2 : 1, hasTouch:phone, isMobile:phone,
    });
    const page = await context.newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => sessionStorage.setItem('entry-hint-seen','1'));
    await page.goto(withParams(opts.url, {survey:'0', speed:'0', time:'12:00'}));
    await page.waitForFunction(() => window.__sceneReady && window.__viewer?.camera, null, {timeout:180000});
    await page.evaluate(() => window.__sceneReady);
    await page.evaluate(() => document.querySelector('#device-notice button')?.click());
    const act = locator => phone ? locator.tap() : locator.click();
    const tap = (x,y) => phone ? page.touchscreen.tap(x,y) : page.mouse.click(x,y);
    const shot = key => page.screenshot({path:join(opts.out,key+'-'+size+'.jpg'), scale:'css', quality:94});
    async function settle() {
      await page.evaluate(() => window.__viewer.camera.settle());
      await page.waitForTimeout(500);
    }
    const state = () => page.evaluate(() => {
      const c = window.__viewer.camera, d = c.details(), p = c.pose(), body = document.querySelector('.det-body');
      return {id:d?.model?.id, mode:d?.state, on:document.querySelector('#details').dataset.on,
        scroll:body.scrollTop, overflow:body.scrollWidth-body.clientWidth,
        pose:[p.target.x,p.target.y,p.target.z,p.distance,p.polar,p.azimuth],
        back:document.querySelector('#walk-back:not([hidden])')?.textContent};
    });
    const back = page.locator('#walk-back');
    const stack = [];
    async function undo() {
      const {key,saved} = stack.pop();
      await act(back);
      await page.waitForFunction(id => window.__viewer.camera.details()?.model?.id === id, saved.id);
      await settle();
      const now = await state();
      assert.equal(now.on,'true');
      assert.equal(now.mode,saved.mode);
      assert.equal(now.back,saved.back);
      assert.ok(Math.abs(now.scroll-saved.scroll)<=2);
      assert.ok(now.pose.every((x,i) => Math.abs(x-saved.pose[i])<1e-6));
      await shot(key+'-back');
      console.log(size,key,now.mode,'restored',now.id,now.scroll);
    }
    for (const [key,id,lon,lat] of hosts.views) {
      await page.evaluate(async ([lon,lat]) => {
        const c = window.__viewer.camera, [x,z] = c.projectLonLat(lon,lat);
        await c.flyTo({target:{x,z,y:c.elevation(x,z)},distance:84,polar:1,azimuth:.35},{instant:true});
      }, [lon,lat]);
      await settle();
      await page.waitForTimeout(1800);
      const point = await page.evaluate(id => {
        const c = window.__viewer.camera,r = c.rect();
        for (const dx of [0,-5,5,-12,12,-24,24,-40,40,-65,65,-95,95]) {
          for (const dy of [0,5,-5,10,-10,-20,20,-42,42,-72,72,-100,100,-152]) {
            const x = r.width/2+dx, y = r.height/2+dy;
            if (c.pickProbe(x,y)?.id === id) return [r.left+x,r.top+y];
          }
        }
      }, id);
      assert.ok(point,id);
      await tap(...point);
      await page.waitForFunction(id => window.__viewer.camera.details()?.model?.id === id, id);
      await page.waitForTimeout(700);
      assert.ok((await state()).overflow<=1);
      await shot(key+'-short');
      if (key === 'seasons') {
        const text = await page.locator('#details').innerText();
        for (const label of hosts.glosses) assert.ok(text.includes('('+label+')'),label);
        const before = await state();
        await act(page.locator('[data-id="discover-clue"] .det-val'));
        await page.waitForTimeout(350);
        assert.deepEqual(await state(),before);
      }
      if (key === 'ride' || key === 'cities') {
        await act(page.locator('#details .det-more'));
        await page.waitForTimeout(2000);
        await settle();
      }
      const buttons = page.locator('#details .det-flight:visible');
      const target = key === 'seasons' && phone ? buttons.first() : buttons.last();
      await target.scrollIntoViewIfNeeded();
      await page.waitForTimeout(350);
      const saved = await state();
      stack.push({key,saved});
      const action = await target.evaluate(n => n._action);
      await act(target);
      if (key === 'school') {
        await page.waitForTimeout(130);
        await tap(180,290);
      }
      await page.waitForTimeout(1800);
      await settle();
      const miss = await page.evaluate(a => {
        const c = window.__viewer.camera, p = c.pose().target, [x,z] = c.projectLonLat(a.lon,a.lat);
        return Math.hypot(p.x-x,p.z-z);
      }, action);
      assert.ok(key === 'school' ? miss>100 : miss<1);
      assert.equal((await state()).mode,'off');
      assert.ok(await back.isVisible());
      await shot(key+'-target');
      if (key === 'seasons') continue;
      while (stack.length) await undo();
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(250);
    }
    assert.equal(stack.length,0);
    assert.deepEqual(errors,[]);
    await context.close();
  }
} finally { await instance.close(); }
