import test from 'node:test';
import assert from 'node:assert/strict';
import {trafficRole, demandScale, prepareTripRoutes, tripOptions} from '../src/traffic-demand.js';

test('a courtyard has a local origin and destination but cannot carry a through trip', () => {
  function lane(id, highway) { return {id,highway,next:[],incoming:[]}; }
  function link(from,to) { from.next.push({lane:to}); to.incoming.push(from); }
  const main=lane('avenue','primary'), street=lane('next block','primary');
  const yard=lane('yard entrance','service'), tip=lane('garage','service');
  const closed={...lane('private','service'),access:'private'};
  link(main,street); link(main,yard); link(yard,street); link(yard,tip); link(yard,closed);
  const lanes=[main,street,yard,tip,closed];
  prepareTripRoutes({profile:{},lanes:new Map(lanes.map(l=>[l.id,l]))});
  const options=(car,lane,draw)=>tripOptions(car,lane,lane.next.filter(m=>m.lane.privateTraffic),draw).map(m=>m.lane);
  const passing={tripMetres:500,travel:10}, arriving={tripMetres:500,travel:550};
  assert.deepEqual(options(passing,main,0),[street]);
  assert.deepEqual(options(arriving,main,.001),[yard]);
  assert.deepEqual(options({...arriving,localDestination:true},yard,0),[tip]);
  assert.deepEqual(options(passing,yard,0),[street]);
  assert.deepEqual(options(arriving,tip,0),[]);
  assert.equal(closed.privateTraffic,false);
});

test('legacy roads retain the motorcar override and city demand settings control local density', () => {
  assert.equal(trafficRole({highway:'service',access:'private',motorcar:'yes'}),'local-access');
  assert.equal(trafficRole({highway:'tertiary',motorcar:'destination'}),'local-access');
  assert.equal(trafficRole({highway:'primary',motorcar:'yes','motorcar:direction':'private'}),'restricted-access');
  assert.equal(demandScale('local-access','service',{serviceAccess:0}),0);
  assert.equal(demandScale('local-access','residential',{localAccess:.16}),.16);
  assert.equal(demandScale('local-access','service',{serviceAccess:-5}),.008);
  assert.equal(demandScale('through','trunk'),1);
});

test('a short receiving link cannot hide a queue immediately beyond the junction',async()=>{
  const {receivingSpace}=await import('../src/traffic-queues.js');
  const end={length:80,soleExit:null}, short={length:3,soleExit:end};
  const tail=lane=>lane===end?{m:5,length:6}:null;
  assert.equal(receivingSpace(short,8,tail),false);
  assert.equal(receivingSpace(short,4,tail),true);
});
