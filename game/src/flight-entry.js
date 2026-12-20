import {flightPayload,flightWorld} from './flight-frame.js';
import './flight-card.css';
import {createFlightLayer as createLayer} from './flight-layer.js';

// The network module is supplied independently by the airfield builder.
// Keep the optional import inside the lazy flight entry, including on branches without it.
const networkModule=import.meta.glob('./airfield-network.js',{eager:true})['./airfield-network.js'];
export function createFlightLayer(args) {
  const id=args.block.schedule.airport;
  const field=args.airfields.airfields.find(f=>f.id===id);
  const network=args.network??(field?.edges?.[0]?.length===8
    ?networkModule?.createAirfieldNetwork(args.airfields,{airfield:id}):null);
  return createLayer({...args,network});
}

export async function loadFlightLayer(args) {
  const block=await flightPayload(args.block,new URL(args.baseUrl,location.href));
  const airfields=flightWorld(args.airfields,args.frame);
  return createFlightLayer({...args,block,airfields});
}
