// Match a loaded street to directed atlas links once at path construction. A path can continue
// over several OSM ways. Weight the hourly lane densities by the length driven on each link,
// so density changes never force a new car identity halfway down a street.
export function streetDensity(table, project) {
  const {ways, starts, xs, zs, references, header, links, planes} = table;
  const [ox, oz] = project(header.origin);
  const heads = new Map(), next = new Int32Array(links);
  for (let i=0; i<links; ++i) {
    const way=ways[references[i] & 0x7fffffff];
    next[i]=heads.get(way) ?? -1;
    heads.set(way,i);
  }

  function match(id, part) {
    const way = /(?:^|-)way-(\d+)(?:-|$)/.exec(id);
    if (!way) return -1;
    const px=part.x+part.dx*part.len/2-ox, pz=part.z+part.dz*part.len/2-oz;
    let best=12*12, result=-1; // 3 m line simplification, rounding and district cut tolerances
    for (let i=heads.get(Number(way[1])) ?? -1; i>=0; i=next[i]) {
      const ref=references[i], segment=ref & 0x7fffffff, sign=ref>>>31 ? -1 : 1;
      const start=starts[segment];
      let x=xs[start], z=zs[start];
      for (let j=start+1;j<starts[segment+1];j++) {
        const dx=xs[j], dz=zs[j], d2=dx*dx+dz*dz;
        if (d2 && sign*(part.dx*dx+part.dz*dz) > .5*Math.sqrt(d2)) {
          const t=Math.max(0,Math.min(1,((px-x)*dx+(pz-z)*dz)/d2));
          const distance=(x+t*dx-px)**2+(z+t*dz-pz)**2;
          if (distance<best) { best=distance; result=i; }
        }
        x+=dx; z+=dz;
      }
    }
    return result;
  }

  return (parts, limit = Infinity) => {
    const weights=new Map();
    let total=0;
    for(const part of parts){
      const i=match(part.way,part);
      if(i<0)continue;
      weights.set(i,(weights.get(i)??0)+part.len);
      total+=part.len;
    }
    if(!total)return null; // service roads and unmatched ways retain the profile estimate
    const hourly=new Float32Array(24);
    // Density includes queues. Advancing those slots at free speed turns a jam
    // into a stream of arrivals. Sum travel times on the directed links first.
    const speeds=planes.speedRatio && table.free ? new Float32Array(24) : null;
    const metres=speeds ? new Float64Array(25) : null;
    for(const [i,length] of weights)for(let h=0;h<24;h++){
      const index=h*links+i;
      hourly[h]+=length/total*153*(planes.density[index]/255)**2;
      if(speeds){
        const speed=Math.max(.5,planes.speedRatio[index]/255*Math.max(5,table.free[i])/3.6);
        speeds[h]+=length/Math.min(limit,speed);
      }
    }
    if(speeds){
      for(let h=0;h<24;h++) speeds[h]=total/speeds[h];
      // Integrate the linear hourly curve once. Multiplying the *current*
      // speed by time since midnight would rewind cars as a peak approaches.
      for(let h=0;h<24;h++) metres[h+1]=metres[h]+1800*(speeds[h]+speeds[(h+1)%24]);
    }
    // Keep a fixed slot grid over the day, with extra slots only on paths exceeding the
    // old 1/23 m limit. The queue still checks individual body lengths and transit.
    const spacing=Math.max(7,Math.min(23,1000/Math.max(...hourly)));
    return {hourly,spacing,matchedMetres:total,speeds,metres};
  };
}

export function hourlyDensity(hourly,seconds) {
  const hour=((seconds%86400)+86400)%86400/3600;
  const h=Math.floor(hour);
  return hourly[h]+(hourly[(h+1)%24]-hourly[h])*(hour-h);
}
