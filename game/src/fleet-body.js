import * as T from 'three';

// Sections from rear to nose: longitudinal fraction, roof and belt height, body and roof half-width.
// The belt rises over the axle arches; glass and painted pillars meet on the same ruled surface.
// The profile alone, with where the glass is, so that the far boxes of road traffic (traffic-lod.js) follow the
// same proportions as the full model: a far box with other proportions read as another car.
export function coachworkProfile(spec,older=false) {
  const van=spec.body==='van',estate=spec.body==='estate',sedan=spec.body==='sedan',prius=spec.shape==='hybrid-wedge';
  const rows=van?[
    [-.50,.90,.48,.90,.86],[-.47,.98,.48,.99,.94],[-.40,1,.48,1,.95],
    [.15,1,.49,1,.94],[.23,.97,.49,1,.92],[.32,.68,.49,.99,.87],
    [.36,.56,.47,.98,.85],[.46,.53,.45,.95,.81],[.50,.44,.40,.87,.79]
  ]:prius?[
    [-.50,.65,.56,.88,.78],[-.46,.69,.62,.97,.86],[-.40,.73,.65,1,.87],
    [-.28,.86,.65,1,.84],[-.15,.975,.64,1,.81],[-.045,1,.64,1,.80],
    [.06,.988,.62,1,.80],[.135,.94,.61,1,.80],[.31,.64,.56,.995,.86],
    [.40,.60,.53,.96,.83],[.48,.53,.48,.85,.77],[.50,.47,.43,.77,.71]
  ]:[
    [-.50,.60,.51,.86,.76],[-.46,.66,.57,.97,.87],
    [estate?-.42:sedan?-.31:-.39,estate?.95:sedan?.69:.79, .59,1,.85],
    [estate?-.33:-.21,.97,.60,1,.81],[-.10,1,.61,1,.80],
    [.09,.99,.60,1,.80],[older?.16:.13,.94,.58,1,.81],
    [.29,.66,.56,1,.88],[.42,.61,.53,.96,.83],[.49,.52,.47,.84,.75],[.50,.47,.43,.79,.70]
  ];
  const rearPane=van?-.47:estate?-.42:sedan?-.31:prius?-.445:-.40;
  const frontRoof=van?.22:prius?.09:.125, windEnd=van?.35:.30;
  const roofStart=van?-.46:estate?-.35:prius?-.155:-.21;
  return {rows,rearPane,frontRoof,windEnd,roofStart,van};
}
export function coachwork(spec,radius,older,part,box) {
  const {length:L,width:W,height:H}=spec,w=W/2;
  const prius=spec.shape==='hybrid-wedge';
  const {rows,rearPane,frontRoof,windEnd,roofStart,van}=coachworkProfile(spec,older);
  const xs=new Set([...rows.map(r=>r[0]),rearPane,frontRoof,windEnd,roofStart,-.058,-.043,.18,.19]);
  for(const ax of [-.31,.31])for(let i=0;i<=12;i++)xs.add(ax+(radius*1.11/L)*Math.cos(i*Math.PI/12));
  function section(x) {
    let i=1;while(i<rows.length-1 && rows[i][0]<x)i++;
    const a=rows[i-1],b=rows[i],t=(x-a[0])/(b[0]-a[0]);
    const [top,belt,bw,rw]=a.slice(1).map((v,j)=>v+(b[j+1]-v)*t);
    const axleDist=Math.min(Math.abs(x+.31),Math.abs(x-.31))*L;
    const r=radius*1.11;
    const arch=axleDist<r?radius+Math.sqrt(r*r-axleDist*axleDist):.25;
    const sill=Math.max(.24,arch), waist=Math.max(H*belt,sill+.035),half=w*bw;
    const u=x*L;
    const side=s=>[[u,sill,s*(half-.07)],[u,sill+.026,s*(half-.02)],
      [u,waist-.035,s*half],[u,waist,s*(half-.014)],
      [u,H*top-.053,s*(w*rw+.035)],[u,H*top-.016,s*w*rw],[u,H*top,0]];
    return [side(-1),side(1)];
  }
  const surfaces=new Map();
  function quad(key,a,b,c,d,flip=false){
    if(!surfaces.has(key))surfaces.set(key,[]);
    surfaces.get(key).push(...(flip?[a,c,b,a,d,c]:[a,b,c,a,c,d]).flat());
  }
  const sorted=[...xs].sort((a,b)=>a-b);
  for(let i=1;i<sorted.length;i++){
    const a=section(sorted[i-1]),b=section(sorted[i]),x=(sorted[i-1]+sorted[i])/2;
    const pillar=(x>-.058 && x<-.043) || (van && x>.18&&x<.19);
    const sideGlass=x>rearPane+.028 && x<windEnd-.024 && !pillar &&
      !(van && (spec.serviceKit==='medical'||!spec.serviceKit) && x<.14);
    const roofGlass=(x>=rearPane && x<roofStart)||(x>frontRoof && x<windEnd);
    for(let s=0;s<2;s++){
      for(let j=0;j<6;j++){
        const key=j===3 && sideGlass || j>=4 && roofGlass?'#304854':'paint';
        quad(key,a[s][j],a[s][j+1],b[s][j+1],b[s][j],s===1);
      }
    }
    quad('#282c2d',a[0][0],b[0][0],b[1][0],a[1][0]);
  }
  for(const [x,front] of [[-.5,false],[.5,true]]){
    const [a,b]=section(x);
    for(let j=0;j<5;j++)quad('paint',a[j],b[j],b[j+1],a[j+1],front);
    quad('paint',a[5],b[5],b[6],a[6],front);
  }
  for(const [key,coords] of surfaces){
    const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(coords,3));
    g.computeVertexNormals();part(g,key);
  }
  if(prius){
    box('#304854',-L*.498,H*.603,0,.026,H*.105,W*.75);
    box('#33383a',-L*.492,H*.665,0,.107,.041,W*.84);
    for(const s of [-1,1]){
      box('#ccc6bd',-L*.485,H*.587,s*w*.86,.10,.26,.115);
      box('tail',-L*.50,H*.607,s*w*.84,.034,.105,.094);
      part(new T.BoxGeometry(.37,.047,.14),'head',L*.425,H*.568,s*w*.79,0,s*.22,-.13);
    }
  }
  for(const s of [-1,1]){
    box('paint',L*.21,H*(van?.56:.69),s*(w+.066),van?.25:.19,.095,.15);
    for(const x of [-.16,.11])box('#44484a',L*x,H*(van?.465:.567),s*w,.125,.027,.02);
    if(spec.body==='estate'||spec.body==='crossover')box('#55595a',-L*.08,H*1.008,s*w*.68,L*.37,.04,.05);
  }
}
