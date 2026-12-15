import test from 'node:test';
import assert from 'node:assert/strict';
import {serviceIndex} from '../src/transit-service.js';
import {compileLanePaths,composeRoad,shapeHash} from '../src/transit-lane-path.js';

// A right-angle corner: way 1 runs east along z = 0 to node 11, way 2 runs south from it along x = 210. The timetable
// shape cuts the corner at about 2 m radius; the harness connector is a 10 m quarter circle.
const project=([lon,lat])=>[(lon-25)*65000,(54-lat)*111132];
const unproject=(x,z)=>[25+x/65000,54-z/111132];
function lane(id,way,from,to,points){
  const parts=[];let length=0;
  for(let i=1;i<points.length;i++){
    const [x,z]=points[i-1],[u,v]=points[i],len=Math.hypot(u-x,v-z);
    parts.push({x,z,dx:(u-x)/len,dz:(v-z)/len,at:length,length:len});length+=len;
  }
  return {id,way,from,to,direction:'forward',order:0,offsetM:0,parts,length,lengthM:length,next:[],incoming:[],
    siblings:[],turns:[]};
}
function corner(){
  const east=lane('1:10:11:0:0',1,10,11,[[0,0],[210,0]]),south=lane('2:11:12:0:0',2,11,12,[[210,0],[210,210]]);
  east.next=[{lane:south,turn:'right'}];south.incoming=[east];
  const lanes=new Map([[east.id,east],[south.id,south]]);
  const net={lanes,project,unproject,near:()=>new Set([east,south])};
  const xz=[[0,0],[208,0],[210,2],[210,200]];
  let m=0;const shape=xz.map((p,i)=>{if(i)m+=Math.hypot(p[0]-xz[i-1][0],p[1]-xz[i-1][1]);return [...unproject(...p),m];});
  const arc=[];
  for(let i=0;i<=16;i++){const a=-Math.PI/2+i/16*Math.PI/2;arc.push([200+10*Math.cos(a),10+10*Math.sin(a)]);}
  let am=0;
  const points=arc.map((p,i)=>{if(i)am+=Math.hypot(p[0]-arc[i-1][0],p[1]-arc[i-1][1]);return [...unproject(...p),am];});
  const file={version:1,network:'test',lanes:{[east.id]:east.length,[south.id]:south.length},
    junctions:[{id:'j:11',nodes:[11],approaches:[{lane:east.id,stopLineM:198,source:'derived'}]}],
    connectors:[{id:'c1',junction:'j:11',from:east.id,to:south.id,setbackM:10,endM:10,radiusM:10,status:'ok',points}],
    shapeHashes:{s:shapeHash(shape)},sequences:{s:[[1,'forward',20,209],[2,'forward',209,380]]}};
  return {net,shape,file,east,south};
}
const service=shape=>({trips:[['t','7','bus','South',0,[0,600]]],shapes:{s:shape},
  patterns:[{shape:'s',stops:['a','b'],matches:[[0,0],[shape.at(-1)[2],0]]}]});

test('the shape hash follows the shipped coordinates and nothing else',()=>{
  const {shape}=corner();
  assert.equal(shapeHash(shape),shapeHash(shape.map(p=>[...p])));
  assert.notEqual(shapeHash(shape),shapeHash(shape.map((p,i)=>i===1?[p[0]+1e-6,p[1],p[2]]:p)));
  assert.match(shapeHash(shape),/^[0-9a-f]{8}$/);
});

