import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {phoneUploads} from '../src/gpu-upload.js';
import {scanMap, startScan} from '../src/building-scan.js';
import {createTileManager} from '../src/tiles.js';
import {installFade, setFading} from '../src/hlod-fade.js';

test('a late phone frame admits one upload and a fresh frame catches up', async () => {
  const frames=[], order=[];
  let clock=28;
  const slot=phoneUploads(f=>frames.push(f),()=>clock);
  const jobs=[1,0,2].map(n=>slot(0,()=>true,()=>n).then(()=>order.push(n)));
  frames.shift()(16);
  await Promise.resolve();
  assert.deepEqual(order,[0]);
  clock=33;
  frames.shift()(32);
  await Promise.all(jobs);
  assert.deepEqual(order,[0,1,2]);
});

test('phone slices share a frame limit, prefer the camera and release obsolete jobs', async () => {
  const frames = [], order = [];
  const slot = phoneUploads(f => frames.push(f), () => 16);
  const jobs = [4,2,0,1,3].map(i => slot(0, () => i !== 4, () => i).then(() => order.push(i)));
  assert.equal(frames.length, 1);
  frames.shift()(16);
  await Promise.resolve();
  assert.deepEqual(order,[4,0,1]);
  frames.shift()(32);
  await Promise.all(jobs);
  assert.deepEqual(order,[4,0,1,2,3]);
  assert.equal(frames.length,0);
});

test('preview and full walls use the same scan, roads keep their fade, eviction clears the mask', () => {
  const group = new THREE.Group();
  const wall = new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial());
  const road = new THREE.Mesh(new THREE.PlaneGeometry(),new THREE.MeshStandardMaterial());
  group.add(wall,road);
  const state = {state:'built', displayed:true, entry:{column:-2,row:1}, square:[-500,0,0,500],
    result:{group, elevation:()=>17, buildingBatches:[wall]}, fade:{value:new THREE.Vector2(.7,0)}};
  state.rise = startScan(state,500);
  state.rise.progress = .25;
  installFade(group,state);
  setFading(group,state,true);
  const shader={uniforms:{},vertexShader:'#include <project_vertex>',fragmentShader:'#include <clipping_planes_fragment>'};
  wall.material.onBeforeCompile(shader);
  wall.onBeforeRender(null,null,null,wall.geometry,wall.material);
  const map=scanMap([-3,1,4,3]);
  assert.equal(map.update([state]),1);
  assert.ok(map.intersects(-1,0,4));
  assert.ok(!map.intersects(1,0,4));
  assert.deepEqual(shader.uniforms.hlodFade.value.toArray(),[.25,-1]);
  assert.equal(shader.uniforms.scanOrigin.value,17);
  assert.deepEqual([...map.texture.image.data.slice(4,6)],[.25,17]);
  road.onBeforeRender(null,null,null,road.geometry,road.material);
  assert.deepEqual(shader.uniforms.hlodFade.value.toArray(),[.7,0]);
  state.state='idle';
  assert.equal(map.update([]),0);
  assert.equal(map.texture.image.data[4],-1);
  const version=map.texture.version;
  map.update([]);
  assert.equal(map.texture.version,version);
  map.texture.dispose();
});

test('no scanner before preparation, on cancelled work, or in deterministic shots', async () => {
  for (const ordered of [false,true]) {
    const tiles = [0,1,2].map(column=>({column,row:0,file:column+'.json'}));
    const manifest={version:3,kind:'city-tiles',origin:[0,0],bbox:[-.01,-.01,.01,.01],tile_size_m:500,tiles};
    let now=0, finish;
    const manager=createTileManager({manifest, ordered, now:()=>now, unloadFactor:100,
      fetchJson:async()=>({version:3,buildings:[]}),
      builder:{async build(){return {group:new THREE.Group(),buildingBatches:[{}],bytes:1024,dispose(){}};},
        buildParent(){throw new Error('unexpected parent');}},
      prepare: r=>r.entry.column===1 ? new Promise(resolve=>{finish=resolve;}) : undefined});
    manager.setPreview({duration:500, covers:()=>true});
    function move(x) {
      const cam=new THREE.PerspectiveCamera(42,1,1,200);
      cam.position.set(x,90,251);cam.userData.viewportHeight=740;
      const target=new THREE.Vector3(x,0,250);
      cam.lookAt(target);cam.updateMatrixWorld(true);
      manager.update(cam,target,180);
    }
    move(250);
    await manager.ready();
    now=100;
    move(750);
    await new Promise(resolve=>setTimeout(resolve,0));
    const r=manager.records.get('1,0');
    assert.ok(!r.rise && !r.displayed);
    assert.ok(finish);
    finish();
    await manager.ready();
    assert.equal(Boolean(r.rise),!ordered);
    if (!ordered) {
      now=300; manager.tickFades(now);
      assert.equal(r.rise.progress,Math.fround(.4));
      const threshold = r.fade.value.clone();
      move(1250);
      assert.ok(r.fade.value.equals(threshold));
      manager.tickFades(now - .25);
      assert.ok(r.fade.value.equals(threshold));
      assert.equal(r.rise.progress,Math.fround(.4));
      now=450; manager.tickFades(now);
      assert.equal(r.rise.progress,Math.fround(.2));
      const returning = r.fade.value.clone();
      move(750);
      assert.ok(r.fade.value.equals(returning));
      assert.equal(r.rise.progress,Math.fround(.2));
      now=960; manager.tickFades(now);
      assert.ok(!r.rise && !r.fadingOn);
    }
    await manager.ready();
    manager.dispose();
  }
});
