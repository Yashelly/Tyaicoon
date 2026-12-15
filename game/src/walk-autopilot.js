// Soak across the active district rather than fixed geographic waypoints.
import {citySettings} from './city-settings.js';
export function route(bounds) {
  if (citySettings.walk) return citySettings.walk;
  const [west,south,east,north] = bounds;
  const scale = Math.max(100, Math.min(1400, (north-south)*95000));
  return [[.5,.5,1.3],[.2,.3,.75],[.7,.25,.5],[.8,.8,1],[.3,.7,.7],[.5,.5,1.9]]
    .map(([u,v,f],i) => ['view '+i, west+(east-west)*u, south+(north-south)*v, scale*f, 5000])
    .concat([['drag', null, null, null, 0]]);
}
const DRAG = [[150, 0], [-150, 0], [150, 110], [-150, -110], [200, 0], [-200, 0]];

export function startWalk({bounds, controls, project, home, minutes = 12, onStep = () => {}} = {}) {
  const state = {started: performance.now(), loop: 0, step: null, done: false};
  window.__walk = state;
  const until = state.started + minutes * 60000;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  (async () => {
    while (performance.now() < until) {
      for (const [name, lon, lat, distance, hold] of route(bounds)) {
        if (performance.now() >= until) break;
        state.step = name;
        onStep(name);
        if (name === 'drag') {
          for (const [dx, dz] of DRAG) {
            const t = controls.target;
            controls.flyTo({target: {x: t.x + dx, y: t.y, z: t.z + dz}}, {duration: 0.8});
            await wait(1300);
          }
          continue;
        }
        const [x, z] = project([lon, lat]);
        controls.flyTo({target: {x, z}, distance}, {duration: 1.2});
        await wait(hold);
      }
      state.loop++;
    }
    state.step = 'home';
    await home();
    await wait(20000);
    state.done = true;
    onStep('done');
  })();
  return state;
}