test('a lane path drives the connector radius inside its window and today\'s path outside it',()=>{
  const {net,shape,file}=corner();
  const lanePaths=compileLanePaths(file,net);
  const index=serviceIndex(service(shape),{net,transitLeg:()=>({matched:false}),lanePaths});
  const today=serviceIndex(service(shape),{net,transitLeg:()=>({matched:false})});
  const {road}=index.plan(['t','7','bus','South',0,[0,600]]);
  const {road:old}=today.plan(['t','7','bus','South',0,[0,600]]);
  assert.equal(lanePaths.report.shapes.s.path,'composite');
  assert.equal(lanePaths.report.shapes.s.connectors,1);
  // Outside the window and at its ends the two paths are the same.
  for(const m of [5,19.9,380.1,400])assert.deepEqual(road.xyAt(m),old.xyAt(m));
  // Inside, the driven path follows the 10 m arc: its turning radius never falls under 9.5 m (today about 2 m).
  let minRadius=Infinity,maxStep=0,maxTurn=0,prev=null;
  for(let m=150;m<=270;m+=.25){
    const [lon,lat,yaw]=road.xyAt(m),[x,z]=project([lon,lat]);
    if(prev){
      const step=Math.hypot(x-prev.x,z-prev.z),turn=Math.abs(Math.atan2(Math.sin(yaw-prev.yaw),Math.cos(yaw-prev.yaw)));
      maxStep=Math.max(maxStep,step);maxTurn=Math.max(maxTurn,turn);
      if(turn>1e-4)minRadius=Math.min(minRadius,step/turn);
    }
    prev={x,z,yaw};
  }
  assert.ok(minRadius>9.5,'driven radius '+minRadius);
  assert.ok(maxStep<.3,'largest step '+maxStep);
  assert.ok(maxTurn<.05,'largest heading change per 0.25 m '+maxTurn);
  let oldMin=Infinity;prev=null;
  for(let m=150;m<=270;m+=.25){
    const [lon,lat,yaw]=old.xyAt(m),[x,z]=project([lon,lat]);
    if(prev){const step=Math.hypot(x-prev.x,z-prev.z),turn=Math.abs(Math.atan2(Math.sin(yaw-prev.yaw),Math.cos(yaw-prev.yaw)));
      if(turn>1e-4)oldMin=Math.min(oldMin,step/turn);}
    prev={x,z,yaw};
  }
  assert.ok(oldMin<5,'today\'s radius '+oldMin);
});

test('the blends are continuous in position and heading',()=>{
  const {net,shape,file}=corner();
  const lanePaths=compileLanePaths(file,net);
  const {road}=serviceIndex(service(shape),{net,transitLeg:()=>({matched:false}),lanePaths})
    .plan(['t','7','bus','South',0,[0,600]]);
  let prev=null;
  for(const range of [[10,50],[350,390]])for(let m=range[0];m<=range[1];m+=.1){
    const [lon,lat,yaw]=road.xyAt(m),[x,z]=project([lon,lat]);
    if(prev && m-prev.m<.11){
      assert.ok(Math.hypot(x-prev.x,z-prev.z)<.15,'jump at metre '+m.toFixed(1));
      assert.ok(Math.abs(Math.atan2(Math.sin(yaw-prev.yaw),Math.cos(yaw-prev.yaw)))<.02,'heading jump at metre '+m.toFixed(1));
    }
    prev={m,x,z,yaw};
  }
});

test('a lane of another length refuses its junction, and the shape keeps today\'s path with the reason',()=>{
  const {net,shape,file,east}=corner();
  file.lanes[east.id]+=.2;
  const lanePaths=compileLanePaths(file,net);
  assert.equal(lanePaths.report.junctions[0].accepted,false);
  assert.match(lanePaths.report.junctions[0].reason,/m long, the file has/);
  assert.equal(lanePaths.pathFor('s',shape),null);
  assert.equal(lanePaths.report.shapes.s.path,'today');
  assert.match(lanePaths.report.shapes.s.reason,/no lane chain/);
});

test('another shape geometry keeps today\'s path for that shape',()=>{
  const {net,shape,file}=corner();
  const lanePaths=compileLanePaths(file,net);
  const moved=shape.map((p,i)=>i===2?[p[0],p[1]+1e-6,p[2]]:p);
  assert.equal(lanePaths.pathFor('s',moved),null);
  assert.match(lanePaths.report.shapes.s.reason,/shapeHash/);
});

test('without a lane path the road and alignment are today\'s objects',()=>{
  const base={xyAt:()=>[0,0,0],offsetAt:()=>0},alignment=()=>null;
  const composed=composeRoad(base,alignment,null);
  assert.equal(composed.road,base);
  assert.equal(composed.alignment,alignment);
});
