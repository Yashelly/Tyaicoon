// SPDX-License-Identifier: GPL-3.0-or-later
import * as T from 'three';
import {airframes} from './airframes.js';
import {airframeGeometry} from './aircraft-geometry.js';
import {paintAtlas} from './aircraft-paint.js';
import {parseLiveries, resolveLivery} from './liveries.js';

// Vite imports raw text, never parsing untrusted JSON at bundle time. Node tests supply their own files.
export const liveries = parseLiveries(import.meta.env
  ? import.meta.glob('../liveries/*.json', {query:'?raw', import:'default', eager:true}) : {});
const families = [
  [/^A318/,'A319'], [/^A19N/,'A319S'], [/^A20N/,'A320S'], [/^A21/,'A321S'], [/^A32/,'A320'],
  [/^(BCS|A22)/,'BCS3'], [/^B3[789X]M/,'B38M'], [/^B73/,'B738'],
  [/^(A3[3458]|B7[4678])/,'A333'], [/^E(95|29)/,'E195'], [/^E[127]/,'E190'],
  [/^AT/,'AT76'], [/^DH8/,'DH8D'], [/^CRJ/,'CRJ9'], [/^C[125]5/,'C25C'],
  [/^C1/,'C172'], [/^(R22|R66|EC1|H1)/,'R44']
];
export function lookupAircraft(type, airline, catalogue=liveries) {
  const key=typeof type==='string'?type.trim().toUpperCase():'';
  const id=Object.hasOwn(airframes,key)?key:families.find(([re])=>re.test(key))?.[1] ?? 'A320';
  return {airframe:airframes[id],livery:resolveLivery(catalogue,airline,id)};
}

// One point buffer across types and levels. State changes write just that handle's positions and masks.
// A clock seek or a paused frame needs a single uniform update, regardless of fleet size.
const lightKind = {red:1,green:2,white:3,beacon:4,strobe:5,landing:6};
const slots=9;
function lightLayer(capacity) {
  const g=new T.BufferGeometry();
  const positions=new T.BufferAttribute(new Float32Array(capacity*slots*3),3);
  const kinds=new T.BufferAttribute(new Float32Array(capacity*slots),1);
  g.setAttribute('position',positions);
  g.setAttribute('kind',kinds);
  g.setDrawRange(0,0);
  const clock={value:0};
  const material=new T.ShaderMaterial({
    uniforms:{clock}, transparent:true, depthWrite:false, blending:T.AdditiveBlending,
    vertexShader:`
      attribute float kind;
      uniform float clock;
      varying vec3 tint;
      void main() {
        vec4 eye = modelViewMatrix * vec4(position,1.);
        gl_Position = projectionMatrix * eye;
        float phase = fract(clock);
        bool enabled = kind > .5;
        if (kind == 4.) enabled = phase < .12;
        if (kind == 5.) enabled = phase < .055 || (phase >= .16 && phase < .215);
        if (!enabled) gl_Position = vec4(2.,2.,2.,1.);
        // Move the emitter a few centimetres clear of its own mesh.
        gl_Position.z -= .00006 * gl_Position.w;
        tint = kind == 1. || kind == 4. ? vec3(1.,.025,.01)
          : kind == 2. ? vec3(.01,1.,.18) : kind == 6. ? vec3(1.,.9,.65) : vec3(1.);
        gl_PointSize = clamp(650./max(1.,-eye.z),5.,19.) * (kind >= 5. ? 1.4 : 1.);
      }`,
    fragmentShader:`
      varying vec3 tint;
      void main() {
        float r = length(gl_PointCoord-.5)*2.;
        float gain = 1.-smoothstep(.05,.35,r) + .58*pow(max(1.-r,0.),2.);
        gl_FragColor = vec4(tint,gain);
      }`
  });
  const points=new T.Points(g,material);
  points.frustumCulled=false;
  points.visible=false;
  const p=new T.Vector3();
  function write(handle) {
    const {index,lights,matrix,batch}=handle;
    const lamps=batch.geometry.userData.lamps;
    for(let i=0;i<slots;i++) {
      const row=index*slots+i;
      if(i>=lamps.length) { kinds.setX(row,0); continue; }
      const [name,x,y,z]=lamps[i];
      p.set(x,y,z).applyMatrix4(matrix);
      positions.setXYZ(row,p.x,p.y,p.z);
      const key=lightKind[name]<=3?'navigation':name;
      kinds.setX(row, lights[key]?lightKind[name]:0);
    }
    positions.needsUpdate=kinds.needsUpdate=true;
  }
  return {points,write,clock};
}

