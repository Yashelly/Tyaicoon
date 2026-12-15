import * as THREE from 'three';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';
import {sharedRoofMap, mappedColor} from './fabric-materials.js';

// Split the roof along material boundaries before assigning vertex colors.
// A centroid or per-vertex test leaves sawtooth seams on long roof triangles.
function splitZone(polygon, boundary) {
  let inside = polygon;
  const outside = [];
  const orientation = Math.sign(THREE.ShapeUtils.area(boundary));
  for (let i = 0; i < boundary.length && inside.length; i++) {
    const a = boundary[i], b = boundary[(i + 1) % boundary.length];
    const distance = p => orientation * ((b.x-a.x)*(p.z-a.y) - (b.y-a.y)*(p.x-a.x));
    const keep = [], cut = [];
    for (let k = 0; k < inside.length; k++) {
      const p = inside[k], q = inside[(k+1) % inside.length];
      const dp = distance(p), dq = distance(q);
      (dp >= 0 ? keep : cut).push(p);
      if ((dp >= 0) !== (dq >= 0)) {
        const seam = p.clone().lerp(q, dp/(dp-dq));
        keep.push(seam);
        cut.push(seam);
      }
    }
    if (cut.length >= 3) outside.push(cut);
    inside = keep;
  }
  return {inside, outside};
}

export function paintFrontage(geometry, body, plan, properties, project, uvOrigin = [0, 0]) {
  const pos = geometry.attributes.position, normal = geometry.attributes.normal;
  const wall = new THREE.Color(body);
  const pitched = properties.roof_shape && properties.roof_shape !== 'flat';
  const roof = new THREE.Color(mappedColor(properties.finish?.roof_color) ?? plan?.color ?? (pitched ? '#787872' : '#686e6c'));
  const zones = (plan?.zones ?? []).map(zone => ({
    boundary: zone.outline.map(p => new THREE.Vector2(...project(p))), color: new THREE.Color(zone.color),
  }));
  const uv = [], colors = [], positions = [];
  function paint(p, top, color) {
    colors.push(color.r, color.g, color.b);
    if (top) uv.push((p.x + uvOrigin[0])/2.4, (p.z + uvOrigin[1])/2.4);
    else uv.push(.4,.4);
  }
  if (zones.length) {
    for (let i=0; i<pos.count; i+=3) {
      const top = normal.getY(i) > .04;
      const triangle = [0,1,2].map(j => new THREE.Vector3().fromBufferAttribute(pos,i+j));
      let parts = [{polygon:triangle, color:top ? roof : wall}];
      if (top) for (const zone of zones) {
        parts = parts.flatMap(part => {
          const {inside,outside} = splitZone(part.polygon,zone.boundary);
          const pieces = outside.map(polygon => ({polygon, color:part.color}));
          if (inside.length >= 3) pieces.push({polygon:inside,color:zone.color});
          return pieces;
        });
      }
      for (const {polygon,color} of parts) {
        for (let k=2; k<polygon.length; k++) {
          for (const p of [polygon[0],polygon[k-1],polygon[k]]) {
            positions.push(p.x,p.y,p.z);
            paint(p,top,color);
          }
        }
      }
    }
    geometry.clearGroups();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    geometry.deleteAttribute('normal');
    geometry.computeVertexNormals();
  } else {
    const point = new THREE.Vector3();
    for (let i=0; i<pos.count; i++) {
      const top = normal.getY(i) > .04;
      paint(point.fromBufferAttribute(pos,i),top,top ? roof : wall);
    }
  }
  geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
}

// The body colour is painted into vertex colours, so shells differ only by roof
// finish. One material per finish is shared across every overlay shell.
const shellMaterials = new Map();
export function shellMaterial(finish) {
  if (!shellMaterials.has(finish)) {
    shellMaterials.set(finish, new THREE.MeshStandardMaterial({map: sharedRoofMap(finish),
      vertexColors: true, roughness: .88, side: THREE.DoubleSide}));
  }
  return shellMaterials.get(finish);
}

// Compute part (worker-safe): paints the shell and returns the roof finish that selects its material.
export function frontageFinish(geometry, body, plan, properties, project, uvOrigin = [0, 0]) {
  paintFrontage(geometry,body,plan,properties,project,uvOrigin);
  const pitched = properties.roof_shape && properties.roof_shape !== 'flat';
  return plan?.finish ?? (pitched ? 'metal' : 'felt');
}

export function frontageMaterial(geometry, body, plan, properties, project) {
  return shellMaterial(frontageFinish(geometry, body, plan, properties, project));
}

