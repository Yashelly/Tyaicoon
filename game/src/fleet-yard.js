import * as T from 'three';
import {advanceDrive,initialDrive,lap,runningGear} from './fleet-motion.js';

// A dedicated flat test surface keeps a handling demonstration out of live city streets.
export function drivingYard(asset,spec,camera,controls,turn) {
  const scene=new T.Scene(), sky=new T.HemisphereLight('#fff8e9','#839298',2.4);
  const sun=new T.DirectionalLight('#fff2cd',2);
  sun.position.set(-25,40,18);scene.add(sky,sun,asset.root);
  const asphalt=new T.Mesh(new T.PlaneGeometry(155,125),new T.MeshStandardMaterial({color:'#52565a'}));
  asphalt.rotation.x=-Math.PI/2;asphalt.position.set(7,-.015,15);scene.add(asphalt);
  const points=[];
  function at(d){
    if(d<14)return [d,0];
    d-=14;
    if(d<15*Math.PI)return [14+15*Math.sin(d/15),15*(1-Math.cos(d/15))];
    d-=15*Math.PI;
    if(d<14)return [14-d,30];
    d-=14;return [-15*Math.sin(d/15),15*(1+Math.cos(d/15))];
  }
  for(let d=0;d<lap;d+=3.2){
    for(const n of [d,Math.min(lap,d+1.35)]){const [x,z]=at(n);points.push(new T.Vector3(x,.015,turn*z));}
  }
  const lines=new T.LineSegments(new T.BufferGeometry().setFromPoints(points),new T.LineBasicMaterial({color:'#d9d4b8'}));
  scene.add(lines);
  const state=initialDrive(),gear=runningGear(spec),offset=new T.Vector3();
  const centre=new T.Vector3(),last=new T.Vector3();
  const distance=Math.max(9,spec.length);
  controls.target.set(0,spec.height*.55,0);
  camera.position.copy(controls.target).add(offset.set(distance*.65,distance*.50,-distance*1.35));
  controls.update();
  let elapsed=0, prev, lastNight, lastBeacons;
  function tick(time,night,paused,beacons){
    const dt=prev===undefined?0:Math.min(.10,(time-prev)/1000);prev=time;
    const running=state.distance<lap-1e-6 && !paused;
    if(running)elapsed+=dt;
    while(elapsed>=1/120){advanceDrive(state,gear,1/120,turn);elapsed-=1/120;}
    const {x,z,yaw,tailYaw}=state;
    asset.root.position.set(x-gear.rear*Math.cos(yaw),0,z-gear.rear*Math.sin(yaw));
    asset.root.rotation.set(0,-yaw,0);
    asset.pose(yaw-tailYaw,state.distance,state.steer,gear.base);
    asset.lighting(night,state.braking,beacons,time/1000);
    if(lastNight!==night){
      scene.background=new T.Color(night?'#1e2b3c':'#d9e3e7');sky.intensity=night?.34:2.4;sun.intensity=night?.11:2;
    }
    centre.copy(asset.root.position);centre.y=0;
    offset.copy(centre).sub(last);controls.target.add(offset);camera.position.add(offset);last.copy(centre);
    const changed=running||beacons||lastNight!==night||lastBeacons!==beacons;lastNight=night;lastBeacons=beacons;return changed;
  }
  return {scene,state,tick,dispose(){
    scene.remove(asset.root);
    for(const obj of [asphalt,lines]){obj.geometry.dispose();obj.material.dispose();}
    sun.dispose();
  }};
}
