// Passage counts describe demand. Convert to a bounded, estimated lane queue using
// green time, discharge headway, and the number of bodies that fit on the approach.
export function queueService(net){
  const blocks=new WeakMap(),span=120,spacing=6.6;
  function serviceOpen(lane,t){
    const aspect=net.lamp(lane,t);
    return aspect==null || (aspect==='green' && net.lamp(lane,t-.8)==='green');
  }
  function block(lane,t){
    const start=Math.floor(t/span)*span;
    let cache=blocks.get(lane);
    if(!cache)blocks.set(lane,cache=new Map());
    if(cache.has(start))return cache.get(start);
    const count=new Float32Array(span),open=new Uint8Array(span);
    const capacity=Math.max(1,Math.floor(lane.length/spacing));
    let waiting=0;
    for(let i=-span;i<span;i++){
      const time=start+i,green=serviceOpen(lane,time);
      const volume=net.laneDemand(lane,time);
      // A relative detector profile supplies the time pattern. The peak per-lane
      // arrival rate and two-second service headway are calibration parameters.
      const arrival=lane.transit?.015:.001+volume*(.025+.021*lane.load);
      waiting=Math.min(capacity,Math.max(0,waiting+arrival-(green?.5:0)));
      if(i>=0){count[i]=waiting;open[i]=Number(green);}
    }
    const value={count,open,capacity};
    cache.set(start,value);
    if(cache.size>40)cache.delete(cache.keys().next().value);
    return value;
  }
  const index=t=>((Math.floor(t)%span)+span)%span;
  function at(lane,t){return block(lane,t).count[index(t)];}
  function passage(lane,t){
    const first=block(lane,t),ahead=Math.floor(first.count[index(t)]);
    let places=ahead,credit=0;
    // A long red or several short greens can take more than eight minutes to
    // discharge the queue. Continue looking for the next legal service slot.
    const until=lane.signal.searchThrough(lane,t);
    for(let d=0;t+d<=until;d++){
      const time=t+d;
      if(!block(lane,time).open[index(time)]){credit=0;continue;}
      if(places<=0 && serviceOpen(lane,time) && !lane.crossings.some(c=>net.pedestrian(c,time)!=null))
        return {delay:d,ahead,tailMetres:Math.min(lane.length,ahead*spacing)};
      if(++credit>=2){credit=0;places--;}
    }
    return {delay:Infinity,ahead,tailMetres:Math.min(lane.length,ahead*spacing)};
  }
  return {at,passage,serviceOpen};
}


// A split in the map can put the next queue just beyond a very short lane.
// Test the space the car will actually need on its only legal continuation.
export function receivingSpace(lane, requiredMetres, tailOn) {
  while (lane && requiredMetres > 0) {
    const tail = tailOn(lane);
    if (tail && tail.m - tail.length / 2 < requiredMetres) return false;
    requiredMetres -= lane.length;
    lane = lane.soleExit;
  }
  return true;
}
