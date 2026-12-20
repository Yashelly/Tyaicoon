// SPDX-License-Identifier: GPL-3.0-or-later
// Different silhouettes share one draw. Repack only on a change of occupants or detail.
// In steady motion only the fixed-size pose texture and the aircraft layer's point buffer change.
import * as T from 'three';
import {aircraftMaterial} from './aircraft.js';
import {airframeGeometry} from './aircraft-geometry.js';
import {paintAtlas} from './aircraft-paint.js';

// Copy each active template once, straight into its final ranges. Keeping this
// local avoids splitting a shared geometry utility out of the city's startup bundle.
function pack(active) {
  let vertices=0,indices=0;
  for(const h of active) {
    vertices+=h.batch.geometry.attributes.position.count;
    indices+=h.batch.geometry.index.count;
  }
  const mesh=new T.BufferGeometry();
  const index=vertices>65535?new Uint32Array(indices):new Uint16Array(indices);
  const slots=new Uint8Array(vertices);
  const columns=['position','normal','uv','gear'];
  for(const key of columns) {
    const n=active[0].batch.geometry.attributes[key].itemSize;
    mesh.setAttribute(key,new T.BufferAttribute(new Float32Array(vertices*n),n));
  }
  let v=0,i=0;
  for(const h of active) {
    const g=h.batch.geometry;
    for(const key of columns) {
      const attr=g.attributes[key];
      mesh.attributes[key].array.set(attr.array,v*attr.itemSize);
    }
    slots.fill(h.index,v,v+g.attributes.position.count);
    for(let k=0;k<g.index.count;k++) index[i++]=v+g.index.array[k];
    v+=g.attributes.position.count;
  }
  mesh.setIndex(new T.BufferAttribute(index,1));
  mesh.setAttribute('flightIndex',new T.BufferAttribute(slots,1));
  return mesh;
}

export function mixedBodies(capacity, atlas=paintAtlas) {
  const values=new Float32Array(capacity*16);
  const texture=new T.DataTexture(values,4,capacity,T.RGBAFormat,T.FloatType);
  texture.needsUpdate=true;
  const {material,depth}=aircraftMaterial(shader=>{
    shader.uniforms.flightPoses={value:texture};
    shader.vertexShader='uniform highp sampler2D flightPoses; attribute float flightIndex;\n'+shader.vertexShader
      .replace('void main() {',`void main() {
        int row=int(flightIndex);
        mat4 pose=mat4(texelFetch(flightPoses,ivec2(0,row),0),texelFetch(flightPoses,ivec2(1,row),0),
          texelFetch(flightPoses,ivec2(2,row),0),texelFetch(flightPoses,ivec2(3,row),0));
        vec3 aircraftState=vec3(pose[0].w,pose[1].w,pose[2].w);`)
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nobjectNormal=mat3(pose)*objectNormal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed=(pose*vec4(transformed,1.)).xyz;');
  });
  const mesh=new T.Mesh(new T.BufferGeometry(),material);
  mesh.name='Scheduled aircraft';
  mesh.customDepthMaterial=depth;
  mesh.frustumCulled=false;
  mesh.visible=false;
  const templates=new Map();
  let dirty=false;
  function update(h) {
    // The affine matrix's otherwise unused last row carries the gear, paint row and fin light.
    const offset=h.index*16;
    h.matrix.toArray(values,offset);
    values[offset+3]=Number(h.gear);
    values[offset+7]=h.paint??0;
    values[offset+11]=Number(!!h.lights.logo);
    texture.needsUpdate=true;
  }
  return {
    mesh,update,
    template(airframe,lod) {
      const key=airframe.type+'/'+lod;
      if(!templates.has(key)) templates.set(key,{lod,geometry:airframeGeometry(airframe,lod)});
      return templates.get(key);
    },
    invalidate() { dirty=true; },
    commit(active) {
      if(!dirty) return;
      dirty=false;
      mesh.visible=active.length>0;
      if(!mesh.visible) return;
      const rows=[], paints=new Map();
      let level='far';
      for(const h of active) {
        const key=h.airframe.type+'/'+h.livery.code;
        if(!paints.has(key)) { paints.set(key,rows.length); rows.push(h); }
        h.paint=paints.get(key);
        update(h);
        if(h.batch.lod==='near' || level==='far') level=h.batch.lod;
      }
      mesh.geometry.dispose();
      mesh.geometry=pack(active);
      material.map.dispose();
      material.map=atlas(null,null,rows.map(h=>h.livery),level,null,rows);
      material.map.repeat.y=1/rows.length;
    },
    dispose() {
      mesh.geometry.dispose(); material.map.dispose(); material.dispose(); depth.dispose(); texture.dispose();
      for(const b of templates.values()) b.geometry.dispose();
      templates.clear();
    }
  };
}
