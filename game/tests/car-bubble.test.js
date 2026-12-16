import test from 'node:test';
import assert from 'node:assert/strict';
import {createTrafficState} from '../src/traffic-sim.js';
import {createDrivers,mergeApproaches} from '../src/traffic-drivers.js';
import {buildNetwork} from '../src/traffic-network.js';

const xy = (x, z) => [x / 111320, -z / 111132];
const profile = {weekly: Array.from({length: 7}, () => Array(24).fill(.75))}, date = '2026-12-04';
const lane = (id, way, from, to, s, e) => ({id, way, from, to, coordinates: [xy(...s), xy(...e)], speedKph: 50, order: 0,
  direction: 'forward', highway: 'primary', offsetM: 0});
// A long straight road of four 400 m links: west to east.
function run(limits, bubble, seconds = 120) {
  const raw = {version: 1, bbox: [-.03, -.002, .03, .002], lanes: [0, 1, 2, 3].map(i => lane('l' + i, i + 1, i + 1, i + 2, [-800 + 400 * i, 0], [-400 + 400 * i, 0])),
    crossings: [], turnRestrictions: [], platforms: [], controls: [], signalPlans: {}, movements: [0, 1, 2].map(i => ({from: 'l' + i, to: 'l' + (i + 1), turn: 'through'}))};
  const net = buildNetwork(raw, profile, date);
  net.limits = limits;
  const drivers = createDrivers(net, () => []);
  if (bubble) drivers.setBubble(xy(...bubble.at), bubble.r);
  const frames = [];
  for (let s = 0; s <= seconds; s += 5) frames.push(drivers.poses(xy(0, 0), 2000, s, 5000).map(c => [c.id, c.lane, +c.m.toFixed(3)]));
  return {drivers, frames};
}

test('carBubble off equals today', () => {
  assert.deepEqual(run({carBubble: false}).frames, run({}).frames);
});

test('carBubble: with no bubble there are no cars; with one, cars only on its lanes', () => {
  assert.equal(run({carBubble: true}).frames.at(-1).length, 0);
  const {frames, drivers} = run({carBubble: true}, {at: [200, 0], r: 300});
  const lanes = new Set(frames.flat().map(c => c[1]));
  assert.ok(frames.at(-1).length > 0, 'the bubble has cars');
  assert.ok([...lanes].every(l => l === 'l2' || l === 'l1'), 'only lanes whose midpoint is within 300 m: ' + [...lanes]);
  assert.ok(drivers.bubbleStats.dropped >= 0 && drivers.bubbleStats.cars === frames.at(-1).length);
});

test('carBubble: fewer cars than the whole road, and fed at its entry', () => {
  const whole = run({}).frames.at(-1).length, part = run({carBubble: true}, {at: [200, 0], r: 300}, 300);
  assert.ok(part.frames.at(-1).length < whole);
  assert.ok(part.drivers.bubbleStats.fed > 0, 'cars entered at the bubble edge');
});

test('carBubble is deterministic for the same bubble', () => {
  assert.deepEqual(run({carBubble: true}, {at: [200, 0], r: 300}).frames, run({carBubble: true}, {at: [200, 0], r: 300}).frames);
});

test('a paused flight populates empty lanes without exceeding the car budget', () => {
  const lanes=Array.from({length:8},(_,i)=>lane('jump'+i,i+1,2*i,2*i+1,[900,i*10],[990,i*10]));
  const raw={version:1,bbox:[-.02,-.01,.02,.01],lanes,movements:[],crossings:[],
    turnRestrictions:[],platforms:[],controls:[],signalPlans:{}};
  const net=buildNetwork(raw,profile,date,{carBubble:true,cars:5});
  net.farDemand={read:()=>({perMetre:.12,flow:.15})};
  const drivers=createDrivers(net);
  drivers.setBubble(xy(0,0),200);
  const positions=()=>drivers.poses(xy(930,0),200,0,500).map(c=>[c.id,c.m]);
  assert.equal(positions().length,0);
  drivers.setBubble(xy(930,0),200);
  const first=positions();
  assert.equal(first.length,5);
  drivers.setBubble(xy(940,0),200);
  assert.deepEqual(positions(),first);
  assert.equal(drivers.tick,0);
});

