import assert from 'node:assert/strict';
import test from 'node:test';
import {buildStreetSpace} from '../src/street-space.js';

const project = (point) => point;
const road = (id, coordinates, properties) => ({
  id,
  geometry: {type: 'LineString', coordinates},
  properties: {kind: 'road', surface: 'asphalt', width: 9, lanes: 3, ...properties},
});

function driveway({reverse=false, coordinates=[[1.5, 12], [0, 0]], properties={}, roadProps={},
                   axis=[[-20,0], [0,0], [20,0]], context=false, extra=[]}={}) {
  const street=road('street', axis, {width:5.5, lanes:2, highway:'residential', ...roadProps});
  street.context=context;
  const path=road('walk', reverse ? [...coordinates].reverse() : coordinates,
    {kind:'path', surface:'paving_stones', width:2, highway:'footway', ...properties});
  const features=[street,path,...extra], saved=structuredClone(features);
  const group=buildStreetSpace(features, project, ()=>0);
  assert.deepEqual(features, saved);
  const mesh=group.getObjectByName('pavement'), pos=mesh.geometry.attributes.position, zs=[];
  for(let i=0;i<pos.count;i++) {
    if(mesh.userData.featureAt({faceIndex:Math.floor(i/3)})===path)zs.push(pos.getZ(i));
  }
  assert.ok(zs.length);
  return zs;
}

test('a short residential footway ends flush with the road on both edges in either direction', () => {
  for(const reverse of [true,false]){
    const zs=driveway({reverse});
    const mouth=zs.filter(z=>z<3.5);
    assert.ok(mouth.length>=3);
    assert.ok(mouth.every(z=>Math.abs(z-2.73)<.001));
    assert.ok(Math.max(...zs)>12);
  }
});

test('crossings, through paths, bridges, intersections and different layers retain their mapped ends', () => {
  const continuation=road('continuation',[[0,0],[0,-9]],{kind:'path',highway:'footway',width:2});
  for(const options of [
    {properties:{footway:'crossing'}}, {properties:{bridge:true}}, {properties:{layer:1}},
    {roadProps:{bridge:true}}, {roadProps:{highway:'primary'}}, {extra:[continuation]},
    {axis:[[-20,0],[0,0],[20,5]]}, {axis:[[-20,0],[0,0]]},
    {extra:[road('across',[[-1,0],[0,0],[1,-6]],{kind:'path',highway:'footway'})]},
    {extra:[road('junction',[[0,0],[0,-6]],{highway:'residential'})]},
    {coordinates:[[0,3],[0,0]]}, {coordinates:[[0,10],[0,4],[0,0]]},
  ]) assert.ok(Math.min(...driveway(options))<.2);
});

test('a road in a neighbouring tile supplies the same edge as a local road', () => {
  const path={coordinates:[[0,12],[0,0]],roadProps:{highway:'service'}};
  const zs=driveway({...path,context:true});
  assert.ok(Math.abs(Math.min(...zs)-2.73)<.001);
  assert.deepEqual(zs,driveway(path));
});

test('directed transit strip stays on the right and stops at a mapped junction', () => {
  const eastbound = road(
    'eastbound',
    [
      [-28, 0],
      [0, 0],
      [28, 0],
    ],
    {transitLanes: [2], oneway: 'yes'},
  );
  const sideStreet = road(
    'side',
    [
      [0, 0],
      [0, 20],
    ],
    {width: 5, lanes: 1},
  );
  const group = buildStreetSpace([eastbound, sideStreet], project, (x, z) => z * 0.025);
  const transit = group.getObjectByName('transit');
  const positions = transit.geometry.attributes.position;
  for (let i = 0; i < positions.count; i += 3) {
    const x = [0, 1, 2].map((j) => positions.getX(i + j));
    assert.ok(Math.max(...x) <= -5.5 || Math.min(...x) >= 5.5);
    for (let j = 0; j < 3; j++) assert.ok(positions.getZ(i + j) >= 1.5);
    assert.equal(transit.userData.featureAt({faceIndex: i / 3}), eastbound);
  }
  const asphalt = group.getObjectByName('asphalt');
  assert.equal(asphalt.userData.featureAt({faceIndex: 0}), eastbound);
  assert.equal(
    asphalt.userData.featureAt({faceIndex: asphalt.geometry.attributes.position.count / 3 - 1}),
    sideStreet,
  );
});

