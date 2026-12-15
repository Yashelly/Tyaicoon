import test from 'node:test';
import assert from 'node:assert/strict';
import {bodyOverlap,collisionIndex} from '../src/traffic-collisions.js';
import {createTransitMotion} from '../src/traffic-transit-motion.js';

test('scheduled vehicles clear a shared crossing in sequence and stay on their routes',()=>{
  const ids=['eastbound','northbound'];
  function footprint(id,m){
    const east=id===ids[0];
    return {id,part:0,x:east?m:0,z:east?0:m,dx:Number(east),dz:Number(!east),
      length:12,width:2.55,speed:5};
  }
  function rows(id,time){
    if(time<0 || time>60)return [];
    const meter=-30+5*time,body=footprint(id,meter);
    return [{id,busId:id,lane:null,footprints:[body],speed:5,
      pose:{xy:[body.x,body.z,0],meter,speed:5}}];
  }
  const schedule=time=>ids.flatMap(id=>rows(id,time));
  schedule.forTrip=rows;
  schedule.pathAhead=(id,time,horizon)=>{
    const meter=-30+5*time,result=[];
    for(let aheadM=3;aheadM<=horizon;aheadM+=3)
      result.push({...footprint(id,meter+aheadM),aheadM});
    return result;
  };
  const motion=createTransitMotion(schedule,{}),empty=collisionIndex();
  motion.seed(0);
  const passed=new Map();
  for(let t=.5;t<=30;t+=.5){
    motion.advance(t,empty);
    const bodies=motion.bodies();
    assert.equal(bodies.length,2);
    assert.equal(bodyOverlap(bodies[0],bodies[1],0),0);
    for(const [id,pose] of motion.frame().poses)
      if(!passed.has(id) && pose.meter>10)passed.set(id,t);
  }
  assert.equal(passed.size,2);
  assert.ok(Math.abs(passed.get(ids[0])-passed.get(ids[1]))>2);
});

test('a bus waiting at red releases the crossing until its green approaches',()=>{
  const front={id:'bus',part:0,x:0,z:0,dx:1,dz:0,length:12,width:2.5,speed:0};
  const rows=[{id:'bus',lane:null,footprints:[front],pose:{meter:0,xy:[0,0,0],speed:0}}];
  const schedule=()=>rows;
  schedule.pathAhead=(_id,_time,horizon)=>Array.from({length:Math.floor(horizon/3)},(_,i)=>
    ({...front,x:(i+1)*3,aheadM:(i+1)*3}));
  const lane={signal:{},length:40,junctionInset:4};
  const net={unproject:()=>[0,0],snap:()=>({lane,m:25}),lamp:(_lane,time)=>time<30?'red':'green'};
  const motion=createTransitMotion(schedule,net);
  motion.seed(0);
  assert.ok(motion.intent(0,90).heads.get('bus').crossingRoom<5);
  assert.equal(motion.intent(25,90).heads.get('bus').crossingRoom,36);
});

test('a bus physically held behind a queue releases its distant turn',()=>{
  const body=(meter)=>({id:'bus',part:0,x:meter,z:0,dx:1,dz:0,length:8,width:2.5,speed:5});
  const rows=time=>[{id:'bus',lane:null,footprints:[body(time*5)],speed:5,
    pose:{meter:time*5,xy:[time*5,0,0],speed:5}}];
  rows.forTrip=(_id,time)=>rows(time);
  rows.pathAhead=(_id,time,horizon)=>Array.from({length:Math.floor(horizon/3)},(_,i)=>
    ({...body(time*5+(i+1)*3),aheadM:(i+1)*3}));
  const motion=createTransitMotion(rows,{}),obstacles=collisionIndex();
  obstacles.add({...body(10),id:'queued car',length:5});
  motion.seed(0);
  assert.equal(motion.intent(0,90).paths.at(-1).aheadM,90);
  for(let t=.5;t<=12;t+=.5)motion.advance(t,obstacles);
  assert.ok(motion.bodies()[0].x<4);
  assert.equal(motion.intent(12,90).heads.get('bus').maneuverRoom,6);
  for(let t=12.5;t<=16;t+=.5)motion.advance(t,collisionIndex());
  assert.equal(motion.intent(16,90).paths.at(-1).aheadM,90);
});
