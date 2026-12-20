// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'vite';

test('normal city build excludes the aircraft catalogue and its modules', async () => {
  const root=fileURLToPath(new URL('../',import.meta.url));
  let modules=[];
  const result=await build({root,logLevel:'silent',build:{write:false},
    plugins:[{name:'inspect-city-entry',generateBundle() {
      modules=[...this.getModuleIds()];
    }}]});
  assert.ok(modules.some(id=>id.endsWith('/src/main.js')));
  assert.deepEqual(modules.filter(id=>/\/(?:aircraft(?:-[^/]+)?|airframes|liveries)\.(?:js|css|html)(?:\?|$)/.test(id)),[]);
  const outputs=(Array.isArray(result)?result:[result]).flatMap(r=>r.output);
  assert.ok(outputs.some(o=>o.fileName==='index.html'));
  assert.ok(!outputs.some(o=>o.fileName==='aircraft.html'));
  const html=outputs.find(o=>o.fileName==='index.html').source;
  assert.ok(!String(html).includes('aircraft.html'));
});
