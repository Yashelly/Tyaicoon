import test from 'node:test';
import assert from 'node:assert/strict';
import {acceleration,aheadObstacle,blockedPastShortLink,createDrivers,hasPriority,laneChange,movementsConflict} from '../src/traffic-drivers.js';
import {buildNetwork,stopInset} from '../src/traffic-network.js';
import {createTrafficState} from '../src/traffic-sim.js';

const xy=(x,z)=>[x/111320,-z/111132];
const profile={weekly:Array.from({length:7},()=>Array(24).fill(.75))};
const date='2026-12-04';
function lane(id,way,from,to,start,end){
  return {id,way,from,to,coordinates:[xy(...start),xy(...end)],speedKph:50,order:0,
    direction:'forward',highway:'primary',offsetM:0};
}
function junction(){
  const lanes=[lane('north',1,1,2,[0,-120],[0,0]),lane('east',2,2,3,[0,0],[120,0]),
    lane('west',3,4,2,[-140,0],[0,0]),lane('south',4,2,5,[0,0],[0,145])];
  return {version:1,bbox:[-.002,-.002,.002,.002],lanes,crossings:[],turnRestrictions:[],
    platforms:[],controls:[{id:'reg',kind:'signal',lanes:['north','west'],xy:xy(0,0)}],
    signalPlans:{'2':{mode:'fixed',offsetSeconds:0,phases:[{approach:'north',green:14},{approach:'west',green:12}]}},
    movements:[{from:'north',to:'east',turn:'left'},{from:'west',to:'south',turn:'right'}]};
}

test('a short link stays clear while a bus crosses its far exit',async()=>{
  const {collisionIndex}=await import('../src/traffic-collisions.js');
  const {prepareTripRoutes}=await import('../src/traffic-demand.js');
  const raw={...junction(),controls:[],signalPlans:{},lanes:[
    lane('approach',1,1,2,[-60,0],[0,0]),lane('link',2,2,3,[0,0],[10,0]),
    lane('exit',3,3,4,[10,0],[10,60])],movements:[
    {from:'approach',to:'link',turn:'through'},{from:'link',to:'exit',turn:'right'}]};
  const net=buildNetwork(raw,profile,date);
  prepareTripRoutes(net);
  const approach=net.lanes.get('approach'),link=net.lanes.get('link');
  const car={id:'driver',lane:approach,m:58,length:4.6,width:1.8,visits:0,history:[1],travel:5,tripMetres:250};
  const buses=collisionIndex(),[x,z]=net.project(xy(10,6));
  assert.equal(blockedPastShortLink(car,link,0,net,buses),false);
  buses.add({id:'bus',x,z,dx:1,dz:0,length:9,width:2.5});
  assert.equal(blockedPastShortLink(car,link,0,net,buses),true);
  assert.deepEqual(car.history,[1]);
});

test('following closes on a slow leader and maintains a standing gap',()=>{
  assert.ok(acceleration(12,14,10,3)<0);
  assert.ok(acceleration(3,14,80,10)>0);
  assert.equal(acceleration(0,14,1.6,0),0);
});
test('a stopped car can bypass a blocked queue through a clear legal sibling lane',()=>{
  const exit={way:9,direction:'forward'},out={lane:exit,turn:'through'};
  const lane={id:'blocked',privateTraffic:true,accessOnly:false,offsetM:0,length:100,
    parts:[{x:0,z:0,dx:1,dz:0,length:100,at:0}],siblings:[],next:[out]};
  const sibling={id:'clear',privateTraffic:true,accessOnly:false,offsetM:3.2,length:100,
    parts:[{x:0,z:0,dx:1,dz:0,length:100,at:0}],siblings:[],next:[out]};
  lane.siblings=[sibling];sibling.siblings=[lane];
  const car={id:'queued',lane,m:30,speed:0,desired:10,length:4.6,width:1.8,
    wait:12,headway:1.4,next:out,braking:true,consider:0};
  const leader={id:'leader',lane,m:35,speed:0,desired:10,length:4.6,width:1.8};
  const rows=new Map([['blocked',[leader,car]],['clear',[]]]);
  const net={profile:{behaviour:{}},lamp:()=>null};
  laneChange(car,rows,net,12);
  assert.equal(car.lane,sibling);
  assert.equal(car.next,out,'the bypass retains the already selected through movement');
  assert.equal(car.changing.from,lane);
});

