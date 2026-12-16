import test from 'node:test';
import assert from 'node:assert/strict';
import {discoveries,challenge} from '../src/hud/secret-progress.js';
import {miniature} from '../src/hud/miniature.js';

const profile={heading:'Harbor Secrets', city:'Harbor', storageKey:'harbor:secrets',items:[
  {id:'dock',line:'Ships today.'},{id:'train',delay:true,line:'{years} years'}]};
const [dock,train]=profile.items;

test('a visit is idempotent and completion fires only for a new final ID',()=>{
  let saved='{"found":["dock","dock","removed"]}';
  const store={getItem:()=>saved,setItem:(_,v)=>{saved=v;}};
  const a=discoveries(profile,store);
  assert.equal(a.count,1);
  assert.equal(a.visit({id:'bogus'}),null);
  assert.deepEqual(a.visit(dock),{first:false,complete:false});
  assert.deepEqual(a.visit(train),{first:true,complete:true});
  assert.equal(a.line(train),'14 years');
  assert.equal(a.visit(train).complete,false);
  const b=discoveries({...profile,items:[train,dock]},store);
  assert.equal(b.count,2);
  assert.equal(b.line(train),'15 years');
  assert.ok(!saved.includes('Ships'));
});

test('other tabs join progress, malformed state and blocked storage leave the current game playable',()=>{
  let saved='??';
  const store={getItem:()=>saved,setItem:(_,v)=>{saved=v;}};
  const a=discoveries(profile,store),b=discoveries(profile,store);
  a.visit(train);
  b.visit(dock);
  a.sync();
  assert.equal(a.count,2);
  const c=discoveries(profile,{getItem(){throw Error();},setItem(){throw Error();}});
  c.visit(train);
  assert.equal(c.count,1);
  assert.equal(c.saved,false);
  assert.throws(()=>discoveries({...profile,items:[dock,dock]},store));
});

test('the challenge cannot carry view URL state or clue names',()=>{
  const text=challenge(profile,1,'https://example.test/view/pier/?cam=11,22,33&time=18:00#dock');
  assert.equal(text.url,'https://example.test/');
  assert.match(text.text,/1\/2/);
  assert.doesNotMatch(JSON.stringify(text),/pier|cam|dock|train|18:00/);
});

test('one static mesh per batch, independent motion, release on tile unload',()=>{
  const prop=miniature(p=>{
    p.rod([0,0,0],[0,2,0],.1,'#aaaaaa');
    p.ball(1,2,0,.4,.4,.4,'#ff746d');
    p.part(0,2,0,g=>g.box(0,0,0,1,1,1,'#000000'),(o,t)=>{o.rotation.y=t;});
  });
  assert.equal(prop.root.children.length,2);
  prop.pose(.65);
  assert.equal(prop.root.children[0].rotation.y,.65);
  let disposed=0;
  prop.root.traverse(o=>o.geometry?.addEventListener('dispose',()=>disposed++));
  prop.dispose();
  assert.equal(disposed,2);
});
