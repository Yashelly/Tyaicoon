// Performance instruments for the viewer (docs/MUNICIPAL.md, Phase 0).
//
// Flags (query string):
//   ?perf=1     overlay panel and window.__perf counters; renders on demand as usual.
//   ?perf=loop  as perf=1, but renders every frame regardless of the dirty flag.
//   ?bench=1    scripted camera route; implies perf=loop; summary in window.__perf.result.
//   ?shots=1    deterministic presets for the screenshot runner (no perf overlay).
// Always present (cheap, outside the frame loop): window.__sceneReady and window.__viewer.
//
// Shadow and main pass counts. three.js renders the shadow map inside renderer.render(), before the main
// pass and before its own automatic info.reset(). With perf enabled we set renderer.info.autoReset = false,
// reset the counters before every render, and wrap renderer.shadowMap.render (an instance property that
// WebGLRenderer calls through the same object) so the counters are read before and after the shadow pass.
// The difference is the shadow pass; the remainder of the frame is the main pass.

import {Vector3} from 'three';

const hasWindow = typeof window !== 'undefined';
const FRAME_WINDOW = 120;

export function parseFlags(search) {
  const params = new URLSearchParams(search);
  const perf = params.get('perf');
  const bench = params.get('bench') === '1';
  const loop = perf === 'loop' || bench;
  const enabled = perf === '1' || loop;
  return {enabled, loop, bench, shots: params.get('shots') === '1'};
}

export const flags = parseFlags(hasWindow ? location.search : '');

// User Timing retains every measure until explicitly cleared. A camera
// loop revisits the same keys thousands of times. Keep the latest sample
// per key for the overlay and preserve the complete scripted benchmark.
export function streamingMeasures(mode, clock, capacity = 256) {
  const recent = new Set();
  let opening = true;
  function record(name, options) {
    // The cold-load benchmark uses the ordinary home URL.
    if ((!opening && !mode.enabled) || !clock?.measure) return;
    if (!mode.bench) {
      if (!clock.clearMeasures) return;
      if (recent.delete(name)) clock.clearMeasures(name);
      if (recent.size >= capacity) {
        const oldest = recent.values().next().value;
        recent.delete(oldest);
        clock.clearMeasures(oldest);
      }
      recent.add(name);
    }
    clock.measure(name, options);
  }
  record.opened = () => { opening = false; };
  return record;
}
export const measureStream = streamingMeasures(flags, globalThis.performance);

export function frameStats(intervals) {
  if (!intervals.length) return {frames: 0, median_ms: null, p95_ms: null, worst_ms: null};
  const sorted = [...intervals].sort((a, b) => a - b);
  const at = q => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
  const round = value => Math.round(value * 100) / 100;
  return {frames: sorted.length, median_ms: round(at(0.5)), p95_ms: round(at(0.95)), worst_ms: round(sorted.at(-1))};
}

