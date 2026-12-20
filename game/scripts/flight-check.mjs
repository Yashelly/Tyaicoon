// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {mkdir,writeFile} from 'node:fs/promises';
import {PNG} from 'pngjs';

const [base,output='output/flight-check']=process.argv.slice(2);
await mkdir(output,{recursive:true});
const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL||'chrome',headless:true,
  args:process.platform==='darwin'?['--enable-gpu','--use-angle=metal','--ignore-gpu-blocklist']:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const errors=[],report={};
try {
  for(const profile of ['high','low','minimal']) {
    const phone=profile!=='high';
    const page=await browser.newPage({viewport:phone?{width:390,height:844}:{width:1280,height:720},deviceScaleFactor:phone?3:1});
    page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
    page.on('console',m=>{if(m.type()==='error') {errors.push(m.text()); console.error(m.text());}});
    await page.route('**/*',route=>new URL(route.request().url()).origin===new URL(base).origin?route.continue():route.abort());
    await page.goto(new URL('/flight-day.html?shots=1&profile='+profile,base).href);
    await page.waitForFunction(()=>window.__flightDemo,undefined,{timeout:10000});
    report[profile]={};
    for(const name of phone?['above','final']:['final','night','lamps','touchdown','takeoff','above','cockpit']) {
      const result=await page.evaluate(name=>{
        window.__flightDemo.show(name==='night'?'final':name,name==='night');
        return window.__flightDemo.inspect();
      },name);
      report[profile][name]=result;
      console.log(profile,name,result.added,result.stats.visible,result.stats.triangles);
      const capture=await page.screenshot({path:output+'/'+profile+'-'+name+'.png'});
      if(name==='lamps') {
        await page.evaluate(()=>window.__flightDemo.lamps(false));
        const on=PNG.sync.read(capture),off=PNG.sync.read(await page.screenshot());
        const bright=[0,0,0];
        for(let i=0;i<on.data.length;i+=4) {
          const x=(i/4)%on.width,y=(i/4-x)/on.width;
          if(y>on.height*.61 && on.data[i]-off.data[i]>18) bright[2]++;
          else if(y>on.height*.4 && y<on.height*.5 && on.data[i]-off.data[i]>100)
            bright[Number(x>=on.width/2)]++;
        }
        assert.ok(bright[0]>10 && bright[1]>10 && bright[2]>500,'Missing landing beams '+bright);
        result.lampPixels=bright;
        await page.evaluate(()=>window.__flightDemo.lamps(true));
      }
      if(name==='cockpit') {
        const {width,height,data}=PNG.sync.read(capture);
        const aspect=result.papi.map(([x,y])=>{
          let red=0,green=0;
          for(let j=Math.round(y)-3;j<=Math.round(y)+3;j++)
            for(let i=Math.round(x)-3;i<=Math.round(x)+3;i++) {
              assert.ok(i>=0&&i<width&&j>=0&&j<height);
              red=Math.max(red,data[(j*width+i)*4]);
              green=Math.max(green,data[(j*width+i)*4+1]);
            }
          assert.ok(red>180,'PAPI light missing');
          return green>160?'white':'red';
        });
        assert.deepEqual(aspect,['red','red','white','white']);
        result.aspect=aspect;
      }
      if(name==='final') {
        const [x,y]=result.projected[result.stats.aircraft.findIndex(a=>a.number==='QJ116')];
        await page.mouse.click(x,y);
        assert.match(await page.locator('.flight-card').innerText({timeout:2000}),/QJ116/);
        await page.locator('.flight-card button').click();
      }
      assert.equal(result.added,2);
    }
    await page.close();
  }
  assert.deepEqual(errors,[]);
  await writeFile(output+'/flight-check.json',JSON.stringify(report,null,2));
} finally { await browser.close(); }
