// Version 1 lane bundles predate trafficRole. Preserve access and road class on
// those bundles until the city is rebuilt with the topology-derived roles.
export function trafficRole(road) {
  if (road.trafficRole) return road.trafficRole;
  const access = ['motorcar','motor_vehicle','vehicle','access']
    .map(key => road[key+':direction'] ?? road[key+':'+road.direction] ?? road[key])
    .find(value => value != null);
  if (['no','private','customers','permit','delivery','forestry','agricultural'].includes(access))
    return 'restricted-access';
  if (access === 'destination' || ['service','living_street'].includes(road.highway)) return 'local-access';
  return ['residential','unclassified'].includes(road.highway) ? 'local-through' : 'through';
}

export function demandScale(role, highway, settings = {}) {
  let key, fallback;
  if (role === 'local-access' && highway === 'service') [key,fallback] = ['serviceAccess',.008];
  else if (role === 'local-access') [key,fallback] = ['localAccess',.08];
  else if (role === 'local-through') [key,fallback] = ['localThrough',.45];
  else return role === 'restricted-access' ? 0 : 1;
  const value = settings[key];
  return Number.isFinite(value) && value >= 0 && value <= 1 ? value : fallback;
}

// Work backwards over legal, directed movements. Inbound local trips can
// terminate at the end of a branch. Outbound residents seek a public street.
function distances(lanes, key, targets, allowPredecessor) {
  for (const lane of lanes) lane[key] = Infinity;
  const queue = [...targets];
  for (const lane of queue) lane[key] = 0;
  for (const lane of queue) {
    for (const prev of lane.incoming) {
      if (allowPredecessor(prev) && prev[key] === Infinity) {
        prev[key] = lane[key] + 1;
        queue.push(prev);
      }
    }
  }
}

export function prepareTripRoutes(net) {
  for (const lane of net.lanes.values()) {
    lane.trafficRole = trafficRole(lane);
    lane.privateTraffic = !lane.transit && !lane.tunnel && lane.trafficRole !== 'restricted-access';
    lane.accessOnly = lane.trafficRole === 'local-access';
    lane.demandScale = demandScale(lane.trafficRole, lane.highway, net.profile.behaviour?.ambientDemand);
  }
  for(const l of net.lanes.values()){
    if(l.terminalApproach && l.trafficRole!=='through')l.privateTraffic=false;
  }
  for(const l of net.lanes.values()){
    l.shared=l.privateTraffic && l.served && l.siblings.some(n=>n.privateTraffic && !n.served);
  }
  const eligible = [...net.lanes.values()].filter(l => l.privateTraffic);
  for (const lane of eligible) {
    const exits = lane.next.filter(m => m.lane.privateTraffic);
    lane.soleExit = exits.length === 1 ? exits[0].lane : null;
  }
  const local = l => l.privateTraffic && l.accessOnly;
  const street = l => l.privateTraffic && !l.accessOnly;
  const streets = eligible.filter(street);
  const localEnds = eligible.filter(l => local(l) && !l.next.some(m => m.lane.privateTraffic));
  distances(eligible, 'destinationSteps', localEnds, local);
  distances(eligible, 'outboundSteps', streets, local);
  const streetEnds = streets.filter(l => !l.next.some(m => street(m.lane)));
  distances(eligible, 'exitSteps', streetEnds, street);
  return eligible;
}

export function tripOptions(car, lane, moves, destinationDraw) {
  if (lane.accessOnly) {
    const key = car.localDestination || !Number.isFinite(lane.outboundSteps) ? 'destinationSteps' : 'outboundSteps';
    return moves.filter(m => m.lane[key] < lane[key] && (key === 'outboundSteps' || m.lane.accessOnly));
  }
  const publicMoves = moves.filter(m => !m.lane.accessOnly);
  const seeking = car.travel >= car.tripMetres;
  if (seeking || !publicMoves.length) {
    const localEnds = moves.filter(m => m.lane.accessOnly && Number.isFinite(m.lane.destinationSteps));
    if (localEnds.length && (!publicMoves.length || destinationDraw < .025)) return localEnds;
    const towardExit = publicMoves.filter(m => m.lane.exitSteps < lane.exitSteps);
    if (towardExit.length) return towardExit;
  }
  return publicMoves;
}
