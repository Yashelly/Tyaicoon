// SPDX-License-Identifier: GPL-3.0-or-later
// Developer-only scene. No WebGPU imports or settings in the production viewer.
import {WebGLRenderer} from 'three';
import {
  Color, Fog, LinearSRGBColorSpace, PerspectiveCamera, Scene, Vector3, WebGPURenderer,
} from 'three/webgpu';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {createFarTraffic} from '../src/far-traffic.js';
import {createTrafficMaterials} from '../src/far-traffic-nodes.js';
import {createTrafficSelection} from '../src/far-traffic-selection.js';
import {sceneFrame} from '../src/tiles.js';
import {createBackdrop} from './lib/traffic-backdrop.mjs';

const params = new URLSearchParams(location.search);
const output = document.querySelector('output');
const form = document.querySelector('form');
const testing = params.has('test');
const mode = [...form.elements.mode.options].some(o => o.value === params.get('mode')) ? params.get('mode') : 'auto';
form.elements.mode.value = mode;
const main = document.querySelector('main');
let saveView, stopped = false;

// Restart with a fresh canvas. A WebGPU canvas cannot later acquire a GL
// context. Keep the guard in the URL so recovery works with storage blocked.
function recover(message) {
  if (stopped) return;
  stopped = true;
  console.warn(message);
  if (params.has('recovered') || mode === 'legacy') {
    output.textContent = message;
    window.labError = message;
    return;
  }
  saveView?.();
  params.set('mode', 'legacy');
  params.set('recovered', '1');
  location.replace('?' + params);
}

