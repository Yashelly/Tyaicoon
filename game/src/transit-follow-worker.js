import {displayNetwork} from './traffic-network.js';
import {compileLaneSequences} from './transit-lane-path-v2.js';
import {serviceIndex} from './transit-service.js';
import {createTransitFollow} from './transit-follow.js';
import {serveFollowPairs} from './transit-follow-stream.js';

// The first request may arrive before the lane worker has supplied its
// geometry. Only one request can be outstanding, even during a clock drag.
self.onmessage = ({data: input}) => {
  let first;
  self.onmessage = ({data}) => { first = data; };
  input.onmessage = ({data}) => {
    input.close();
    if (data.error) return self.postMessage(data);
    const {service, models, movement, geometry, junctions, inputs} = data;
    const lanes = compileLaneSequences(junctions, displayNetwork(geometry), inputs);
    if (lanes.report.refused) return self.postMessage({error:lanes.report.refused});
    lanes.setStops(service.patterns);
    const index = serviceIndex(service, null, models);
    const follow = createTransitFollow(index, {...movement, warmUp:false, sliceMs:0, laneSequences:lanes});
    serveFollowPairs(self, follow, index);
    if (first !== undefined) self.onmessage({data:first});
  };
};
