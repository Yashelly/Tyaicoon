import * as T from 'three';
import {bodyFootprints} from './transit-footprints.js';
import {drivingYard} from './fleet-yard.js';
import {variation, vehicleTemplate} from './vehicle-fleet.js';

// A shelter may stand several metres behind the boarding kerb.
function boardingLane(platform,roads,project) {
  const [px,pz]=project(platform.properties.gtfsXY??platform.geometry.coordinates);
  let nearest=null;
  for(const f of roads){
    const p=f.properties;
    if(p.kind!=='road'||p.tunnel||f.geometry.type!=='LineString'||!['primary','secondary','tertiary','residential','busway'].includes(p.highway))continue;
    const points=f.geometry.coordinates.map(c=>project(c));
    for(let i=1;i<points.length;i++){
      const [x,z]=points[i-1], dx=points[i][0]-x,dz=points[i][1]-z,len=Math.hypot(dx,dz);
      if(!len)continue;
      const t=T.MathUtils.clamp(((px-x)*dx+(pz-z)*dz)/(len*len),0,1);
      const cx=x+t*dx,cz=z+t*dz,d=Math.hypot(px-cx,pz-cz);
      if(d>45||d>=(nearest?.d??Infinity))continue;
      const side=(-dz*(px-cx)+dx*(pz-cz)>=0)?1:-1;
      const nx=-dz/len*side,nz=dx/len*side;
      const offset=Math.max(0,(p.width??6)/2-1.6);
      nearest={d,x:cx+nx*offset,z:cz+nz*offset,theta:Math.atan2(nz,nx)};
    }
  }
  return nearest;
}

