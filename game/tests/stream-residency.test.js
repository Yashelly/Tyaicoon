import test from 'node:test';
import assert from 'node:assert/strict';
import {MeshBasicMaterial, Texture} from 'three';
import {streamingMeasures, parseFlags} from '../src/perf.js';
import {depthMaterial} from '../src/warmup.js';
import {fadePartner, setFading} from '../src/hlod-fade.js';

test('ordinary play keeps startup timing only, diagnostic play stays bounded and bench keeps every sample',()=>{
  let entries=[{name:'unrelated'}];
  const clock={measure:(name,options)=>entries.push({name,...options}),
    clearMeasures:name=>{entries=entries.filter(item=>item.name!==name);}};
  const game=streamingMeasures(parseFlags(''),clock);
  game('tile home',{start:0});
  game.opened();
  for(let i=0;i<10000;i++)game('tile '+i,{start:i});
  assert.deepEqual(entries,[{name:'unrelated'},{name:'tile home',start:0}]);
  entries.pop();
  const trace=streamingMeasures(parseFlags('?perf=1'),clock);
  for(let i=0;i<10000;i++){
    trace('tile '+(i%400),{start:i});
    trace('bank home',{start:i});
  }
  assert.equal(entries.length,257);
  assert.equal(entries[0].name,'unrelated');
  assert.equal(entries.at(-1).start,9999);
  const bench=streamingMeasures(parseFlags('?bench=1'),clock);
  for(let i=0;i<300;i++)bench('tile a',{start:i});
  assert.equal(entries.filter(e=>e.name==='tile a').length,300);
});

test('one shared depth warmup is released exactly once when any dependent texture goes away',()=>{
  const map=new Texture(), alphaMap=new Texture();
  const a=new MeshBasicMaterial({map,alphaMap});
  const depth=depthMaterial({},a);
  assert.equal(depthMaterial({},a.clone()),depth);
  let count=0;
  depth.addEventListener('dispose',()=>count++);
  a.dispose();
  assert.equal(count,0);
  map.dispose();
  assert.equal(count,1);
  const fresh=depthMaterial({},a);
  assert.notEqual(fresh,depth);
  alphaMap.dispose();
  assert.equal(count,1);
  assert.notEqual(depthMaterial({},a),fresh);
  map.dispose();
  const custom={};
  assert.equal(depthMaterial({customDepthMaterial:custom},a),custom);
});

test('the compiled fade partner is owned by the base material, not by an individual tile',()=>{
  const base=new MeshBasicMaterial(),warm=fadePartner(base);
  const mesh={isMesh:true,material:base},group={traverse:visit=>visit(mesh)},tile={};
  let count=0;
  warm.addEventListener('dispose',()=>count++);
  assert.equal(fadePartner(base),warm);
  assert.equal(fadePartner(warm),base);
  setFading(group,tile,true);
  assert.notEqual(mesh.material,warm);
  setFading(group,tile,false);
  for(const twin of tile.twins.values())twin.dispose();
  assert.equal(count,0);
  base.dispose();
  base.dispose();
  assert.equal(count,1);
  assert.notEqual(fadePartner(base),warm);
  base.dispose();
});