test('indoor surfaces and stairs with modeled decks are delegated, missing decks have a fallback', () => {
  const indoor = road(
    'inside',
    [
      [0, 0],
      [5, 0],
    ],
    {indoor: true},
  );
  const stair = road(
    'stair',
    [
      [0, 0],
      [8, 0],
    ],
    {kind: 'path', highway: 'steps', deck_stair: {target: 'deck'}},
  );
  const withoutDeck = buildStreetSpace([indoor, stair], project, () => 0);
  assert.deepEqual(withoutDeck.userData.stats, {path: 1});
  assert.equal(withoutDeck.getObjectByName('asphalt').userData.featureAt({faceIndex: 0}), stair);
  const withDeck = buildStreetSpace([indoor, stair], project, () => 0, new Map([['deck', () => 0]]));
  assert.equal(withDeck.children.length, 0);
});

test('a modeled terrace and roof driveway have no duplicate at street level', () => {
  const points = [[0, 0], [8, 0]];
  const terrace = road('terrace', points, {kind: 'path', architecture_target: 'museum'});
  const ramp = road('drive', points, {roof_access: {target: 'garage'}});
  assert.equal(buildStreetSpace([terrace, ramp], project, () => 0).children.length, 0);
});

test('a walking route shares the plaza finish inside its outline and remains pickable', () => {
  const way = road('walk', [[0, 0], [20, 0]], {kind: 'path', highway: 'footway',
    surface: 'paving_stones', plazaPavingSpans: [[0.25, 0.75]]});
  const group = buildStreetSpace([way], project, () => 0);
  const overlay = group.getObjectByName('plazaWalk');
  assert.equal(overlay.material.depthWrite, false);
  assert.equal(overlay.material.colorWrite, false);
  assert.equal(overlay.userData.featureAt({faceIndex: 0}), way);
  overlay.geometry.computeBoundingBox();
  assert.equal(overlay.geometry.boundingBox.min.x, 5);
  assert.equal(overlay.geometry.boundingBox.max.x, 15);
  const remaining = group.getObjectByName('pavement').geometry.attributes.position;
  for (let i = 0; i < remaining.count; i++) assert.ok(remaining.getX(i) <= 5 || remaining.getX(i) >= 15);
});

test('bridge footpaths without a join width retain finite vertices and meet the mapped mouth', () => {
  for (const [join, mouthHalfWidth] of [
    [{rise_m: 0.16}, 1],
    [{rise_m: 0.16, edge: [[20, -2], [20, 2]]}, 2],
  ]) {
    const footway = road('approach', [[0, 0], [20, 0]], {
      kind: 'path', highway: 'footway', surface: 'paving_stones', width: 2,
      end_deck_join: {target: 'bridge', ...join},
    });
    const deck = new Map([['bridge', () => 3]]);
    const group = buildStreetSpace([footway], project, () => 0, deck);
    const positions = group.getObjectByName('pavement').geometry.attributes.position;
    assert.ok(positions.array.every(Number.isFinite));
    const lips = new Set();
    for (let i = 0; i < positions.count; i++) {
      if (positions.getX(i) === 20) {
        lips.add(positions.getZ(i));
        assert.ok(Math.abs(positions.getY(i) - 3.78) < 1e-5);
      }
    }
    assert.deepEqual(lips, new Set([-mouthHalfWidth, mouthHalfWidth]));
  }
});

test('a bank path meets both corners of an oblique deck pavement at deck height', () => {
  const way = road('approach', [[0, 0], [10, 0]], {kind: 'path', width: 2, surface: 'paving_stones',
    end_deck_join: {target: 'span', edge: [[11, 3], [10, -1]], rise_m: 0.16}});
  const group = buildStreetSpace([way], project, () => 0, new Map([['span', () => 4]]));
  const points = group.getObjectByName('pavement').geometry.attributes.position;
  const contains = (x, y, z) => Array.from({length: points.count}, (_, i) =>
    Math.hypot(points.getX(i)-x, points.getY(i)-y, points.getZ(i)-z)).some(d => d < 1e-5);
  assert.ok(contains(0, 0.71, -1));
  assert.ok(contains(0, 0.71, 1));
  assert.ok(contains(10, 4.78, -1));
  assert.ok(contains(11, 4.78, 3));
});
