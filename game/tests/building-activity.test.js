import test from 'node:test';
import assert from 'node:assert/strict';
import {activityIndex, footprintSeed, lightState} from '../src/building-light.js';
import {buildingTitle} from '../src/object-inspection.js';

const at = (profile, hour, day=5, other={}) => lightState({profile,...other},{hour,day,night:1});
test('Building use, weekends, service hours and lifecycle change simulated light', () => {
  assert.ok(at('office',8.5).fraction > at('office',8.5,6).fraction);
  assert.ok(at('residential',19).fraction > at('residential',2).fraction);
  assert.equal(at('dark',19,5,{hours:'24/7',groundHours:'24/7'}).ground,0);
  assert.ok(at('unknown',2,5,{hours:'24/7'}).fraction > .8);
  assert.equal(at('retail',19,5,{hours:'PH off'}).hoursApplied,false);
  const mixed = at('residential',2,5,{groundHours:'24/7'});
  assert.ok(mixed.ground > mixed.fraction);
});
test('Weekly hours handle overnight service, closing days, overrides and malformed clauses', () => {
  const state = (hours,hour,day) => at('retail',hour,day,{hours});
  assert.ok(state('Tu,We,Fr,Sa 11:00-19:00',14,6).fraction > .8);
  assert.ok(state('Tu,We,Fr,Sa 11:00-19:00',14,0).fraction < .1);
  assert.ok(state('Fr 20:00-03:00',2,6).fraction > .8);
  assert.ok(state('Fr 20:00-03:00; Sa off',2,6).fraction < .1);
  assert.ok(state('Mo-Su 08:00-20:00; Su 10:00-16:00',9,0).fraction < .1);
  assert.equal(state('Mo 09:00-12:00,26:00-27:00',9,1).hoursApplied,false);
});
test('Shared schedule slots retain individual, reproducible footprint variation', () => {
  assert.equal(activityIndex({profile:'office'}),activityIndex({profile:'office',facade:'tower'}));
  assert.notEqual(activityIndex({profile:'office'}),activityIndex({profile:'residential'}));
  assert.equal(footprintSeed('building-9007199254740993'),footprintSeed('building-9007199254740993'));
  assert.notEqual(footprintSeed('building-9007199254740992'),footprintSeed('building-9007199254740993'));
});
test('The title prefers mapped identity, then address, then building use', () => {
  const activity = {use:'retail',addresses:[{label:'Pilies g. 1'}]};
  assert.equal(buildingTitle({activity},{overlay:true,name:'Modeled frontage'}),'Pilies g. 1');
  assert.equal(buildingTitle({activity:{...activity,mappedName:'Shop'}}),'Shop');
  assert.equal(buildingTitle({activity:{use:'retail'}}),'Retail building');
  assert.equal(buildingTitle({}),'Building');
});
