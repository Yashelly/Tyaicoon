import {binaryNetwork, network} from './street-routing.js';

let pending;
// A .bin graph is viewed in place (typed arrays over the response buffer); a .json graph (older bundles) is
// parsed into the object graph as before.
self.onmessage = async ({data}) => {
  try {
    pending ??= fetch(data.url)
      .then((response) => {
        if (!response.ok) throw Error('Could not open the routing graph.');
        return new URL(response.url || data.url).pathname.endsWith('.bin')
          ? response.arrayBuffer().then(binaryNetwork)
          : response.json().then(network);
      })
      .catch((error) => {
        pending = undefined;
        throw error;
      });
    const graph = await pending;
    const legs = data.legs.map((leg) => graph.route(...leg));
    self.postMessage({id: data.id, legs});
  } catch (error) {
    self.postMessage({id: data.id, error: error.message});
  }
};