test('stationary bypass waits at red and never drops a required exit',()=>{
  const exit={way:9,direction:'forward'},wrong={way:10,direction:'forward'};
  const make=()=>{
    const lane={id:'blocked',privateTraffic:true,accessOnly:false,offsetM:0,length:100,
      parts:[{x:0,z:0,dx:1,dz:0,length:100,at:0}],siblings:[],next:[{lane:exit,turn:'through'}]};
    const sibling={id:'clear',privateTraffic:true,accessOnly:false,offsetM:3.2,length:100,
      parts:[{x:0,z:3.2,dx:1,dz:0,length:100,at:0}],siblings:[],next:[{lane:wrong,turn:'through'}]};
    lane.siblings=[sibling];
    const car={id:'queued',lane,m:30,speed:0,desired:10,length:4.6,width:1.8,
      wait:12,headway:1.4,next:lane.next[0],braking:true,consider:0};
    return {lane,sibling,car,rows:new Map([['blocked',[{id:'leader',lane,m:35,speed:0,length:4.6,width:1.8},car]],['clear',[]]])};
  };
  for(const aspect of ['red','amber','walk']){
    const stopped=make();
    laneChange(stopped.car,stopped.rows,{profile:{behaviour:{}},lamp:()=>aspect},12);
    assert.equal(stopped.car.lane,stopped.lane,aspect+' must not trigger a bypass');
  }
  const incompatible=make();
  laneChange(incompatible.car,incompatible.rows,{profile:{behaviour:{}},lamp:()=>null},12);
  assert.equal(incompatible.car.lane,incompatible.lane);
});

test('a stationary bypass rejects occupied target bodies and unsafe follower braking',()=>{
  const make=()=>{
    const exit={way:9,direction:'forward'},out={lane:exit,turn:'through'};
    const lane={id:'blocked',privateTraffic:true,accessOnly:false,offsetM:0,length:100,
      parts:[{x:0,z:0,dx:1,dz:0,length:100,at:0}],siblings:[],next:[out]};
    const sibling={id:'clear',privateTraffic:true,accessOnly:false,offsetM:3.2,length:100,
      parts:[{x:0,z:0,dx:1,dz:0,length:100,at:0}],siblings:[],next:[out]};
    lane.siblings=[sibling];
    const car={id:'queued',lane,m:30,speed:0,desired:10,length:4.6,width:1.8,
      wait:12,headway:1.4,next:out,braking:true,consider:0};
    const leader={id:'leader',lane,m:35,speed:0,desired:10,length:4.6,width:1.8};
    return {lane,sibling,car,rows:new Map([['blocked',[leader,car]],['clear',[]]])};
  };
  const occupied=make();
  occupied.rows.set('clear',[{id:'target-car',lane:occupied.sibling,m:30,speed:0,length:4.6,width:1.8}]);
  laneChange(occupied.car,occupied.rows,{profile:{behaviour:{}},lamp:()=>null},12);
  assert.equal(occupied.car.lane,occupied.lane);

  const busOccupied=make();
  busOccupied.rows.set('clear',[{id:'target-bus',lane:busOccupied.sibling,m:30,length:12,width:2.55,
    footprints:[{id:'target-bus',part:0,x:30,z:3.2,dx:1,dz:0,length:12,width:2.55,layer:0}]}]);
  laneChange(busOccupied.car,busOccupied.rows,{profile:{behaviour:{}},lamp:()=>null},12);
  assert.equal(busOccupied.car.lane,busOccupied.lane,'a stopped bypass must not enter an occupied bus body');

  const atJunction=make();
  atJunction.sibling.junctionInset=8;
  laneChange(atJunction.car,atJunction.rows,{profile:{behaviour:{}},lamp:()=>'green'},12,()=>75);
  assert.equal(atJunction.car.lane,atJunction.lane,'a green does not permit a lane change beyond the target holding line');

  const followerCase=make();
  const follower={id:'fast-follower',lane:followerCase.sibling,m:4,speed:20,desired:25,
    length:7.4,width:2.4,headway:1.4,history:[1]};
  followerCase.rows.set('clear',[follower]);
  laneChange(followerCase.car,followerCase.rows,{profile:{behaviour:{}},lamp:()=>null},12);
  assert.equal(followerCase.car.lane,followerCase.lane,'bypass must preserve a safe gap for the target-lane follower');
});