export function installFleet({fleet,scene,model,platforms,roads,camera,controls,render,onDisplayChange}) {
  const panel=document.querySelector('#fleet-panel');
  const stop=[...platforms.values()].find(f=>f.properties.platformCode===fleet.demo.platform);
  const frame=stop && boardingLane(stop,roads,model.project);
  if(!frame)return;
  panel.hidden=false;
  const get=id=>document.getElementById('fleet-'+id);
  const choice=get('model'), color=get('color'), generation=get('generation'), pose=get('joint'), pair=get('pair');
  const add=(select,value,label)=>select.add(new Option(label,value));
  // Options added here are removed by dispose(), so a reinstall (its tile reloaded) starts clean.
  const firstModel=choice.options.length, firstColor=color.options.length;
  fleet.models.forEach(m=>add(choice,m.id,m.name));
  fleet.palette.forEach(p=>add(color,p.family,p.family));
  const controlsBox=get('options'), label=get('location');
  label.textContent=fleet.demo.name+' · staged display';
  const drive=get('drive'), pause=get('pause'), readout=get('readout');
  let active=[],yard,lastNight,lastBlue,footprints=[];
  function clear(){
    yard?.dispose();yard=null;lastNight=undefined;lastBlue=undefined;
    for(const entry of active){scene.remove(entry.root);entry.dispose();}
    active=[];footprints=[];
  }
  function show(){
    clear();
    const spec=fleet.models.find(m=>m.id===choice.value);
    controlsBox.hidden=!spec;
    if(!spec){drive.checked=false;onDisplayChange?.([]);render();return;}
    get('blue-label').hidden=!spec.serviceKit;
    if(!spec.serviceKit)get('blue').checked=false;
    pair.disabled=drive.checked;pause.checked=false;
    get('direction-label').hidden=get('pause-label').hidden=readout.hidden=!drive.checked;
    label.textContent=[fleet.demo.name+' · staged display',spec.eraNote].filter(Boolean).join(' · ');
    color.disabled=Boolean(spec.paint);
    generation.disabled=Boolean(spec.shape)||spec.body==='transit'||['van','truck'].includes(spec.body);
    pose.disabled=!spec.joint||drive.checked;
    const nx=Math.cos(frame.theta),nz=Math.sin(frame.theta);
    const origin=new T.Vector3(frame.x,0,frame.z);
    const forward=new T.Vector3(nz,0,-nx),right=new T.Vector3(nx,0,nz);
    let sibling=null;
    if(pair.checked&&!drive.checked) {
      sibling=spec.body==='transit'?fleet.models.find(m=>m.body==='transit' && !!m.trolley!==!!spec.trolley):
        fleet.models.find(m=>m.body===spec.body && m.id!==spec.id);
    }
    const distance=sibling?(spec.length+sibling.length)/2+1.4:0;
    function place(m,along){
      const mode=m.trolley?'trolleybus':'bus';
      const trip=fleet.demo.displays.find(d=>d.mode===mode && (!m.estimatedRoutes || m.estimatedRoutes.includes(d.route)));
      const display=m.body!=='transit'?'':trip?trip.route+'  '+trip.destination:m.estimatedRoutes?.[0]??'';
      const v=variation(fleet.palette,m.id+fleet.demo.platform);
      const tint=m.paint||fleet.palette.find(p=>p.family===color.value)?.tones[0]||v.paint;
      const asset=vehicleTemplate(m,{older:!['transit','van','truck'].includes(m.body) && (generation.value==='older'||generation.value==='auto'&&v.older),display});
      asset.root.userData.inspectMoving = () => ({read:() => active.includes(asset) ? {
        id:'display-'+m.id,properties:{kind:'vehicle',name:m.name,inspectionRows:{
          Type:m.body,Length:m.length+' m',Display:display,Location:fleet.demo.name,Evidence:'Staged fleet model'}}} : null});
      asset.root.traverse(o=>{if(o.name==='paint')o.material.color.set(tint);});
      asset.pose(Number(pose.value)*Math.PI/180);
      asset.root.rotation.y=Math.atan2(nx,nz);
      asset.root.position.copy(origin).addScaledVector(forward,along);
      asset.root.position.y=model.elevation(asset.root.position.x,asset.root.position.z)+.68;
      const {x,z}=asset.root.position,half=m.length*.34;
      const slope=(model.elevation(x+half*forward.x,z+half*forward.z)-model.elevation(x-half*forward.x,z-half*forward.z))/(2*half);
      asset.root.rotateZ(Math.atan(slope));
      const body=bodyFootprints({x,z,yaw:Math.atan2(nx,nz),id:'display-'+m.id,
        length:m.length,width:m.width,joint:m.joint,bend:Number(pose.value)*Math.PI/180});
      footprints.push(body.map(rect=>({...rect,y:model.elevation(rect.x,rect.z)})));
      scene.add(asset.root);active.push(asset);
    }
    place(spec,0);if(sibling)place(sibling,-distance);
    const focus=origin.clone().addScaledVector(forward,-distance/2);
    focus.y=model.elevation(focus.x,focus.z)+spec.height*.54+.68;
    const size=Math.max(7,spec.length+distance);
    controls.minDistance=1.5;
    controls.target.copy(focus);
    const views={street:[.64,-1.14,.43],front:[1.15,.1,.20],side:[.05,1.22,.21],rear:[-1.15,.12,.22],above:[.25,.25,1.65],district:[2.9,-4.5,2.4]};
    const [along,across,up]=views[get('view').value];
    camera.position.copy(focus).addScaledVector(forward,size*along).addScaledVector(right,size*across);
    camera.position.y+=size*up;
    if(drive.checked)yard=drivingYard(active[0],spec,camera,controls,Number(get('direction').value));
    onDisplayChange?.(yard?[]:footprints);
    controls.update();render();
  }
  const inputs=[choice,color,generation,pose,pair,drive,get('direction'),get('view')];
  for(const input of inputs)input.addEventListener('change',show);
  const requested=new URLSearchParams(location.search).get('fleet');
  if(fleet.models.some(m=>m.id===requested)){
    choice.value=requested;drive.checked=new URLSearchParams(location.search).get('drive')==='1';show();
  }
  const timeControl=document.getElementById('stop-light');
  return {yardScene:()=>yard?.scene,present:()=>active.length>0 || Boolean(yard),
  // Removes the vehicles, the yard and the panel wiring (version 3: the display's tile was evicted).
  dispose(){
    clear();onDisplayChange?.([]);
    for(const input of inputs)input.removeEventListener('change',show);
    while(choice.options.length>firstModel)choice.remove(firstModel);
    while(color.options.length>firstColor)color.remove(firstColor);
    panel.hidden=true;controlsBox.hidden=true;
  },
  tick(time){
    const night=timeControl?.value==='night';
    if(yard){
      if(yard.tick(time,night,pause.checked,get('blue').checked))render();
      const state=yard.state;
      const text=Math.round(state.speed*3.6)+' km/h · '+Math.floor(state.distance)+' m'+
        (choice.selectedOptions[0] && fleet.models.find(m=>m.id===choice.value)?.joint
          ? ' · articulation '+Math.round((state.yaw-state.tailYaw)*180/Math.PI)+'°' : '');
      if(readout.textContent!==text)readout.textContent=text;
      return yard.scene;
    }
    const blue=get('blue').checked && active.length>0;
    if(lastNight!==night || blue || lastBlue!==blue){
      active.forEach((entry,i)=>entry.lighting(night,false,Boolean(blue&&i===0),time/1000));
      lastNight=night;lastBlue=blue;render();
    }
  }};
}
