// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {airframes} from '../src/airframes.js';
import {airframeGeometry, triangleBudget} from '../src/aircraft-geometry.js';
import {createAircraftLayer, lookupAircraft} from '../src/aircraft.js';

const types = Object.keys(airframes);
const close = (a,b,eps=1e-5) => assert.ok(Math.abs(a-b)<eps, a+' != '+b);

test('all 18 airframes have source and field provenance', () => {
  assert.equal(types.length,18);
  for (const [type,a] of Object.entries(airframes)) {
    assert.equal(a.type,type);
    assert.match(a.provenance.url,/^https:\/\//);
    assert.match(a.provenance.date,/^\d{4}-\d{2}-\d{2}$/);
    const {observed,estimated}=a.provenance;
    assert.ok(observed.length && estimated.length,type);
    assert.equal(new Set([...observed,...estimated]).size,observed.length+estimated.length,type);
    for(const field of ['length','span','height','diameter','sweep','dihedral','noseGear',
      'mainGear','track','engineStation','engineOffset','engineDiameter','propDiameter','windows'])
      assert.ok([...observed,...estimated].includes(field),type+' '+field);
  }
});

test('each level has finite indexed geometry within its hard triangle budget and physical extent', () => {
  for(const [type,a] of Object.entries(airframes)) {
    for(const level of ['near','mid','far']) {
      const g=airframeGeometry(a,level);
      try {
        assert.ok(g.index.count>0 && g.index.count/3<=triangleBudget[level],type+' '+level+' '+g.index.count/3);
        for(const attr of Object.values(g.attributes))
          assert.ok([...attr.array].every(Number.isFinite),type+' '+level);
        assert.ok([...g.index.array].every(i=>i<g.attributes.position.count),type+' indices');
        g.computeBoundingBox();
        const size=g.boundingBox.getSize(new T.Vector3());
        assert.ok(size.x>=a.length*.95 && size.x<=a.length*1.15,type+' '+level+' length '+size.x);
        if(a.mount==='rotor') close(size.z,a.span*Math.sqrt(1-.52**2));
        else close(size.z,a.span);
        assert.ok(g.boundingBox.max.y<=a.height*1.18+0.3,type+' '+level+' height '+g.boundingBox.max.y);
        assert.ok(g.boundingBox.min.y>=-0.1,type+' '+level+' ground '+g.boundingBox.min.y);
      } finally { g.dispose(); }
    }
  }
});

test('navigation lamps sit on opposite sides of the aircraft', () => {
  for(const a of Object.values(airframes)) for(const level of ['near','mid','far']) {
    const g=airframeGeometry(a,level);
    const lamps=g.userData.lamps;
    const red=lamps.find(([name])=>name==='red'), green=lamps.find(([name])=>name==='green');
    assert.ok(red && green,a.type+' missing navigation lamps');
    assert.ok(red[3]>0 && green[3]<0,a.type+' port/starboard');
    close(red[1],green[1]); close(red[2],green[2]); close(red[3],-green[3]);
    assert.ok(Math.abs(red[3])<=a.span*.55,a.type+' lamp extent');
    g.dispose();
  }
});

test('registry normalizes known families and falls back safely', () => {
  const cases={A20N:'A320S',B737:'B738',B39M:'B38M',E295:'E195',CRJ7:'CRJ9',
    ' a320 ':'A320',INVALID:'A320',UNKNOWN:'A320','':'A320'};
  for(const [input,type] of Object.entries(cases)) assert.equal(lookupAircraft(input).airframe.type,type,input);
  assert.equal(lookupAircraft(null).airframe.type,'A320');
  assert.equal(lookupAircraft('A320','unknown').livery.code,'DEFAULT');
});

const catalogue={
  DEFAULT:{code:'DEFAULT',name:'Neutral',base:'#ffffff'},
  ABC:{code:'ABC',name:'Example A',base:'#ffffff'},
  XYZ:{code:'XYZ',name:'Example B',base:'#112233'}
};
const layerFor = () => createAircraftLayer({capacity:40,catalogue,atlas:()=>new T.Texture()});
const meshes = layer => layer.group.children.filter(o=>o.isInstancedMesh);
const points = layer => layer.group.children.find(o=>o.isPoints);

test('mixed liveries share one batch per type and level, and capacity is bounded', () => {
  const layer=layerFor();
  const fleet=Array.from({length:40},(_,i)=>layer.createAircraft('A320',i%2?'ABC':'XYZ'));
  assert.ok(fleet.every(Boolean));
  assert.equal(layer.createAircraft('A320','ABC'),null);
  assert.equal(meshes(layer).length,1);
  assert.equal(meshes(layer)[0].count,40);
  const state=meshes(layer)[0].geometry.getAttribute('aircraftState');
  assert.notEqual(state.getY(0),state.getY(1));
  fleet[0].setLevel('mid');
  assert.equal(meshes(layer).length,2);
  assert.equal(meshes(layer).find(m=>m.name==='A320/near').count,39);
  fleet[0].dispose();
  assert.equal(meshes(layer).length,1);
  const replacement=layer.createAircraft('A320','ABC');
  assert.ok(replacement);
  assert.equal(meshes(layer)[0].count,40);
  fleet[1].dispose();
  fleet[1].dispose();
  assert.equal(meshes(layer)[0].count,39);
  layer.dispose();
  assert.equal(layer.group.children.length,0);
  assert.equal(layer.createAircraft("A320"),null);
});

test('pose points nose north, pitches up and rolls right wing down', () => {
  const layer=layerFor(), h=layer.createAircraft('A320','ABC');
  const mesh=meshes(layer)[0], matrix=new T.Matrix4();
  const direction = v => {mesh.getMatrixAt(0,matrix); return new T.Vector3(...v).transformDirection(matrix);};
  h.setPose([10,20,30]);
  let nose=direction([-1,0,0]);
  close(nose.x,0); close(nose.y,0); close(nose.z,-1);
  h.setPose([10,20,30],0,.2,0);
  assert.ok(direction([-1,0,0]).y>0);
  h.setPose([10,20,30],0,0,.2);
  assert.ok(direction([0,0,-1]).y<0);
  h.setPose([10,20,30],Math.PI/2);
  assert.ok(direction([-1,0,0]).x>0.999);
  layer.dispose();
});

test('gear, lights and night LOD change state without clock-driven instance uploads', () => {
  const layer=layerFor(), h=layer.createAircraft('A320','ABC');
  const mesh=meshes(layer)[0], state=mesh.geometry.getAttribute('aircraftState');
  h.setGear(false); close(state.getX(0),0);
  h.setGear(true); close(state.getX(0),1);
  h.setLights(true);
  const kinds=points(layer).geometry.getAttribute('kind');
  assert.ok([...kinds.array].includes(1) && [...kinds.array].includes(2));
  h.setLights(false);
  assert.ok([...kinds.array].every(v=>v===0));
  const versions=[mesh.instanceMatrix.version,state.version,kinds.version];
  layer.setTime(1); layer.setTime(2);
  assert.deepEqual([mesh.instanceMatrix.version,state.version,kinds.version],versions);
  h.setLevel('far'); h.setLights(true);
  const far=meshes(layer)[0];
  layer.setNight(true);
  assert.equal(far.visible,false);
  assert.ok([...kinds.array].some(v=>v>0));
  layer.setNight(false); assert.equal(far.visible,true);
  h.dispose(); assert.equal(points(layer).geometry.drawRange.count,0);
  layer.dispose();
});

test('paint rows are shared, allocated on demand and compacted on withdrawal', () => {
  const layouts=[];
  const layer=createAircraftLayer({catalogue,atlas:(_a,_nose,rows)=>{
    layouts.push(rows.map(s=>s.code));
    return new T.Texture();
  }});
  const first=layer.createAircraft('A320','ABC');
  layer.createAircraft('A320','XYZ');
  layer.createAircraft('A320','XYZ');
  const [mesh]=meshes(layer);
  mesh.onBeforeRender();
  mesh.onBeforeRender();
  first.dispose();
  mesh.onBeforeRender();
  assert.deepEqual(layouts,[['ABC','XYZ'],['XYZ']]);
  assert.equal(mesh.geometry.attributes.aircraftState.getY(0),0);
  assert.equal(mesh.geometry.attributes.aircraftState.getY(1),0);
  layer.dispose();
});

test('fin geometry follows the aft station, with a swept 737 trailing edge and shared Airbus dimensions', () => {
  const shape=type=>{
    const g=airframeGeometry(airframes[type],'near');
    const fin=g.userData.fin;
    g.dispose();
    return fin;
  };
  for(const type of ['A319','A320S','A321','A321S']) assert.deepEqual(shape(type),shape('A320'));
  for(const type of ['B738','B38M']) {
    const {outline,root,trail}=shape(type);
    const chord=outline[2][0]-outline[1][0];
    assert.ok(chord>1.3 && chord<1.9);
    assert.ok(root-trail>1.4);
  }
});

test('fin wash is per handle and survives paint compaction and detail changes', () => {
  const layer=layerFor(), first=layer.createAircraft('A320','ABC'), next=layer.createAircraft('A320','XYZ');
  const state=()=>meshes(layer)[0].geometry.attributes.aircraftState;
  first.setLights({navigation:true});
  next.setLights({logo:true});
  close(state().getZ(0),0);
  close(state().getZ(1),1);
  first.dispose();
  close(state().getZ(0),1);
  next.setLevel('mid');
  close(state().getZ(0),1);
  next.setLights(false);
  close(state().getZ(0),0);
  layer.dispose();
});

test('round fin marks have clearance from both swept edges on every type', () => {
  for(const a of Object.values(airframes)) {
    const g=airframeGeometry(a,'near');
    const {outline,width,height,centre,v,radius}=g.userData.fin;
    const px=width*(1-centre), py=height*(1-v);
    for(const i of [0,2]) {
      const [x,t]=outline[i], [u,s]=outline[i+1];
      const dx=u-x, dy=(s-t)*height;
      const gap=Math.abs(dx*(py-t*height)-dy*(px-x))/Math.hypot(dx,dy);
      assert.ok(gap>radius*1.1,a.type);
    }
    g.dispose();
  }
});