test('an alongside bus is not a negative-gap following leader',()=>{
  const lane={length:100,parts:[{x:0,z:0,dx:1,dz:0,length:100,at:0}],offsetM:0};
  const car={m:30,length:4.6,width:1.8};
  const bus={m:28,length:12,width:2.55,footprints:[{x:30,z:0,dx:1,dz:0,length:12,width:2.55}]};
  const ahead={m:42,length:12,width:2.55,footprints:[{x:42,z:0,dx:1,dz:0,length:12,width:2.55}]};
  assert.equal(aheadObstacle(bus,car,lane),false);
  assert.equal(aheadObstacle(ahead,car,lane),true);
  assert.equal(aheadObstacle({m:31,length:4.6,width:1.8},car,lane),true,
    'overlapping private cars remain same-lane leaders because they have no swept-body fallback');
});
test('parallel through lanes with separate exits can discharge together; merging paths conflict',()=>{
  const north=i=>({lane:{id:'in'+i,offsetM:i*3,parts:[{dx:0,dz:1}]},
    next:{lane:{id:'out'+i,way:2,offsetM:i*3},turn:'through'}});
  const a=north(0),b=north(1);
  assert.equal(movementsConflict(a,b),false);
  b.next.lane.id=a.next.lane.id;assert.equal(movementsConflict(a,b),true);
});
test('yield sign, right-hand priority and opposing left turn determine passage',()=>{
  const net={lamp:()=>null},driver=(id,dx,dz,turn)=>({id,wait:2,lane:{parts:[{dx,dz}],controls:[]},next:{turn}});
  const north=driver('a',0,-1,'through'),west=driver('b',-1,0,'through');
  assert.equal(hasPriority(north,west,net,0),false);
  west.lane.controls=[{kind:'yield'}];assert.equal(hasPriority(north,west,net,0),true);
  const opposing=driver('c',0,1,'left');assert.equal(hasPriority(north,opposing,net,0),true);
});
test('camera, draw limits, backward seeks and clock sampling do not change a replay from the same start',()=>{
  const net=buildNetwork(junction(),profile,date),run=createDrivers(net),other=createDrivers(net);
  const sample=(sim,t,limit=120)=>sim.poses(xy(0,0),250,t,limit);
  for(let t=0;t<=75;t+=.5)sample(run,t,1);
  sample(other,0);other.poses(xy(110,10),10,25,1);
  assert.deepEqual(sample(run,75),sample(other,75));
  const history=sample(run,45);sample(run,68);assert.deepEqual(history,sample(run,45));
});
test('signal controller and transit progress share stop-line waits and a held service cannot cross a closed approach',()=>{
  const raw=junction(),sim=createTrafficState(raw,profile,date);
  const shape=[xy(-110,0).concat(0),xy(0,0).concat(110),xy(100,0).concat(210)];
  raw.lanes[1].coordinates=[xy(0,0),xy(120,0)];
  const leg=sim.transitLeg(shape[0],shape[2],23,40,{shape,fromMeter:0,toMeter:210});
  assert.equal(leg.matched,true);assert.equal(leg.progress(0),0);assert.equal(leg.progress(leg.duration),1);
  raw.signalPlans['2']={mode:'actuated',vehicleCalls:[],pedestrianCalls:[]};
  const held=createTrafficState(raw,profile,date).transitLeg(shape[0],shape[2],23,40,{shape,fromMeter:0,toMeter:210});
  assert.equal(held.duration,Infinity);assert.ok(held.progress(900)<1);
  assert.equal(held.progress(900),held.progress(3600));
});