function batchFor(a,lod,capacity,atlas) {
  const geometry=airframeGeometry(a,lod);
  const handles=[], schemes=[];
  let dirty=false;
  const state=new T.InstancedBufferAttribute(new Float32Array(capacity*3),3);
  geometry.setAttribute('aircraftState',state);
  const material=new T.MeshStandardMaterial({map:new T.Texture(),side:T.DoubleSide,roughness:.58,metalness:.09});
  // Clip whole gear triangles for retracted gear, including the shadow pass.
  const depth=new T.MeshDepthMaterial({depthPacking:T.RGBADepthPacking,side:T.DoubleSide});
  for(const m of [material,depth]) m.onBeforeCompile=shader=>{
    shader.vertexShader='attribute float gear; attribute vec3 aircraftState;\n'+shader.vertexShader
      .replace('#include <project_vertex>',`#include <project_vertex>
        if (gear > aircraftState.x) gl_Position = vec4(2.,2.,2.,1.);`);
    if(m===material) {
      // Only the two fin faces occupy these UV rectangles. Solve the beam in fin-local coordinates
      // before selecting the paint row so both sides and every airline use the same light field.
      shader.vertexShader='varying vec3 finLight;\n'+shader.vertexShader.replace('#include <uv_vertex>',`#include <uv_vertex>
        float localU = fract(uv.x*6.);
        finLight = vec3((localU-.03)/.94, (uv.y-.01)/.79,
          uv.x > .667 && uv.y < .81 ? aircraftState.z : 0.);
        vMapUv.y += aircraftState.y * mapTransform[1][1];`);
      shader.fragmentShader='varying vec3 finLight;\n'+shader.fragmentShader.replace('#include <emissivemap_fragment>',`#include <emissivemap_fragment>
        if (finLight.z > 0.) {
          vec2 offset = finLight.xy - vec2(.69, .58);
          offset.x += .27*offset.y;
          float beam = exp(-dot(offset*vec2(8.,4.8),offset));
          totalEmissiveRadiance += finLight.z * beam * (diffuseColor.rgb * vec3(.79,.81,.82) + vec3(.013,.016,.024));
        }`);
    }
  };
  const mesh=new T.InstancedMesh(geometry,material,capacity);
  mesh.customDepthMaterial=depth;
  mesh.count=0;
  mesh.frustumCulled=false;
  // Allocate only the liveries actually in view. Coalesce arrivals before the next draw.
  mesh.onBeforeRender=()=>{
    if(!dirty) return;
    material.map.dispose();
    material.map=atlas(a,geometry.userData.nose,schemes.map(row=>row.paint),lod,geometry.userData.fin);
    material.map.repeat.y=1/schemes.length;
    dirty=false;
  };
  return {mesh,geometry,state,handles,lod,
    acquire(paint) {
      let i=schemes.findIndex(row=>row.paint.code===paint.code);
      if(i<0) {
        i=schemes.push({paint,count:0})-1;
        dirty=true;
      }
      schemes[i].count++;
      return i;
    },
    release(i) {
      if(--schemes[i].count) return;
      const last=schemes.pop();
      if(i<schemes.length) {
        schemes[i]=last;
        for(const h of handles) if(h.paint===schemes.length) {
          h.paint=i;
          state.setY(h.slot,i);
          state.needsUpdate=true;
        }
      }
      dirty=true;
    },
    dispose(){
      mesh.removeFromParent();
      mesh.dispose(); geometry.dispose(); material.map.dispose(); material.dispose(); depth.dispose();
    }
  };
}

