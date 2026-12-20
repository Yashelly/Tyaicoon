// SPDX-License-Identifier: GPL-3.0-or-later
// Airfield network v1 uses city metres. Both paint and the camera use the
// manifest's centred world metres. Translate once, before routing and planning.
export function flightWorld(block, frame) {
  if (!frame || !block.origin) return block; // Legacy practice data is already centred.
  const [lon,lat]=block.origin, {city,center:[cx,cz]}=frame;
  if (Math.abs(city.lon0-lon)>1e-7 || Math.abs(city.lat0-lat)>1e-7)
    throw Error('Airfield network uses another scene origin');
  if (!cx && !cz) return block;
  const point=([x,z])=>[x-cx,z-cz];
  return {...block,airfields:block.airfields.map(field=>({
    ...field, nodes:field.nodes.map(point),
    edges:field.edges.map(edge=>{
      if(!edge[6]?.length) return edge;
      const copy=edge.slice();
      copy[6]=edge[6].map((v,i)=>v-(i%2?cz:cx));
      return copy;
    }),
    stands:field.stands.map(s=>({...s,stop:point(s.stop)})),
    runways:field.runways.map(r=>({...r,ends:r.ends.map(e=>({
      ...e,threshold:point(e.threshold),...(e.end?{end:point(e.end)}:{})
    }))}))
  }))};
}

export async function flightPayload(block, baseUrl, request=fetch) {
  if(block.schedule) return block;
  if(block.version!==1 || !/^flight-day-[a-f0-9]{16}\.json$/.test(block.file))
    throw Error('Invalid offline flight reference');
  const response=await request(new URL(block.file,baseUrl));
  if(!response.ok) throw Error('Schedule unavailable ('+response.status+')');
  const payload=await response.json();
  if(payload?.schedule?.version!==1) throw Error('Invalid flight schedule');
  return payload;
}