// Centre of the densest building area: footprints are counted on a square grid (scene metres) and the
// mean first-vertex position of the fullest cell is returned. Works for any area.
export function densestBlock(features, project, cell = 150) {
  const cells = new Map();
  for (const feature of features ?? []) {
    const geometry = feature.geometry;
    const ring = geometry?.type === 'Polygon' ? geometry.coordinates[0]
      : geometry?.type === 'MultiPolygon' ? geometry.coordinates[0]?.[0] : null;
    if (!ring?.length) continue;
    const [x, z] = project(ring[0]);
    const key = `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
    const entry = cells.get(key) ?? {count: 0, x: 0, z: 0};
    entry.count++;
    entry.x += x;
    entry.z += z;
    cells.set(key, entry);
  }
  let best = null;
  for (const entry of cells.values()) if (!best || entry.count > best.count) best = entry;
  return best ? {x: best.x / best.count, z: best.z / best.count, buildings: best.count} : {x: 0, z: 0, buildings: 0};
}

// Camera presets as the UI offers them: overview, every view, and its approach/eye-level variant.
export function presetList(views, kindOf) {
  const presets = [{id: 'overview', label: 'Overview', kind: 'overview'}];
  for (const view of views) {
    const kind = kindOf(view);
    presets.push({id: view.id, label: view.name, kind});
    if (view.approach) {
      const variant = kind === 'road' ? 'Eye level' : 'Street approach';
      presets.push({id: `${view.id}:approach`, label: `${view.name} · ${variant}`, kind: `${kind}-approach`});
    }
  }
  return presets;
}

export function mark(name) {
  if (hasWindow && performance.mark) performance.mark(name);
}

// Without perf flags this is response.json() with two marks. With them the body is read as text first so
// that download (scene-fetched) and JSON parse (scene-parsed) are timed separately.
export async function readScene(response) {
  if (!flags.enabled) {
    mark('scene-fetched');
    const data = await response.json();
    mark('scene-parsed');
    return data;
  }
  const text = await response.text();
  mark('scene-fetched');
  const data = JSON.parse(text);
  mark('scene-parsed');
  return data;
}

// Loading milestones (performance marks, ms from the page's time origin; docs/MUNICIPAL.md R8):
// - `first-frame`: the first frame drawn on the canvas that shows the city, whichever comes first: the early
//   base-layer frame (game view, base layer and sky while the tiles load) or the viewer's first frame.
// - `playable`: the controls respond and the near tiles (the wanted leaves of the opening view) and the base layer
//   are drawn: two animation frames after the first compiled viewer frame with both. HLOD parents farther away
//   may still be loading (the base layer is drawn under them until they fade in). Survey mode has no base layer:
//   there every tile of the opening view is drawn. Recorded in both modes (also as the load step 'Playable').
// - `complete-frame`: the frame drawn once everything is loaded, just before scene-ready (named `first-frame`
//   before 2026-12-05).
// - `scene-ready`: two frames after complete-frame; window.__sceneReady resolves. Everything is loaded (every
//   tile in view, timetable, advertising, tree impostors, shaders); captures wait for it.
let firstFrameMarked = false;
export function firstFrame() {
  if (firstFrameMarked) return;
  firstFrameMarked = true;
  mark('first-frame');
}
export function playable() {
  mark('playable');
}
export const MILESTONES = ['scene-fetched', 'scene-parsed', 'first-frame', 'playable', 'complete-frame', 'scene-ready'];

// Readiness signal, created at module start.
let readyResolve = () => {};
let readyReject = () => {};
if (hasWindow) {
  window.__sceneReady = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  window.__sceneReady.catch(() => {});
}
const twoFrames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
export function sceneReady() {
  firstFrame();
  mark('complete-frame');
  twoFrames().then(() => {
    mark('scene-ready');
    measureStream.opened();
    readyResolve();
  });
}
export function sceneFailed(error) { readyReject(error); }

// setView may return a Promise (tile streaming: resolves when the view's wanted tiles are built).
// ready() resolves when the wanted tiles of the current view are built.
export function exposeViewer({views, kindOf, setView, ready = () => Promise.resolve(), vehiclesSettled = () => true}) {
  if (!hasWindow) return;
  window.__viewer = {
    presets: () => presetList(views, kindOf),
    ready: () => ready(),
    async show(id) {
      const [key, variant] = String(id).split(':');
      await setView(key, variant === 'approach');
      await twoFrames();
      // Vehicles, signals and water update at most every 40 ms of frame time: let those ticks run on the
      // new view before a screenshot is taken.
      if (flags.shots) for (let i = 0; i < 2; i++) { await new Promise(r => setTimeout(r, 60)); await twoFrames(); }
      // ... and until both vehicle layers have drawn this view (a long frame, such as transit planning, could
      // leave the previous preset's vehicles in the capture), then one more update.
      if (flags.shots) {
        for (let i = 0; i < 300 && !vehiclesSettled(); i++) await twoFrames();
        await new Promise(r => setTimeout(r, 60)); await twoFrames();
      }
    }
  };
}

// Random numbers: seeded (mulberry32) for screenshots and benchmarks so two runs match, Math.random otherwise.
export function seededRandom(seed = 0x2f6b1c3d) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const random = flags.shots || flags.bench ? seededRandom() : Math.random;

// Only the scripted benchmark consumes the long-task history.
const longTasks = [];
if (hasWindow && flags.bench && typeof PerformanceObserver !== 'undefined') {
  try {
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) longTasks.push({start_ms: Math.round(entry.startTime), duration_ms: Math.round(entry.duration)});
    }).observe({type: 'longtask', buffered: true});
  } catch { /* longtask is Chromium-only */ }
}

function milestones() {
  const out = {};
  for (const name of MILESTONES) {
    const entry = performance.getEntriesByName(name, 'mark')[0];
    out[name] = entry ? Math.round(entry.startTime) : null;
  }
  return out;
}

export function createPerf(renderer) {
  const info = renderer.info;
  info.autoReset = false;
  const shadow = {calls: 0, triangles: 0};
  const main = {calls: 0, triangles: 0};
  const shadowMap = renderer.shadowMap;
  const shadowRender = shadowMap.render;
  shadowMap.render = function (...args) {
    const calls = info.render.calls;
    const triangles = info.render.triangles;
    shadowRender.apply(this, args);
    shadow.calls = info.render.calls - calls;
    shadow.triangles = info.render.triangles - triangles;
  };
  const intervals = [];
  let lastFrame = null;
  let renderMs = 0;
  let sink = null;
  let panel = null;
  let panelUpdated = 0;
  let status = null;  // () => one line about this load (setStatus), e.g. held and failed tiles
  if (hasWindow) {
    panel = document.createElement('pre');
    panel.setAttribute('aria-hidden', 'true');
    Object.assign(panel.style, {
      position: 'fixed', right: '8px', bottom: '8px', zIndex: 1000, margin: 0, padding: '6px 8px',
      font: '11px/1.35 ui-monospace, Menlo, monospace', color: '#e8eef0', background: 'rgba(20, 28, 32, 0.78)',
      borderRadius: '4px', pointerEvents: 'none', whiteSpace: 'pre'
    });
    document.body.append(panel);
  }

  function snapshot() {
    return {
      main: {...main},
      shadow: {...shadow},
      frame: frameStats(intervals),
      render_cpu_ms: Math.round(renderMs * 100) / 100,
      memory: {...info.memory, programs: info.programs?.length ?? null},
      canvas: {width: renderer.domElement.width, height: renderer.domElement.height, dpr: renderer.getPixelRatio()}
    };
  }

  function updatePanel(now) {
    if (!panel || now - panelUpdated < 250) return;
    panelUpdated = now;
    const s = snapshot();
    const tri = value => (value / 1e6).toFixed(2) + ' M';
    panel.textContent = [
      `main   ${s.main.calls} calls ${tri(s.main.triangles)}`,
      `shadow ${s.shadow.calls} calls ${tri(s.shadow.triangles)}`,
      `frame  ${s.frame.median_ms ?? '–'} / ${s.frame.p95_ms ?? '–'} / ${s.frame.worst_ms ?? '–'} ms`,
      `geo ${s.memory.geometries} tex ${s.memory.textures} · ${s.canvas.width}×${s.canvas.height} @${s.canvas.dpr}`,
      flags.loop ? 'continuous' : 'on demand',
      ...(status ? [status()].filter(Boolean) : [])
    ].join('\n');
  }

  const perf = {
    continuous: flags.loop,
    // Called at the top of every animation-loop tick.
    tick(time) {
      if (lastFrame !== null) {
        const interval = time - lastFrame;
        intervals.push(interval);
        if (intervals.length > FRAME_WINDOW) intervals.shift();
        sink?.interval(interval);
      }
      lastFrame = time;
      updatePanel(time);
    },
    render(scene, camera) {
      shadow.calls = 0;
      shadow.triangles = 0;
      info.reset();
      const start = performance.now();
      renderer.render(scene, camera);
      renderMs = performance.now() - start;
      main.calls = info.render.calls - shadow.calls;
      main.triangles = info.render.triangles - shadow.triangles;
      sink?.rendered(main, shadow, renderMs);
    },
    snapshot,
    setSink(next) { sink = next; },
    setStatus(next) { status = next; },
    result: null,
    done: false
  };
  if (hasWindow) window.__perf = perf;
  return perf;
}

// Scripted route. `viewer` gives renderer, camera, controls, model, data, roads (road_views shown) and setView.
export async function runBench(perf, viewer) {
  await window.__sceneReady;
  const {camera, controls, model, data, roads, setView, renderer} = viewer;
  controls.enabled = false;
  const segments = [];
  let current = null;
  perf.setSink({
    interval(ms) { current?.intervals.push(ms); },
    rendered(main, shadow, cpu) {
      if (!current) return;
      current.renders++;
      current.max.main_calls = Math.max(current.max.main_calls, main.calls);
      current.max.main_triangles = Math.max(current.max.main_triangles, main.triangles);
      current.max.shadow_calls = Math.max(current.max.shadow_calls, shadow.calls);
      current.max.shadow_triangles = Math.max(current.max.shadow_triangles, shadow.triangles);
      current.cpu.push(cpu);
      if (shadow.calls && current.shadowFrame == null) current.shadowFrame = {interval: current.intervals.length, cpu};
    }
  });
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const collector = name => ({name, intervals: [], cpu: [], renders: 0,
    max: {main_calls: 0, main_triangles: 0, shadow_calls: 0, shadow_triangles: 0}});
  // Frames right after a view change (shader compilation for fog, first upload) are timed separately.
  async function settle(frames = 6) {
    current = collector('settle');
    for (let i = 0; i < frames; i++) await frame();
    const worst = frameStats(current.intervals).worst_ms;
    current = null;
    return worst;
  }
  async function segment(name, seconds, step, settled = null) {
    current = collector(name);
    const start = performance.now();
    for (;;) {
      const t = Math.min(1, (performance.now() - start) / (seconds * 1000));
      step?.(t);
      controls.update();
      await frame();
      if (t >= 1) break;
    }
    await frame();
    const cpu = frameStats(current.cpu);
    segments.push({name, seconds, ...frameStats(current.intervals), renders: current.renders, settle_worst_ms: settled,
      render_cpu_median_ms: cpu.median_ms, render_cpu_worst_ms: cpu.worst_ms, ...current.max});
    current = null;
  }

  // 1. Overview hold.
  setView('overview');
  const overviewSettle = await settle();
  const overviewTarget = controls.target.clone();
  const overviewEye = camera.position.clone();
  await segment('overview-hold', 2, null, overviewSettle);
  const overview = perf.snapshot();

  // 2. Orbit 360° at overview distance.
  const offset = overviewEye.clone().sub(overviewTarget);
  const radius = Math.hypot(offset.x, offset.z);
  const angle0 = Math.atan2(offset.z, offset.x);
  await segment('orbit-360', 8, t => {
    const angle = angle0 + t * Math.PI * 2;
    camera.position.set(overviewTarget.x + radius * Math.cos(angle), overviewEye.y, overviewTarget.z + radius * Math.sin(angle));
  });

  // 3. Dolly to 60 m above the densest block.
  const block = densestBlock(data.buildings?.features, model.project);
  const blockGround = model.elevation(block.x, block.z);
  const blockTarget = new Vector3(block.x, blockGround, block.z);
  const horizontal = new Vector3(offset.x, 0, offset.z).setLength(45);
  const blockEye = new Vector3(block.x + horizontal.x, blockGround + 60, block.z + horizontal.z);
  await segment('dolly-dense-block', 4, t => {
    const ease = t * t * (3 - 2 * t);
    controls.target.lerpVectors(overviewTarget, blockTarget, ease);
    camera.position.lerpVectors(overviewEye, blockEye, ease);
  });

  // 4. Eye-level travel, 300 m along the first road view (eye → look-at direction of its eye-level preset).
  const road = roads[0];
  let roadInfo = null;
  if (road) {
    setView(road.id, Boolean(road.approach));
    const roadSettle = await settle();
    const eye0 = camera.position.clone();
    const target0 = controls.target.clone();
    const direction = target0.clone().sub(eye0).setY(0).normalize();
    const lift = eye0.y - model.elevation(eye0.x, eye0.z);
    const targetLift = target0.y - model.elevation(target0.x, target0.z);
    roadInfo = {id: road.id, variant: road.approach ? 'approach' : 'camera', eye_height_m: Math.round(lift * 10) / 10};
    await segment('eye-level-300m', 6, t => {
      const shift = direction.clone().multiplyScalar(300 * t);
      const eye = eye0.clone().add(shift);
      const target = target0.clone().add(shift);
      camera.position.set(eye.x, model.elevation(eye.x, eye.z) + lift, eye.z);
      controls.target.set(target.x, model.elevation(target.x, target.z) + targetLift, target.z);
    }, roadSettle);
  }

  // 5. One forced shadow refresh from the overview.
  setView('overview');
  await settle();
  current = collector('shadow-refresh');
  // With cached cascades (src/cascades.js) the refresh is driven per cascade: invalidate all of them.
  // The cascades refresh one per frame, so the segment's maxima are per cascade; wait for all of them.
  if (viewer.cascades) viewer.cascades.invalidate('all'); else renderer.shadowMap.needsUpdate = true;
  for (let i = 0; i < 3 || (i < 12 && viewer.cascades?.pending()); i++) await frame();
  await frame();
  // The interval recorded on the tick after the refresh render covers that render.
  const shadowFrame = current.shadowFrame;
  const round = value => value == null ? null : Math.round(value * 100) / 100;
  const refresh = {...current.max, render_cpu_ms: round(shadowFrame?.cpu),
    frame_interval_ms: round(shadowFrame ? current.intervals[shadowFrame.interval] : null)};
  segments.push({name: 'shadow-refresh', ...refresh});
  current = null;
  perf.setSink(null);
  controls.enabled = true;

  const after = longTasks.filter(task => task.start_ms > (milestones()['scene-ready'] ?? Infinity));
  const memory = performance.memory;
  perf.result = {
    version: 1,
    date: new Date().toISOString(),
    scene: {title: data.title ?? null, bbox: data.bbox, buildings: data.buildings?.features?.length ?? 0},
    route: {dense_block: {x: Math.round(block.x), z: Math.round(block.z), buildings: block.buildings}, road: roadInfo},
    overview: {main: overview.main, shadow: overview.shadow},
    segments,
    milestones_ms: milestones(),
    long_tasks: {count: longTasks.length, max_ms: Math.max(0, ...longTasks.map(task => task.duration_ms)),
      total_ms: longTasks.reduce((sum, task) => sum + task.duration_ms, 0), after_ready: after, all: longTasks},
    js_heap: memory ? {used_mb: Math.round(memory.usedJSHeapSize / 1048576), total_mb: Math.round(memory.totalJSHeapSize / 1048576)} : null,
    renderer_memory: {...renderer.info.memory, programs: renderer.info.programs?.length ?? null},
    canvas: {width: renderer.domElement.width, height: renderer.domElement.height, dpr: renderer.getPixelRatio(),
      css_width: renderer.domElement.clientWidth, css_height: renderer.domElement.clientHeight},
    user_agent: navigator.userAgent
  };
  perf.done = true;
  return perf.result;
}
