import test from 'node:test';
import assert from 'node:assert/strict';
import {installEntryHint} from '../src/hud/entry-hint.js';
import {shareView} from '../src/hud/share.js';

function setup(storage, touch = true) {
  const timers = [], rig = new EventTarget();
  const element = {
    ownerDocument: {createElement: () => ({dataset:{}, classList:{add(){}}})},
    replaceChildren() { this.firstElementChild = null; },
    append(item) { assert.ok(!this.firstElementChild); this.firstElementChild = item; },
  };
  const api = installEntryHint({rig, element, touch, storage, schedule:fn=>timers.push(fn)});
  return {element, api, step:()=>element.firstElementChild?.dataset.step,
    flush:()=>timers.splice(0).forEach(fn=>fn()),
    input:kind=>rig.dispatchEvent(Object.assign(new Event('input'),{kind}))};
}

test('only the displayed step advances, including during transition and after reopening', () => {
  let saved;
  const store = {getItem:()=>saved, setItem:(_,v)=>{saved=v;}};
  const a=setup(store);
  assert.equal(a.step(),'move');
  a.input('zoom'); a.api.complete('select'); a.flush();
  assert.equal(a.step(),'move');
  a.input('move'); a.input('move'); a.input('zoom'); a.flush();
  assert.equal(a.step(),'zoom');
  const b=setup(store,false);
  assert.equal(b.step(),'zoom');
  b.input('zoom'); b.flush();
  assert.equal(b.step(),'select');
  b.api.complete('select'); b.flush();
  assert.ok(b.element.hidden);
  assert.equal(saved,'1');
  assert.equal(setup(store).api.shown(),false);
});

test('the previous session migrates once to persistent storage', () => {
  let value;
  const restore = ['localStorage','sessionStorage'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]);
  try {
    Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:()=>value,setItem:(_,v)=>{value=v;}}});
    Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{getItem:()=>'move,select'}});
    const a=setup();
    assert.equal(a.step(),'zoom');
    assert.equal(value,'move,select');
    a.input('zoom'); a.flush();
    assert.equal(value,'1');
  } finally {
    for (const [k,d] of restore) { if (d) Object.defineProperty(globalThis,k,d); else delete globalThis[k]; }
  }
});

test('unavailable storage still allows the current lesson', () => {
  const a=setup({getItem(){throw Error();},setItem(){throw Error();}});
  for (const key of ['move','zoom','select']) {
    assert.equal(a.step(),key);
    a.api.complete(key); a.flush();
  }
  assert.equal(a.element.hidden,true);
});

test('use the touch share sheet, copy on desktop or failure, respect cancellation', async () => {
  const url = 'https://example.test/?cam=1,2,3,4,5';
  const copies = [], device={share:async data=>assert.equal(data.url,url)};
  const options={device,touch:true,title:'Harbor',url,copy:async text=>Boolean(copies.push(text))};
  assert.equal(await shareView(options),'shared');
  device.share=()=>{throw new DOMException('dismissed','AbortError');};
  assert.equal(await shareView(options),'cancelled');
  assert.deepEqual(copies,[]);
  assert.equal(await shareView({...options,touch:false}),'copied');
  device.canShare=()=>false;
  assert.equal(await shareView(options),'copied');
  delete device.canShare;
  device.share=()=>{throw Error('Unavailable');};
  assert.equal(await shareView(options),'copied');
  assert.equal(await shareView({...options,device:{}}),'copied');
  assert.deepEqual(copies,[url,url,url,url]);
  assert.equal(await shareView({...options,copy:async()=>false}),'manual');
});