async function start() {
  const name = params.get('scene') || 'city-tiles';
  if (!/^[\w-]+$/.test(name)) throw Error('Invalid scene name.');
  const baseUrl = new URL('/generated/' + name + '/', location.href);
  const response = await fetch(new URL('scene.json', baseUrl));
  if (!response.ok) throw Error('Missing local tile manifest for ' + name);
  const manifest = await response.json();
  if (!manifest.farTraffic) throw Error('Choose a tiled city with a far traffic table.');
  const frame = sceneFrame(manifest);
  const focus = params.has('at') ? params.get('at').split(',').map(Number) : manifest.origin;
  if (focus?.length !== 2 || !focus.every(Number.isFinite)) throw Error('Use at=longitude,latitude.');
  const centre = frame.project(focus);
  const scene = new Scene();
  const camera = new PerspectiveCamera(42, innerWidth / innerHeight, 1, 40000);
  const sky = new Color(0x101c29).convertLinearToSRGB();
  scene.background = sky;
  scene.fog = new Fog(sky, 5000, 17000);
  const backdrop = params.has('bare') ? null : await createBackdrop(scene, manifest, baseUrl, frame, centre);
  const target = new Vector3(centre[0], backdrop?.elevation(...centre) || 0, centre[1]);
  const options = {antialias: true};
  const renderer = mode === 'legacy' ? new WebGLRenderer(options) :
    new WebGPURenderer({...options, forceWebGL: mode === 'gl'});
  if (renderer.isWebGPURenderer) {
    const onLost = renderer.onDeviceLost.bind(renderer);
    renderer.onDeviceLost = info => {
      if (stopped) return;
      onLost(info);
      recover('Graphics device lost.');
    };
    const timer = setTimeout(() => recover('Graphics initialization timed out.'), 12000);
    try {
      await renderer.init();
    } catch (error) {
      recover(error.message);
      return;
    } finally {
      clearTimeout(timer);
    }
    if (stopped) return;
  }
  const hardware = !!renderer.backend?.isWebGPUBackend;
  const compute = mode === 'compute' && hardware;
  const actual = mode === 'legacy' ? 'legacy' : compute ? 'compute' : hardware ? 'gpu' : 'gl';
  renderer.outputColorSpace = LinearSRGBColorSpace;
  renderer.setSize(innerWidth, innerHeight, false);
  main.append(renderer.domElement);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(target);
  controls.maxPolarAngle = Math.PI * 0.48;
  controls.minDistance = 70;
  controls.maxDistance = 15000;
  function pose(radius, angle, shift = 0) {
    controls.target.copy(target);
    controls.target.x += shift;
    camera.position.copy(controls.target).add(new Vector3(
      radius * Math.sin(angle) * 0.62, radius * 0.7846, radius * Math.cos(angle) * 0.62));
    controls.update();
  }
  pose(1850, 0);
  let selection;
  const trafficOptions = {
    manifest: manifest.farTraffic, baseUrl, scene, project: frame.project, origin: manifest.origin,
    elevation: backdrop?.elevation || (() => 0), target: () => controls.target, nearMetres: () => 600,
  };
  const traffic = await createFarTraffic({...trafficOptions,
    createMaterials: mode === 'legacy' ? undefined : createTrafficMaterials,
    createSelection: compute ? config => (selection = createTrafficSelection(renderer,config)) : undefined,
  });
  addEventListener('pagehide', event => {
    if (event.persisted) return;
    stopped = true;
    renderer.setAnimationLoop(null);
    controls.dispose();
    traffic.dispose();
    backdrop?.dispose();
    renderer.dispose();
  });
  const sun = new Vector3(0, -1, 0);
  function draw(seconds, day = false) {
    if (stopped) return;
    sun.y = day ? 1 : -1;
    camera.updateMatrixWorld();
    try {
      traffic.frame(camera, seconds, sun, renderer.domElement.height, seconds * 1000);
      renderer.render(scene, camera);
    } catch (error) {
      recover(error.message);
    }
  }

  let playing = !testing && !params.has('paused'), day = params.has('day'), previous, seconds = 17 * 3600;
  const saved = params.get('view')?.split(',').map(Number);
  if (saved?.length === 7 && saved.every(Number.isFinite)) {
    camera.position.fromArray(saved);
    controls.target.fromArray(saved, 3);
    controls.update();
    seconds = saved[6];
  }
  saveView = () => {
    params.set('view', [...camera.position, ...controls.target, seconds].map(x => x.toFixed(5)).join(','));
    if (day) params.set('day', '1'); else params.delete('day');
    if (playing) params.delete('paused'); else params.set('paused', '1');
  };
  draw(seconds, day);
  if (stopped) return;
  if (testing) {
    document.querySelector('aside').hidden = true;
    window.lab = {renderer, camera, controls, traffic, trafficOptions, selection, pose, draw, actual, backdrop};
  }
  output.textContent = ({legacy:'Original WebGL 2', gl:'TSL on WebGL 2', gpu:'TSL on WebGPU',
    compute:'TSL on WebGPU with GPU selection'})[actual] +
    (['gpu', 'compute'].includes(mode) && !hardware ? ' · WebGPU unavailable' : '') +
    (params.has('recovered') ? ' · Recovered from a renderer failure' : '');
  const pause = document.querySelector('#pause'), light = document.querySelector('#light');
  pause.textContent = playing ? 'Pause' : 'Resume';
  light.textContent = day ? 'Night' : 'Day';
  pause.onclick = () => { playing = !playing; pause.textContent = playing ? 'Pause' : 'Resume'; };
  light.onclick = () => { day = !day; light.textContent = day ? 'Night' : 'Day'; draw(seconds, day); };
  addEventListener('resize', () => {
    if (stopped) return;
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight, false);
    draw(seconds, day);
  });
  if (!testing) {
    controls.addEventListener('change', () => { if (!playing) draw(seconds, day); });
    renderer.setAnimationLoop(time => {
      if (stopped) {
        renderer.setAnimationLoop(null);
        return;
      }
      if (playing && previous !== undefined) {
        seconds = (seconds + (time - previous) / 1000) % 86400;
        draw(seconds, day);
      }
      previous = time;
    });
  }
}
form.onsubmit = event => {
  event.preventDefault();
  saveView?.();
  params.set('mode', form.elements.mode.value);
  params.delete('recovered');
  location.search = params.toString();
};
start().catch(error => {
  output.textContent = error.message;
  console.error(error);
  window.labError = error.message;
});