test('a stopped car keeps its front bumper upstream of the crossing paint', () => {
  const raw = junction();
  raw.crossings = [{id:'walk', xy:xy(0,0), lanes:['north']}];
  raw.signalPlans['2'] = {mode:'actuated', vehicleCalls:{}, pedestrianCalls:{}};
  const net = buildNetwork(raw, profile, date), drivers = createDrivers(net);
  const approach = net.lanes.get('north');
  let nearestBumper = Infinity;
  for (let t = 0; t <= 90; t += 1) {
    for (const car of drivers.poses(xy(0,0), 200, t, 100)) {
      if (car.lane === approach.id && car.speed < .35) {
        nearestBumper = Math.min(nearestBumper, approach.length - car.m - car.length / 2);
      }
    }
  }
  assert.ok(nearestBumper >= 2.24 && nearestBumper < 2.8, 'stops just before the 1.65 m half-width plus clearance');
});

test('a late detector call releases a queued transit vehicle on its next green', () => {
  const raw = junction();
  raw.signalPlans['2'] = {mode:'actuated',offsetSeconds:0,vehicleCalls:{west:Array.from({length:35},(_,i)=>625+i*2)},pedestrianCalls:{}};
  const net = buildNetwork(raw, profile, date), lane = net.lanes.get('west');
  const release = net.queues.passage(lane, 10);
  assert.ok(release.delay > 480 && release.delay < 720);
  assert.equal(net.lamp(lane, 10 + release.delay), 'green');
  assert.equal(net.queues.passage(lane, 1000).delay, Infinity);
});

test('drivers on an unobstructed straight road retain different cruising and discharge speeds',()=>{
  const straight=junction();
  straight.lanes=[lane('arterial',1,1,2,[-800,0],[800,0])];
  straight.movements=[];straight.controls=[];straight.signalPlans={};
  const net=buildNetwork(straight,profile,date),run=createDrivers(net);
  const a=run.poses(xy(0,0),1000,0,100),b=run.poses(xy(0,0),1000,1,100);
  const previous=new Map(a.map(c=>[c.id,c]));
  const speeds=b.filter(c=>previous.has(c.id)).map(c=>(c.m-previous.get(c.id).m)*3.6);
  assert.ok(speeds.length>=10);
  assert.ok(new Set(speeds.map(Math.round)).size>=5);
  assert.ok(Math.max(...speeds)-Math.min(...speeds)>10);
});


test('a vehicle stops upstream of the outer crossroad lane, including a split signal node',()=>{
  const raw={...junction(),signalPlans:{},lanes:[
    lane('near',1,1,2,[0,-120],[0,0]),
    lane('far',1,2,3,[0,0],[0,80]),
    lane('cross',3,4,5,[-50,2],[0,2]),
    {...lane('cross-wide',3,4,5,[-50,2],[0,2]),order:1,offsetM:-7},
    lane('cross-exit',3,5,6,[0,2],[50,2]),
  ],movements:[{from:'near',to:'far',turn:'through'},{from:'cross',to:'cross-exit',turn:'through'}],
  controls:[{id:'reg',kind:'signal',controller:'junction',lanes:['near','cross'],xy:xy(0,0)}]};
  const net=buildNetwork(raw,profile,date);
  const approach=net.lanes.get('near'),exit=net.lanes.get('far');
  assert.ok(approach.junctionInset>6 && approach.junctionInset<8);
  assert.ok(stopInset(approach,4.6)>9);
  assert.ok(Math.abs(stopInset(approach,12)-stopInset(approach,4.6)-3.7)<1e-8);
  assert.ok(Math.abs(stopInset(exit,4.6)-2.9)<1e-8);
});