// Runs use image-derived plan positions and estimated relief. They share the
// footprint's picking mesh, material switch and visibility state.
export function addRoofRuns(mesh, runs, project, deckY, roofMaterialIndex) {
  if (!runs?.length) return;
  const positions = [], colors = [], uv = [];
  function face(a, b, c, d, colour) {
    const tint = new THREE.Color(colour);
    for (const p of [a, b, c, a, c, d]) {
      positions.push(...p);
      colors.push(tint.r, tint.g, tint.b);
      uv.push(.4, .4);
    }
  }
  function topFace(a, b, c, d, colour) {
    const ny = (b[2]-a[2])*(c[0]-a[0]) - (b[0]-a[0])*(c[2]-a[2]);
    if (ny < 0) face(a,d,c,b,colour);
    else face(a,b,c,d,colour);
  }
  for (const {kind, axis, width_m: width, rise_m: rise} of runs) {
    const [a, b] = axis.map(project), dx = b[0] - a[0], dz = b[1] - a[1];
    const length = Math.hypot(dx, dz), half = width / 2;
    const point = (t, u, y) => [a[0] + dx*t - dz/length*u, deckY + y, a[1] + dz*t + dx/length*u];
    function block(t0, t1, left, right, low, high, side, cap) {
      const corners = [[t0,left], [t0,right], [t1,right], [t1,left]];
      const top = corners.map(([t,u]) => point(t,u,high));
      face(...top, cap);
      corners.forEach(([t,u], i) => {
        const [nt, nu] = corners[(i+1)%4];
        face(point(t,u,low), point(nt,nu,low), top[(i+1)%4], top[i], side);
      });
    }
    if (kind === 'hip') {
      const end = Math.min(.25, half/length);
      const ridgeA = point(end,0,rise), ridgeB = point(1-end,0,rise);
      for (const sign of [-1,1]) {
        topFace(point(0,sign*half,0), point(1,sign*half,0), ridgeB, ridgeA, '#859784');
      }
      topFace(point(0,-half,0), ridgeA, point(0,half,0),point(0,-half,0),'#96a18c');
      topFace(point(1,-half,0), ridgeB, point(1,half,0),point(1,-half,0),'#7f9182');
    } else if (kind === 'vault') {
      block(0,1,-half,half,0,.18,'#555f60','#758587');
      const bays = Math.max(2,Math.round(length/2.1));
      const arch = (t,j,lift=0) => {
        const theta = Math.PI*j/8;
        return point(t, Math.cos(theta)*half, .18 + Math.sin(theta)*(rise-.18) + lift);
      };
      for (let k=0;k<bays;k++) {
        const start=k/bays, end=(k+1)/bays;
        for (let j=0;j<8;j++) {
          const glass=['#647f82','#708b8d','#799192','#738b8e'][Math.min(j,7-j)];
          topFace(arch(start,j),arch(start,j+1),arch(end,j+1),arch(end,j),glass);
          topFace(arch(start,j,.03),arch(start,j+1,.03),arch(start+.10/length,j+1,.03),arch(start+.10/length,j,.03),'#b6c1ba');
        }
      }
      for (const t of [0,1]) for (let j=0;j<8;j++) {
        face(point(t,0,.18),arch(t,j),arch(t,j+1),point(t,0,.18),'#5f777b');
      }
    } else if (kind === 'stacks') {
      const count = Math.max(1,Math.round(length/12));
      const ray = new THREE.Raycaster();
      for (let i=0;i<count;i++) {
        const t=(i+.5)/count;
        const [x,,z]=point(t,0,0);
        ray.set(new THREE.Vector3(x,deckY+20,z),new THREE.Vector3(0,-1,0));
        const hit = ray.intersectObject(mesh,false)[0];
        if (!hit) continue;
        const level=hit.point.y-deckY, step=.48/length;
        block(t-step,t+step,-half,half,level-.5,level+rise-.12,'#8e5c4d','#a66e58');
        block(t-step*1.12,t+step*1.12,-half*1.1,half*1.1,level+rise-.12,level+rise,'#6f685c','#776759');
      }
    } else if (kind === 'raised') {
      block(0,1,-half,half,0,rise,'#5b635e','#727c75');
    } else {
      const spacing = {panels: 2.8, rooflights: 5.2, vents: 3.2}[kind];
      const count = Math.max(1, Math.round(length/spacing));
      for (let i=0;i<count;i++) {
        const t0 = (i+.04)/count, t1 = (i+.93)/count;
        if (kind === 'vents') {
          block(t0,t1,-half,half,0,rise,'#636760','#858b84');
          for(let j=1;j<=4;j++) {
            const t=t0+(t1-t0)*j/6;
            block(t,t+.065/length,-half*.73,half*.73,rise,rise+.016,'#595f5a','#636a64');
          }
        } else {
          const lights = kind === 'rooflights';
          block(t0,t1,-half,half,0,.13,'#505856','#8e9692');
          const lanes = lights ? 1 : 2;
          for(let j=0;j<lanes;j++) {
            const u=-half+width*j/lanes+.08, v=-half+width*(j+1)/lanes-.08;
            face(point(t0,u,.16),point(t0,v,rise),point(t1,v,rise),point(t1,u,.16),lights?'#a0afab':'#39494d');
          }
        }
      }
    }
  }
  const fittings = new THREE.BufferGeometry();
  fittings.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  fittings.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  fittings.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  fittings.computeVertexNormals();
  const old = mesh.geometry;
  const combined = mergeGeometries([old, fittings]);
  if (Array.isArray(mesh.material)) {
    old.groups.forEach(group => combined.addGroup(group.start,group.count,group.materialIndex));
    combined.addGroup(old.attributes.position.count,positions.length/3,roofMaterialIndex);
  }
  mesh.geometry=combined;
  old.dispose();
  fittings.dispose();
}