test('a scheduled stand defers upstream entries until the departure and survives a seek', async () => {
  const {createTransitMotion}=await import('../src/traffic-transit-motion.js');
  const raw={version:1,bbox:[-.02,-.01,.02,.01],lanes:[
    lane('feeder',1,1,2,[-200,0],[0,0]),lane('bay',2,2,3,[0,0],[200,0])],
    movements:[{from:'feeder',to:'bay',turn:'through'}],
    crossings:[],turnRestrictions:[],platforms:[],controls:[],signalPlans:{}};
  const net=buildNetwork(raw,profile,date,{carBubble:true});
  net.farDemand={read:()=>({perMetre:.05,flow:.15})};
  const transit=createTransitMotion(()=>[],net);
  transit.stands=new Map([[net.lanes.get('bay'),[-30,15]]]);
  const drivers=createDrivers(net,()=>[],()=>[],{transit});
  drivers.setBubble(xy(0,0),500);
  const at=t=>drivers.poses(xy(0,0),500,t,100);
  assert.equal(at(0).length,0);
  assert.equal(at(14).length,0);
  assert.ok(at(28).some(c=>c.lane==='feeder'));
  assert.equal(at(0).length,0);
});

test('cold starts separate signal queues from the moving stream',()=>{
  const lanes=[lane('west',1,1,2,[-210,0],[-10,0]),lane('east',2,2,3,[-10,0],[190,0])];
  const raw={version:1,bbox:[-.02,-.01,.02,.01],lanes,movements:[{from:'west',to:'east',turn:'through'}],
    crossings:[],turnRestrictions:[],platforms:[],controls:[],signalPlans:{}};
  function starts(aspect){
    const net=buildNetwork(raw,profile,date,{carBubble:true,recordSeed:true});
    net.farDemand={read:()=>({perMetre:.10,movingPerMetre:.015,flow:.15})};
    net.lamp=l=>l.id==='west'?aspect:null;
    const drivers=createDrivers(net);
    drivers.setBubble(xy(0,0),500);
    drivers.seekTo(0);
    return drivers.lastSeed.cars.filter(c=>c.lane==='west');
  }
  const queue=starts('red'),flow=starts('green');
  assert.ok(queue.length>flow.length && flow.length>0);
  assert.ok(queue.at(-1).m<198);
  assert.ok(queue.slice(1).every((c,i)=>c.m-queue[i].m>=7.99));
});

test('two converging approaches share a reservation before the node, ordinary parallel lanes do not', () => {
  const net = buildNetwork({version:1, bbox:[-.03,-.002,.03,.002], lanes:[
    lane('a',1,1,3,[-60,0],[0,0]),
    lane('b',2,2,3,[-60,-12],[0,0]),
    lane('cross',3,4,3,[0,80],[0,0]),
    {...lane('parallel',1,1,3,[-60,0],[0,0]),offsetM:3.2},
    lane('out',4,3,5,[0,0],[80,0]),
  ], movements:['a','b','cross','parallel'].map(from=>({from,to:'out',turn:'through'})),
  controls:[], crossings:[], turnRestrictions:[], platforms:[]},profile,date);
  for(const l of net.lanes.values())l.privateTraffic=true;
  const [a,b,cross,parallel]=['a','b','cross','parallel'].map(id=>net.lanes.get(id));
  const result=mergeApproaches(net.lanes.values());
  assert.ok(result.get(a).inset>20 && result.get(a).inset<30);
  assert.ok(result.get(a).peers.has(b) && result.get(b).peers.has(a));
  assert.ok(!result.has(cross) && !result.get(a).peers.has(parallel));
  b.privateTraffic=false;
  assert.equal(mergeApproaches(net.lanes.values()).size,0);
});

test('the mobile display boundary moves between worker updates',()=>{
  const raw={version:1,bbox:[-.03,-.002,.03,.002],lanes:[lane('a',1,1,2,[-800,0],[800,0])],
    crossings:[],turnRestrictions:[],platforms:[],controls:[],signalPlans:{},movements:[]};
  const sent=[],worker={postMessage:msg=>sent.push(msg)};
  const limits={mobileLanes:true,carBubble:true,carBubbleRadiusM:360};
  const sim=createTrafficState(raw,profile,date,worker,null,{limits});
  assert.equal(sim.bubbleStep,60);
  assert.equal(sim.bubbleDistance(xy(0,0)),Infinity);
  sim.setBubble(xy(0,0));
  assert.equal(sim.bubbleDistance(xy(0,0)),-360);
  assert.equal(sim.bubbleDistance(xy(0,300)),Infinity); // outside the network bounds
  assert.equal(sim.inBubble(xy(380,0)),false);
  sim.setBubble(xy(40,0));
  assert.equal(sim.inBubble(xy(380,0)),true);
  assert.equal(sim.inBubble(xy(-340,0)),false);
  assert.equal(sent.length,1);
  sim.setBubble(xy(65,0));
  assert.equal(sent.length,2);
});