test('a short controlled pocket keeps a queued car upstream until it can cross',()=>{
  const raw={...junction(),signalPlans:{},lanes:[
    lane('approach',1,1,2,[-68,0],[0,0]),
    lane('pocket',2,2,3,[0,0],[9,0]),
    lane('exit',2,3,4,[9,0],[90,0]),
    {...lane('crossing',3,5,3,[9,-40],[9,0]),offsetM:5},
  ],controls:[{id:'reg',kind:'signal',lanes:['pocket'],xy:xy(9,0)}],
  movements:[{from:'approach',to:'pocket',turn:'through'},{from:'pocket',to:'exit',turn:'through'}]};
  const net=buildNetwork(raw,profile,date);
  net.lamp=(road,time)=>road.id==='pocket'?(time<22?'red':'green'):null;
  net.queues.serviceOpen=()=>true;
  const drivers=createDrivers(net);
  const sample=time=>drivers.poses(xy(0,0),120,time,100);
  const queued=sample(19).filter(c=>c.lane==='approach');
  assert.ok(queued.some(c=>c.speed<.35));
  assert.equal(sample(19).some(c=>c.lane==='pocket'),false);
  let crossed=false;
  for(let time=22;time<=36;time+=.5)crossed||=sample(time).some(c=>c.lane==='pocket');
  assert.ok(crossed);
});

test('cold starts and boundary arrivals cannot seed past a transit-safe stop line',()=>{
  const net=buildNetwork(junction(),profile,date);
  net.lamp=()=> 'red';
  const scheduled=()=>[];
  scheduled.holdSetback=()=>16;
  const drivers=createDrivers(net,scheduled);
  const approach=net.lanes.get('north');
  for(const time of [0,20,60]){
    const cars=drivers.poses(xy(0,-50),200,time,100).filter(c=>c.lane==='north');
    assert.ok(cars.length);
    assert.ok(cars.every(c=>c.m+c.length/2<=approach.length-16+.001));
  }
});

test('lane preview: a short controlled pocket keeps a queued car upstream until it can cross',()=>{
  const raw={...junction(),signalPlans:{},lanes:[
    lane('approach',1,1,2,[-68,0],[0,0]),
    lane('pocket',2,2,3,[0,0],[5,0]),
    lane('exit',2,3,4,[5,0],[90,0]),
    {...lane('crossing',3,5,3,[5,-40],[5,0]),offsetM:5},
  ],controls:[{id:'reg',kind:'signal',lanes:['pocket'],xy:xy(9,0)}],
  movements:[{from:'approach',to:'pocket',turn:'through'},{from:'pocket',to:'exit',turn:'through'}]};
  const net=buildNetwork(raw,profile,date,{carBubble:true});
  net.lamp=(road,time)=>road.id==='pocket'?(time<22?'red':'green'):null;
  net.queues.serviceOpen=()=>true;
  const drivers=createDrivers(net);
  drivers.setBubble(xy(0,0),600);
  const sample=time=>drivers.poses(xy(0,0),120,time,100);
  const queued=sample(19).filter(c=>c.lane==='approach');
  assert.ok(queued.some(c=>c.speed<.35));
  assert.equal(sample(19).some(c=>c.lane==='pocket'),false);
  let crossed=false;
  for(let time=22;time<=36;time+=.5)crossed||=sample(time).some(c=>c.lane==='pocket');
  assert.ok(crossed);
});
