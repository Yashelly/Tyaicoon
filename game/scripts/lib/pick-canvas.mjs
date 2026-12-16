// SPDX-License-Identifier: GPL-3.0-or-later
// Pick a real rendered triangle or instance with a pointer. The test camera faces its visible side.
export async function inspectKind(page, kind) {
  const targets = await page.evaluate(kind => {
    const {scene,THREE} = window.__viewer.debug;
    const points = [], ids = new Set();
    if (kind === 'ferry') {
      const boat = scene.children.find(o=>o.userData.inspectMoving?.({})?.read()?.properties.kind === 'ferry');
      if (boat) {
        const box = new THREE.Box3().setFromObject(boat);
        const target = box.getCenter(new THREE.Vector3());
        target.y=box.max.y-.07;
        return [{id:boat.userData.inspectMoving().read().id,point:target.toArray(),normal:[0,1,.03]}];
      }
    }
    scene.updateMatrixWorld(true);
    scene.traverseVisible(mesh => {
      if (!mesh.isMesh || points.length >= 24) return;
      const pos = mesh.geometry?.attributes.position;
      if (!pos) return;
      let dynamic;
      for (let obj=mesh; obj; obj=obj.parent) if (obj.userData.inspectMoving) dynamic = obj.userData.inspectMoving;
      const owner = mesh.userData;
      if (!(dynamic || owner.entryAt || owner.feature || owner.featureAt)) return;
      const indices = mesh.geometry.index;
      const count = Math.floor((indices?.count ?? pos.count)/3);
      const instances = mesh.isInstancedMesh ? Math.min(mesh.count,60) : 1;
      for (let i=0;i<instances && points.length<24;i++) {
        const transform = mesh.matrixWorld.clone();
        if (mesh.isInstancedMesh) {
          const matrix = new THREE.Matrix4();
          mesh.getMatrixAt(i,matrix);
          transform.multiply(matrix);
        }
        for (let face=0;face<count && points.length<24;face+=Math.max(1,Math.floor(count/(mesh.isInstancedMesh ? 3 : 2000)))) {
          const [a,b,c] = [0,1,2].map(n=>new THREE.Vector3().fromBufferAttribute(pos,indices ? indices.getX(face*3+n) : face*3+n).applyMatrix4(transform));
          const point=a.clone().add(b).add(c).divideScalar(3);
          const hit={object:mesh,faceIndex:face,instanceId:i,point};
          const f=dynamic ? dynamic(hit)?.read() : owner.feature || owner.entryAt?.(hit)?.feature || owner.featureAt?.(hit);
          if (!f || ids.has(f.id)) continue;
          const p=f.properties;
          const category = p.activity || String(f.id).startsWith('building-') ? 'building' : p.kind || (p.heads && 'street_lighting') || (p.cover && 'land cover') || p.role;
          if (!(kind === category || kind==='abandoned' && p.activity?.condition==='abandoned' ||
                kind==='residential' && p.activity?.use==='residential')) continue;
          const normal=b.sub(a).cross(c.sub(a)).normalize();
          if (normal.y < -.2 && mesh.material?.side === THREE.DoubleSide) normal.negate();
          if (normal.y < -.2 || normal.lengthSq()<.5) continue;
          ids.add(f.id);
          points.push({id:f.id,point:point.toArray(),normal:normal.toArray()});
        }
      }
    });
    return points;
  },kind);
  for(const candidate of targets) {
    const xy=await page.evaluate(({point,normal})=>{
      const {THREE,camera,controls,render}=window.__viewer.debug;
      const target=new THREE.Vector3(...point), direction=new THREE.Vector3(...normal);
      if (direction.y>.999) direction.z=.03;
      controls.minDistance=.5;
      controls.target.copy(target);
      camera.position.copy(target).addScaledVector(direction,2.2);
      controls.update();
      render();
      const bounds=document.querySelector('#viewport canvas').getBoundingClientRect();
      return [bounds.left+bounds.width/2,bounds.top+bounds.height/2];
    },candidate);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await page.mouse.click(...xy);
    const card=page.locator('#inspection');
    await page.waitForFunction(()=>!document.querySelector('#inspection').textContent.includes('Loading sources'));
    if ((await card.textContent()).includes(candidate.id)) return {id:candidate.id,title:await card.locator('h3').textContent()};
  }
  throw Error('Could not select '+kind+' among '+targets.length+' candidates; last card: '+(await page.locator('#inspection').textContent()).slice(0,200));
}

// Exercise selection on the coarse representation from the overview camera, before its leaf is loaded.
export async function inspectDistantBuilding(page) {
  const targets=await page.evaluate(()=>{
    const {THREE,camera,streaming}=window.__viewer.debug;
    const rect=document.querySelector('#viewport canvas').getBoundingClientRect();
    const ray=new THREE.Raycaster(), points=[];
    for(const rec of streaming.manager.loaded().filter(r=>r.entry.parent && r.displayed)) {
      for(const mesh of rec.result.buildingBatches) {
        const pos=mesh.geometry?.attributes.position;
        if(!pos) continue;
        for(let i=0;i<pos.count;i+=Math.max(1,Math.floor(pos.count/80))) {
          const v=mesh.localToWorld(new THREE.Vector3().fromBufferAttribute(pos,i)).project(camera);
          if(Math.abs(v.x)>.85 || Math.abs(v.y)>.8) continue;
          ray.setFromCamera(v,camera);
          const hit=streaming.manager.distantHit(ray)?.hit;
          if(!hit) continue;
          const owner=hit.object.userData;
          const f=owner.entryAt?.(hit)?.feature ?? owner.feature;
          if(!f?.inspectionLeaf || !String(f.id).startsWith('building-')) continue;
          points.push({id:f.id,x:rect.left+(v.x+1)*rect.width/2,y:rect.top+(1-v.y)*rect.height/2});
          if(points.length>=12) return points;
        }
      }
    }
    return points;
  });
  for(const candidate of targets) {
    await page.mouse.click(candidate.x,candidate.y);
    try {
      await page.waitForFunction(id=>{const card=document.querySelector('#inspection');return card.textContent.includes(id) && card.textContent.includes('Building details and sources');},candidate.id,{timeout:3500});
      return candidate.id;
    } catch { /* Another visible surface can own an overlapping pixel. */ }
  }
  throw Error('Could not inspect a visible distant building from '+targets.length+' candidate pixels');
}