export function createAircraftLayer({capacity=40,catalogue=liveries,atlas=paintAtlas}={}) {
  const group=new T.Group(), batches=new Map(), active=[];
  const light=lightLayer(capacity);
  group.add(light.points);
  const pivot=new T.Vector3(), rotation=new T.Euler(), q=new T.Quaternion(), unit=new T.Vector3(1,1,1);
  let night=false;
  function upload(h) {
    const {batch,slot,matrix,gear,paint}=h;
    batch.mesh.setMatrixAt(slot,matrix);
    batch.mesh.instanceMatrix.needsUpdate=true;
    batch.state.setXYZ(slot,Number(gear),paint,h.lights.logo ? 1 : 0);
    batch.state.needsUpdate=true;
    light.write(h);
  }
  function detach(h) {
    const {batch,slot}=h, last=batch.handles.pop();
    if(h!==last) {
      batch.handles[slot]=last;
      last.slot=slot;
      upload(last);
    }
    batch.release(h.paint);
    batch.mesh.count=batch.handles.length;
    if(!batch.mesh.count) {
      batches.delete(batch.mesh.name);
      batch.dispose();
    }
  }
  function attach(h,lod) {
    const key=h.airframe.type+'/'+lod;
    if(!batches.has(key)) {
      const batch=batchFor(h.airframe,lod,capacity,atlas);
      batch.mesh.name=key;
      batch.mesh.visible=!(night && lod==='far');
      batches.set(key,batch);
      group.add(batch.mesh);
    }
    const b=h.batch=batches.get(key);
    h.slot=b.handles.push(h)-1;
    b.mesh.count=b.handles.length;
    h.paint=b.acquire(h.livery);
    upload(h);
  }
  let disposed=false;
  function createAircraft(type,airline,lod='near') {
    if(disposed || active.length>=capacity) return null;
    const h={...lookupAircraft(type,airline,catalogue),index:active.length,matrix:new T.Matrix4(),gear:true,lights:{}};
    active.push(h);
    light.points.geometry.setDrawRange(0,active.length*slots);
    light.points.visible=true;
    attach(h,['near','mid','far'].includes(lod)?lod:'near');
    return {
      airframe:h.airframe,livery:h.livery,
      setPose(position,heading=0,pitch=0,roll=0) {
        if(h.index<0) return;
        if(Array.isArray(position)) pivot.fromArray(position);
        else pivot.copy(position);
        // Heading clockwise from north (-Z), pitch nose up, roll right wing down. All radians.
        rotation.set(-roll,-Math.PI/2-heading,-pitch,'YZX');
        h.matrix.compose(pivot,q.setFromEuler(rotation),unit);
        upload(h);
      },
      setGear(down) {
        if(h.index<0) return;
        h.gear=!!down;
        h.batch.state.setX(h.slot,Number(h.gear));
        h.batch.state.needsUpdate=true;
      },
      setLights(state) {
        if(h.index<0) return;
        h.lights=state===true?{navigation:true,beacon:true,strobe:true,landing:true,logo:true}:state||{};
        h.batch.state.setZ(h.slot,h.lights.logo ? 1 : 0);
        h.batch.state.needsUpdate=true;
        light.write(h);
      },
      setLevel(level) {
        if(h.index<0 || h.batch.lod===level || !['near','mid','far'].includes(level)) return;
        detach(h); attach(h,level);
      },
      dispose() {
        if(h.index<0) return;
        detach(h);
        const last=active.pop();
        if(last!==h) {
          active[h.index]=last;
          last.index=h.index;
          light.write(last);
        }
        h.index=-1;
        light.points.visible=active.length>0;
        light.points.geometry.setDrawRange(0,active.length*slots);
      }
    };
  }
  return {group,createAircraft,
    setTime(seconds) { light.clock.value=seconds; },
    setNight(value) {
      night=!!value;
      for(const b of batches.values()) if(b.lod==='far') b.mesh.visible=!night;
    },
    dispose() {
      if(disposed) return;
      disposed=true;
      for(const h of active) h.index=-1;
      active.length=0;
      for(const b of batches.values()) b.dispose();
      batches.clear();
      light.points.geometry.dispose();
      light.points.material.dispose();
      group.clear(); group.removeFromParent();
    }
  };
}
