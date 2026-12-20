// Local metres: X from nose to tail, Y up, Z port. The origin is on the apron below mid-length.
// UVs address a single paint strip (aircraft-paint.js). Only gear vertices move independently.
import * as T from 'three';

export const triangleBudget = {near: 3400, mid: 480, far: 56};
export const swatches = ['base', 'engine', 'winglet', 'wing', 'trim', 'intake', 'rubber', 'metal', 'glass', 'tip'];
const rad = Math.PI / 180;
const sides = [-1, 1];

export function airframeGeometry(a, level) {
  const {length:L, diameter:D, span:S, height:H, mount, type} = a;
  const near = level === 'near', far = level === 'far';
  const prop = mount === 'prop', rear = mount === 'rear', light = mount === 'nose', rotor = mount === 'rotor';
  const boeing = type.startsWith('B7') || type === 'B38M';
  const embraer = type.startsWith('E');
  const wide = type === 'A333', jet = type.startsWith('E') || type === 'BCS3';
  const radius = D/2, half = S/2;
  const y = D * (rotor ? .83 : light ? .98 : prop ? .94 : boeing ? .93 : rear ? .91 : 1.05);
  const x = t => (t - .5) * L;
  const pos = [], uv = [], gear = [], indices = [], lamps = [];
  let moving = 0;
  function vertex(p, paint) {
    pos.push(...p);
    uv.push(...(typeof paint === 'string' ? [.81 + swatches.indexOf(paint)*.02, .92] : paint));
    gear.push(moving);
    return gear.length - 1;
  }
  function quad(p, q, r, s, paint) {
    const i = vertex(p,paint);
    for (const point of [q,r,s]) vertex(point,paint);
    indices.push(i,i+1,i+2,i,i+2,i+3);
  }
  // Loft circular sections around X. Share normals around the shell, split the two sides for readable titles.
  function loft(rows, n, paint, cy, cz, flatten = false) {
    for (const side of sides) {
      let prev;
      for (const [cx,r,dy=0] of rows) {
        const first = gear.length;
        for (let j=0; j<=n/2; j++) {
          const theta = 2*Math.PI*j/n, h = Math.cos(theta);
          const p = [cx, cy+dy+r*(flatten ? Math.max(-.79,h) : h), cz+side*r*Math.sin(theta)];
          const u = cx/L+.5;
          vertex(p, paint || [.8*u, (side===1 ? .25 : .75)-.49*(p[1]-cy)/D]);
          if (prev != null && j) {
            const b=first+j, c=prev+j;
            indices.push(b-1,b,c, b-1,c,c-1);
          }
        }
        prev = first;
      }
    }
  }
  function rod(p,q,r,paint,n=near?8:4) {
    const axis = new T.Vector3().subVectors(new T.Vector3(...q),new T.Vector3(...p)).normalize();
    const u = new T.Vector3(Math.abs(axis.x)<.9?1:0,0,Math.abs(axis.x)<.9?0:1).cross(axis).normalize();
    const v = new T.Vector3().crossVectors(axis,u);
    const point = (o,i) => new T.Vector3(...o).addScaledVector(u,r*Math.cos(i*2*Math.PI/n))
      .addScaledVector(v,r*Math.sin(i*2*Math.PI/n)).toArray();
    for(let i=0;i<n;i++) {
      quad(point(p,i),point(p,i+1),point(q,i+1),point(q,i),paint);
      for(const end of [p,q]) indices.push(vertex(end,paint),vertex(point(end,i),paint),vertex(point(end,i+1),paint));
    }
  }
  const nose = rotor ? .16 : light ? .09 : D/L*(boeing?1.62:jet?1.52:rear?1.65:1.28);
  const profile = rotor ? [[0,0,-.12],[.03,.6,-.05],[.095,.99,0],[.18,1,0],[.28,.8,.04],[.36,.34,.17],[.94,.09,.38],[1,0,.4]]
    : light ? [[0,0,0],[.006,.4,0],[.036,.76,0],[.15,.82,0],[.23,.96,.04],[.36,1,.04],[.55,.65,.04],[.98,.14,.08],[1,0,.09]]
    : [[0,0,boeing?-.16:-.12],[nose*.035,boeing?.17:.245,-.121],
      [nose*.12,boeing?.33:.44,-.093],[nose*.27,boeing?.51:.62,-.064],
      [nose*.42,boeing?.65:.73,-.032],[nose*(boeing?.59:.64),.954,0],[nose*.8,.99,0],[nose,1,0],[.74,1,0],[.825,.94,.025],[.91,.65,.105],[.985,.17,.22],[1,0,.23]];
  const rows = far ? [[0,0,-.08],[nose,1,0],[rotor?.28:.78,1,0],[1,0,.27]]
    : near ? profile : profile.filter((_,i)=>i!==1 && i!==3 && i!==profile.length-2);
  loft(rows.map(([t,r,h])=>[x(t),radius*r,D*h]),far?4:near?24:10,null,y,0);
  // A tapered plane with a rolled leading edge. Sections are [leading X, trailing X, height, Z, thickness].
  function plane(sections, paint='wing') {
    const section = ([l,r,h,z,t]) => [[l,h,z],[l+(r-l)*.19,h+t,z],[r,h,z],[l+(r-l)*.19,h-t*.63,z]];
    for (let i=1;i<sections.length;i++) {
      const p=section(sections[i-1]), q=section(sections[i]);
      if (!near) quad(p[0],p[2],q[2],q[0],paint);
      else {
        for(let j=0;j<4;j++) quad(p[j],p[(j+1)%4],q[(j+1)%4],q[j],paint);
        if (i===sections.length-1) quad(...q,paint);
      }
    }
  }
  const finBase = rotor ? .86 : light ? .78 : boeing ? .71 : rear ? .765 : embraer ? .735 : .757;
  const fy = y+(rotor?.28:.19)*D, top = rotor ? y+1.1*D : H;
  const fin = [[finBase,fy],[.98,fy+.04*D],[boeing?.993:embraer?.975:.982,top],[rotor?.93:light?.89:boeing?.91:embraer?.85:.887,top]];
  if (boeing && !far) fin.push([.812,fy+.49*D]); // dorsal fillet on the 737
  for (const side of sides) {
    const points=fin.map(([t,h],i)=>[x(t),h,side*(i===2||i===3?.012:.047)*D]);
    const start=gear.length;
    points.forEach(([px,h,z])=>vertex([px,h,z],[.8+.2*(px-x(finBase))/(L*(1-finBase)),.8*(top-h)/(top-fy)]));
    for(let i=2;i<points.length;i++) indices.push(start,start+i-1,start+i);
    if(near && side===1) points.forEach((p,i)=>{
      const q=points[(i+1)%points.length];
      quad(p,q,[q[0],q[1],-q[2]],[p[0],p[1],-p[2]],'trim');
    });
  }
  const wingY = y + D*(light?.44:prop?.33:rear?-.23:-.26);
  const root = light?.21:prop?.36:rear?.395:jet?.365:.322;
  const wingHalf = half - (far ? 0 : S*({fence:.0034, split:.0238, sharklet:.014, blended:.014}[a.winglet] || 0));
  const tip = x(root)+Math.tan(a.sweep*rad)*wingHalf;
  const tipY = wingY+Math.tan(a.dihedral*rad)*half;
  const chord = L*(light?.19:prop?.09:rear?.067:.048);
  for(const s of sides) {
    if (!rotor) {
      const sections=[[x(root),x(root+(light?.24:prop?.17:rear?.2:.278)),wingY,0,D*.10]];
      if (near && !light && !prop) sections.push([x(root)+(tip-x(root))*.37,x(root+.282),wingY+.37*(tipY-wingY),s*half*.37,D*.058]);
      sections.push([tip,tip+chord,tipY,s*wingHalf,.014*D]);
      plane(sections);
      if(near) {
        // Slat and flap seams on the upper surface, interpolated from the actual wing sections.
        const panel = ([l,r,h,z,t],k)=>[l+k*(r-l),h+t*(k<.19?k/.19:(1-k)/.81)+.004,z];
        for(let i=1;i<sections.length;i++) {
          const a0=sections[i-1],a1=sections[i];
          for(const k of [.095,.76]) quad(panel(a0,k),panel(a0,k+.009),panel(a1,k+.009),panel(a1,k),'trim');
        }
        if(light) rod([x(.33),y-.26*D,s*.28*D],[x(.31),wingY,s*half*.53],.028,'metal',5);
      }
      if(a.winglet!=='none' && !far) {
        const fence = a.winglet==='fence', split = a.winglet==='split';
        const rise = S*(fence?.021:split?.071:embraer?.058:.065), out = s*S*(fence?.002:.014);
        const winglet=[[tip,tip+chord,tipY,s*wingHalf,D*.01]];
        if(a.winglet==='blended' && near) winglet.push([tip+.19*chord,tip+chord,tipY+.14*rise,s*wingHalf+.72*out,.01*D]);
        winglet.push([tip+chord*(embraer?.45:.65),tip+chord*(embraer?.78:1.03),tipY+rise,s*wingHalf+out,D*.006]);
        plane(winglet,'winglet');
        if(fence||split) plane([[tip,tip+chord,tipY,s*wingHalf,.01*D],
          [tip+chord*.7,tip+chord*1.13,tipY-rise*(split?.45:.76),s*wingHalf+out*1.7,.005*D]],'winglet');
      }
      const ty=a.tail==='t'?H-.04*D:y+.21*D;
      plane([[x(.825),x(.985),ty,0,.042*D],[x(.932),x(.989),ty+(a.tail==='t'?0:.12*D),s*S*.195,.009*D]]);
    }
    const nav = rotor ? [x(.24),y,s*radius] : [tip+.08*chord,tipY,s*wingHalf];
    lamps.push([s===1?'red':'green',...nav],['strobe',nav[0]+chord*.4,nav[1],nav[2]]);
    if(!rotor) lamps.push(['landing',x(root)+.025*L,wingY+.025*D,s*.62*D]);
  }
  lamps.push(['white',x(1),y+D*(rotor?.4:.23),0],['beacon',x(rotor?.21:.44),y+.51*D,0],
    ['beacon',x(rotor?.16:.48),y-.51*D,0]);
  if(rotor) lamps.push(['landing',x(.01),y-.25*D,0]);

  if(rotor) {
    const hub = x(.19);
    if(!far) rod([hub,y,0],[hub,H,0],D*.045,'metal');
    for(const s of sides) {
      // Parked rotor with the blades at an angle to the boom, visible from the side.
      const end=hub+s*half*.52;
      plane([[hub-.1,hub+.1,H-.025,0,.025],[end-.1,end+.1,H-.025,s*half*Math.sqrt(1-.52**2),.02]],'intake');
      const cx=x(.945), cy=y+D*.4;
      quad([cx-.05,cy,.16],[cx+.05,cy,.16],[cx+s*.42+.05,cy+s*.48,.16],[cx+s*.42-.05,cy+s*.48,.16],'intake');
    }
  } else if(!far) {
    for(let i=0;i<a.engines;i++) {
      const z = a.engines===1 ? 0 : sides[i]*a.engineOffset;
      const r=a.engineDiameter/2, len=r*(prop?5:rear?3.9:3.05);
      const cy=light?y:rear?y+.23*D:prop?wingY-.14*D:Math.max(r+.32,wingY-r-.08*D);
      const cx=x(a.engineStation), front=light ? x(0)+.07 : cx-len*.41;
      const shell = near ? [[0,.83],[.035,.97],[.18,1],[.55,.94],[.78,.74],[1,.59]] : [[0,1],[.69,.95],[1,.55]];
      const ring = (t,k)=>[front+t*len,k*r];
      const tube=(path,paint)=>loft(path.map(([t,k])=>ring(t,k)),near?16:6,paint,cy,z,boeing && type==='B738');
      if(light) {
        tube([[0,.12],[.045,.22],[.1,0]],'metal');
      } else {
        tube(shell,'engine');
        tube([[0,shell[0][1]],[.018,.71]],'metal');
        tube([[.018,.71],[.08,0]],'intake');
        tube([[1,.59],[1,0]],'intake');
      }
      if(near && !light) {
        tube([[.075,.23],[-.016,0]],'trim');
        if(!prop) {
          const blade = (i,k)=>[front+.014*len,cy+r*k*Math.cos(i*Math.PI/9),z+r*k*Math.sin(i*Math.PI/9)];
          for(let j=0;j<18;j++) quad(blade(j,.19),blade(j+.45,.19),blade(j+.86,.69),blade(j+.65,.69),'glass');

          tube([[.77,.73],[.84,.69]],'metal');
          tube([[1,.31],[1.09,0]],'metal');
        }
      }
      if(rear) plane([[cx-.35*len,cx+.35*len,cy,0,D*.032],[cx-.25*len,cx+.35*len,cy,z,D*.024]]);
      else if(!light) {
        const h=wingY+Math.tan(a.dihedral*rad)*Math.abs(z);
        const junction=x(root)+Math.tan(a.sweep*rad)*Math.abs(z)+.055*L;
        // Pylon sections run vertically, with a closed leading face visible on approach.
        const lower=[cx-.22*len,cx+.54*len,cy], upper=[junction-.37*len,junction+.21*len,h];
        const edge=([l,b,y],s)=>[[l,y,z+s*r*.105],[b,y,z+s*r*.105]];
        for(const s of sides) {
          const [p,q]=edge(lower,s),[u,v]=edge(upper,s);
          quad(p,q,v,u,'trim');
        }
        for(const i of [0,1]) quad(edge(lower,-1)[i],edge(lower,1)[i],edge(upper,1)[i],edge(upper,-1)[i],'metal');
      }
      if(prop || light) {
        const n=light?2:6, pr=a.propDiameter/2;
        if(near) rod([front-.07,cy,z],[front+.12,cy,z],pr*.083,'metal',8);
        for(let j=0;j<n;j++) {
          const blade = (d,w)=>[front-.05, cy+pr*(d*Math.cos((j+.125)*2*Math.PI/n)-w*Math.sin((j+.125)*2*Math.PI/n)),
            z+pr*(d*Math.sin((j+.125)*2*Math.PI/n)+w*Math.cos((j+.125)*2*Math.PI/n))];
          quad(blade(0,-.04),blade(.94,-.039),blade(.94,.046),blade(.12,.07),'rubber');
          if(near) quad(blade(.94,-.039),blade(1,-.03),blade(1,.03),blade(.94,.046),'tip');
        }
      }
    }
  }
  if(near) {
    moving = 1;
    if(rotor) {
      for(const s of sides) {
        const z=s*.52*D;
        rod([x(.035),.044,z],[x(.36),.044,z],.044,'metal');
        for(const t of [.11,.24]) rod([x(t),y,0],[x(t),.05,z],.04,'metal');
      }
    } else {
      for(const s of [0,...sides]) {
        const cx=x(s?a.mainGear:a.noseGear), z=s*a.track/2, r=D*(s?.132:.094);
        const attach = s && !light ? wingY+Math.tan(a.dihedral*rad)*Math.abs(z) : y-.25*D;
        rod([cx,r,z],[cx,attach,light?0:z],.032*D,'metal');
        rod([cx,r*1.5,z],[cx+.24*D,attach,0],.017*D,'trim',5);
        for(const ax of wide && s ? [-1,1] : [0]) for(const side of light ? [0] : sides) {
          const wx=cx+ax*r*1.17,wz=z+side*r*.4;
          rod([wx,r,wz-r*.33],[wx,r,wz+r*.33],r,'rubber',12);
          rod([wx,r,wz-r*.345],[wx,r,wz+r*.345],r*.5,'metal',8);
        }
      }
    }
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position',new T.Float32BufferAttribute(pos,3));
  g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
  g.setAttribute('gear',new T.Float32BufferAttribute(gear,1));
  g.setIndex(indices);
  g.computeVertexNormals();
  g.userData = {lamps,nose,y};
  return g;
}
