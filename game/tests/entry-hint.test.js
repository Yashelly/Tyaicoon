import assert from 'node:assert/strict';
import test from 'node:test';
import {hintText, installEntryHint} from '../src/hud/entry-hint.js';

function setup(storage, touch = true) {
  const items = [], callbacks = [], rig = new EventTarget();
  const element = {ownerDocument:{createElement:()=>({
    dataset:{},classList:{add(){}},remove(){items.splice(items.indexOf(this),1);}
  })}, replaceChildren(){items.length=0;}, append(item){items.push(item);},get childElementCount(){return items.length;}};
  const api=installEntryHint({rig,element,touch,storage,schedule:fn=>callbacks.push(fn)});
  return {element,api,labels:()=>items.map(i=>i.textContent),flush:()=>callbacks.splice(0).forEach(fn=>fn()),
    input:kind=>rig.dispatchEvent(Object.assign(new Event('input'),{kind}))};
}

test('gestures retire only the matching step and progress survives reload',()=>{
  let saved;
  const storage={getItem:()=>saved,setItem:(_,v)=>{saved=v;}};
  const a=setup(storage);
  assert.equal(a.labels().join(' · '),hintText({touch:true}));
  a.input('rotate');a.input('tilt');a.input('focus');a.flush();
  assert.equal(a.labels().length,3);
  a.input('zoom');a.input('zoom');a.flush();
  assert.deepEqual(a.labels(),['Drag','Tap an object']);
  const b=setup(storage,false);
  assert.deepEqual(b.labels(),['Drag to look around','Click an object']);
  b.api.complete('select');b.flush();
  assert.deepEqual(b.labels(),['Drag to look around']);
  b.input('move');b.flush();
  assert.ok(b.element.hidden);
  assert.equal(setup(storage).api.shown(),false);
  assert.equal(setup({}).labels().length,3);
});

test('passing a blocked store still permits independent actions and simultaneous fades',()=>{
  const a=setup({getItem(){throw Error();},setItem(){throw Error();}});
  a.input('move');a.input('zoom');a.flush();
  assert.deepEqual(a.labels(),['Tap an object']);
  a.api.complete('select');a.flush();
  assert.equal(a.element.hidden,true);
});
