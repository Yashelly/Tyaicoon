import test from 'node:test';
import assert from 'node:assert/strict';
import {activityIndex, footprintSeed, lightState, setNightLook, windowSpec} from '../src/building-light.js';
import {windowProfiles} from '../src/night-look.js';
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

test('offices wind down after closing without extending visitor or shop hours',()=>{
  const hours='Mo-Th 08:00-17:00; Fr 08:00-15:45';
  const friday=h=>at('office',h,5,{hours});
  assert.equal(friday(15.75).fraction,friday(15.5).fraction);
  assert.ok(friday(16.5).fraction>friday(18).fraction && friday(18).fraction>friday(20).fraction);
  assert.equal(friday(16.5).ground,.025);
  assert.equal(at('retail',16.5,5,{hours}).fraction,.025);
  assert.equal(at('public',16.5,5,{hours,groundHours:'24/7'}).ground,.94);
  assert.equal(at('office',16,6,{hours}).fraction,.025);
  assert.equal(at('office',2,5,{hours:'24/7'}).fraction,.83);
  assert.ok(at('industrial',.5,0,{hours:'Sa 16:00-23:45'}).fraction>.3);
  assert.equal(at('industrial',.5,1,{hours:'Sa 16:00-23:45'}).fraction,.025);
  assert.equal(at('dark',16,5,{hours}).fraction,0);
});

test('lighting updates apply only to an older table at the same clock site',()=>{
  const clock={timeZone:'UTC',longitude:10,latitude:60};
  const stored={reviewed:'2026-01-01'}, latest={reviewed:'2026-02-01'};
  const bundled={clock,window_profiles:latest};
  const scene={clock,window_profiles:stored};
  assert.equal(windowProfiles(scene,bundled),latest);
  assert.equal(windowProfiles({...scene,clock:{...clock,longitude:10.1}},bundled),stored);
  assert.equal(windowProfiles(scene,null),stored);
  assert.equal(windowProfiles(bundled,scene),latest);
  assert.equal(windowProfiles({window_profiles:{}},bundled).reviewed,undefined);
});

test('workplace lighting preserves lifecycle and the original mapped purpose',()=>{
  const spec={profile:'industrial',hours:'Mo-Fr 08:00-17:00'};
  setNightLook({window_profiles:{workplaces:{club:{glass:['#506070'],storey_m:3.6}}}});
  try {
    assert.equal(windowSpec(spec,'club').profile,'office');
    assert.equal(windowSpec(spec,'club').hours,spec.hours);
    assert.equal(spec.profile,'industrial');
    assert.equal(windowSpec(spec,'elsewhere'),spec);
    for(const profile of ['dark','continuous'])assert.equal(windowSpec({profile},'club').profile,profile);
  } finally {setNightLook();}
});
