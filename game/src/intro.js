// The opening sequence (docs/evidence/massing-draw/REPORT.md, "Opening sequence"). Behind ?intro=1 with ?massing=1;
// without it nothing here runs. The shots, the title and the greetings come from the scene's experience.opening block
// (harness/opening.py); the landmark comes from the shot's opening package, fetched before anything else the
// sequence needs.
//
// Full form (first visit, and again after `absence_days`):
//   A  only the landmark stands, lit for the hour (from the package, before any tile)
//   B  a scanner sweep crosses the frame; behind it the city appears as ghost buildings that pulse
//   C  the title and the greeting by the city's hour arrive
//   D  from the landmark outward a wave admits leaves; a leaf condenses (the hybrid arrival, massing-arrive.js) only
//      when the wave has reached it and its tile is there, and only then are its detailed buildings shown, so no
//      detail shows through a ghost; far blocks and canopy appear inside the wave's radius; the title leaves
//   E  the camera pulls out to the home view and hands over to the controls; ghosts still waiting for tiles keep
//      breathing until their tiles come or for at most HOLD_AFTER_S, then turn into the simple houses
// Short form (other loads): the camera opens at home; ghosts pulse once and condense as the tiles come; no title;
// under 1.5 s, then any ghost left turns into its simple house.
// Any tap, click, key or wheel skips to the end at once. prefers-reduced-motion gets the short form.
// No per-building draw call or material: everything is the massing overlay and a few uniforms; no allocation per
// frame (fixed typed arrays; the record scan reuses them).
import * as THREE from 'three';
import {greetingFor} from './opening-greeting.js';
import {assembleLandmark} from './architecture.js';

export {greetingFor};

const KEY_LAST = 'vt.intro.lastFull', KEY_SHOT = 'vt.intro.shot';
// Seconds from the viewer's start. The sequence is the loading wait: the wave starts at waveMin, the pull-out once
// the home view is playable (its tiles shown) and the wave has run pullAfter, and everything ends within `after`
// seconds of the home view becoming playable (holdMax caps the wait for a home view that never completes).
const T = {sweepStart: 0.3, sweepEnd: 1.5, title: 0.8, waveMin: 1.6, titleOut: 1.0, pullAfter: 0.8, pullSeconds: 1.8,
  waveSpeed: 700, holdMax: 12, after: 5, shortSeconds: 0.6, shortFade: 0.4, clearRadius: 45, massingRadius: 3000};
const GHOST_FADE_S = 0.6;

// Which form plays and which shot, from the URL (?introForm=full|short, ?introShot=id), reduced motion and local
// storage (the time of the last full sequence, and the shot it played).
export function chooseIntro(opening, {params, storage, now = Date.now(), reducedMotion = false}) {
  const shots = (opening?.shots ?? []).filter(s => s.status === 'approved' || s.status === 'proposed');
  if (!shots.length) return null;
  const absence = (opening.absence_days ?? 14) * 86400e3;
  let last = 0, index = -1;
  try { last = Number(storage?.getItem(KEY_LAST)) || 0; index = Number(storage?.getItem(KEY_SHOT) ?? -1); } catch { /* private mode */ }
  const asked = params.get('introForm');
  const form = asked === 'full' || asked === 'short' ? asked : reducedMotion ? 'short' : !last || now - last > absence ? 'full' : 'short';
  const byId = params.get('introShot') && shots.find(s => s.id === params.get('introShot'));
  // A first visit opens on the first shot (the reviewed first landmark); later full plays take the next one.
  const shot = byId || (form === 'full' ? shots[last ? (index + 1) % shots.length : 0] : shots[0]);
  return {form, shot, remember() {
    if (form !== 'full') return;
    try { storage?.setItem(KEY_LAST, String(now)); storage?.setItem(KEY_SHOT, String(shots.indexOf(shot))); } catch { /* private mode */ }
  }};
}

export async function fetchPackage(baseUrl, file) {
  const response = await fetch(new URL(file, baseUrl).href);
  if (!response.ok) throw new Error(`Opening package request failed (${response.status})`);
  return response.json();
}

// The landmark from the package, at its ground height (the package carries it: no terrain is needed yet). A warm
// floodlight by night through one emissive value on its own material.
export function landmarkFromPackage(pkg, project) {
  const ground = pkg.landmark.ground_m ?? 0;
  const mesh = assembleLandmark(pkg.landmark.architecture, project, () => ground);
  mesh.name = `Intro landmark ${pkg.shot}`;
  const materials = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).map(m => { const c = m.clone(); c.emissive = new THREE.Color(0, 0, 0); return c; });
  mesh.material = Array.isArray(mesh.material) ? materials : materials[0];
  mesh.userData.setNight = night => { for (const m of materials) m.emissive.setRGB(0.55 * night, 0.42 * night, 0.26 * night); };
  return mesh;
}

// Prepared before the viewer exists: the choice and the package request (the first request the sequence makes).
export function prepareIntro({data, baseUrl, params, project, builder = null}) {
  const opening = data.experience?.opening;
  let storage = null;
  try { storage = globalThis.localStorage ?? null; } catch { storage = null; }
  const reducedMotion = Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  const choice = chooseIntro(opening, {params, storage, reducedMotion});
  if (!choice) return null;
  const started = performance.now();
  const pkg = choice.form === 'full' && choice.shot.package?.file
    ? fetchPackage(new URL(baseUrl, location.href), choice.shot.package.file).then(p => { performance.mark?.('intro-package'); return p; })
    : Promise.resolve(null);
  const state = {opening, choice, form: choice.form, shot: choice.shot, pkg, landmark: null, started,
    packageMs: null, mode: params.get('intro') === '2' ? 'ripple' : 'scan',
    title: ['1', '2', '3'].includes(params.get('introTitle')) ? params.get('introTitle') : params.get('intro') === '2' ? '3' : '1'};
  // The title's face, asked for now so the letters are there when they arrive (self-hosted, about 20 KB each).
  if (choice.form === 'full') {
    const face = {1: ["800 100px 'Big Shoulders Display'", "500 30px 'Big Shoulders Display'"], 2: ["300 100px 'Unbounded'", "700 20px 'Unbounded'"], 3: ["800 100px 'Syne'"]}[state.title];
    for (const f of face) document.fonts?.load(f).catch(() => {});
  }
  // A tap, click, key or wheel before the viewer has started is remembered: the sequence then skips on its first frame.
  const early = event => { if (event?.type !== 'keydown' || !['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) state.skipRequested = true; };
  state.removeEarly = () => { for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) window.removeEventListener(type, early, {capture: true}); };
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(type, early, {capture: true, passive: true});
  document.body.classList.add('intro-running');
  state.hold = params.get('introHold') === '1';  // debug: stop before the wave (title stills only)
  pkg.then(async p => {
    state.packageMs = performance.now() - started;
    if (!p) return;
    if (p.tile && builder) {
      // Version 2: a cut of the landmark's own tile (landmark, hill, slopes, trees), built by the tile builder in its
      // worker exactly as the game draws that tile; only the assembly runs on the main thread, in slices.
      const result = await builder.build(p.tile, {});
      state.landmarkResult = result;
      state.landmark = result.group;
      state.landmark.name = `Intro landmark ${p.shot}`;
      // Lit for the hour: by night a warm floodlight on the landmark's own buildings (their materials cloned for
      // this one group, so no tile changes), nothing by day.
      const lit = [];
      for (const mesh of result.buildingBatches ?? []) {
        const list = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).map(m => {
          const c = m.clone(); if (c.emissive) lit.push(c); return c;
        });
        mesh.material = Array.isArray(mesh.material) ? list : list[0];
      }
      // A uniform emissive read as a flat cut-out at night (no shading under the dark sky); the documented
      // illumination of the tower is on cli/night-look, so the package group stays unlit here.
      state.landmark.userData.setNight = () => {};
      state.builtMs = performance.now() - started;
      performance.mark?.('intro-landmark-built');
      state.onLandmark?.(state.landmark);
    } else if (p.landmark.architecture) state.landmark = landmarkFromPackage(p, project);
  }).catch(error => console.warn('Opening package unavailable:', error));
  return state;
}

// The shot's camera in scene coordinates: {position, target} (THREE.Vector3). The harness gives heights above sea
// level; scene y is metres above the terrain datum (the manifest's terrain.datum_m).
// A portrait viewport (aspect below 1) takes the shot's portrait camera when the harness stored one.
export function shotCamera(shot, project, datum = 0, aspect = 1.6, closeup = false) {
  const cam = closeup && shot.closeup ? (aspect < 1 && shot.closeup_portrait ? shot.closeup_portrait : shot.closeup)
    : aspect < 1 && shot.camera_portrait ? shot.camera_portrait : shot.camera;
  const [ex, ez] = project(cam.eye), [lx, lz] = project(cam.look_at);
  return {position: new THREE.Vector3(ex, cam.eye_m - datum, ez), target: new THREE.Vector3(lx, cam.look_at_m - datum, lz)};
}

function titleElement(state, greeting) {
  const root = document.createElement('div');
  root.className = `intro-title intro-t${state.title}`;
  root.setAttribute('aria-hidden', 'true');
  const title = document.createElement('div');
  title.className = 'intro-name';
  if (state.title !== '3') {
    [...(state.opening.title ?? '')].forEach((c, i) => {
      const span = document.createElement('span');
      span.textContent = c;
      span.style.setProperty('--i', i);
      title.append(span);
    });
  }
  const hello = document.createElement('div');
  hello.className = 'intro-greeting';
  hello.textContent = greeting;
  root.append(state.title === '2' ? hello : title, state.title === '2' ? title : hello);
  return root;
}

// Treatment 3: the letters stand in the scene behind the landmark (a plane facing the camera, depth-tested, so the
// tower stands in front of them). One canvas texture, one material, made once.
function sceneTitle(text, font, camera, landmarkAt, groundY, farFactor = 1.25, night = 1) {
  const canvas = document.createElement('canvas');
  canvas.width = 2048; canvas.height = 420;
  const g = canvas.getContext('2d');
  g.font = `800 330px ${font}`;
  g.textAlign = 'center'; g.textBaseline = 'alphabetic';
  // By day the name is a deep slate with a soft, wide glyph shadow, so it carries against a pale sky; at night it is
  // the warm white. No outline and no backing.
  const day = night < 0.5;
  g.fillStyle = day ? 'rgba(38, 46, 60, 0.92)' : '#f6f3ec';
  g.shadowColor = day ? 'rgba(20, 26, 36, 0.38)' : 'rgba(0, 0, 0, 0.55)';
  g.shadowBlur = day ? 26 : 18;
  if ('letterSpacing' in g) g.letterSpacing = '24px';
  // Shrink to the canvas so no letter is cut.
  const w = g.measureText(text.toUpperCase()).width;
  if (w > 1960) g.font = `800 ${Math.floor(330 * 1960 / w)}px ${font}`;
  g.fillText(text.toUpperCase(), 1024, 390);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.MeshBasicMaterial({map: texture, transparent: true, depthWrite: false, fog: false, opacity: 0, toneMapped: false});
  // Far behind the landmark (2.2 x its distance), as wide as 78 % of the frame there (from the horizontal field of
  // view, so it fits portrait phones too), its foot on the line through the landmark's ground: the letters stand on
  // the horizon behind the hill and the hill cuts their foot.
  const view = landmarkAt.clone().sub(camera.position).setY(0);
  const distance = view.length();
  const far = distance * farFactor;  // just behind the landmark (1.25: the scan shots look down across it)
  const hfov = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * camera.aspect);
  const width = 2 * far * Math.tan(hfov / 2) * 0.78;
  const height = width * canvas.height / canvas.width;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
  // The word's middle on the line through the landmark at `groundY` (the caller passes 110 % of the tower's height):
  // the tower crosses the letters, and the hill, lower in the frame, does not.
  const middle = camera.position.y + (groundY - camera.position.y) * (far / distance);
  mesh.position.copy(camera.position).add(view.normalize().multiplyScalar(far));
  mesh.position.y = middle;
  mesh.rotation.set(0, Math.atan2(camera.position.x - mesh.position.x, camera.position.z - mesh.position.z), 0);
  mesh.renderOrder = 2;
  mesh.name = 'Intro title (in scene)';
  return mesh;
}

// Starts the sequence in the viewer. Returns {frame(now), active(), skip(), stats()}; frame runs every rendered frame
// after the tiles and massing have been updated and before the draw.
export function startIntro(state, {scene, camera, controls, streaming, getMassing, homePose: gameHome, hour, night, render, project, elevation, datum = 0}) {
  const manager = streaming.manager;
  // The shot's home view: the game's, or the shot's own when the game's is beyond the harness's pull-out limit.
  const own = state.form === 'full' ? state.shot.pull_out?.home : null;
  const homePose = () => {
    if (!own) return gameHome();
    const [x, z] = project([own.lon, own.lat]);
    return {target: {x, y: elevation(x, z), z}, distance: own.distance_m, azimuth: -own.heading_deg * Math.PI / 180, polar: own.tilt_deg * Math.PI / 180};
  };
  // The tile loader is served the home view only, from this proxy camera, while the sequence runs: what the opening
  // camera sees beyond it is massing and ghosts, so tile memory and draw cost stay those of today's start.
  const proxy = new THREE.PerspectiveCamera(camera.fov, camera.aspect, 1, 1e5);
  const proxyTarget = new THREE.Vector3();
  function streamView() {
    if (done) return null;
    const pose = homePose();
    proxyTarget.set(pose.target.x, pose.target.y, pose.target.z);
    proxy.fov = camera.fov; proxy.aspect = camera.aspect;
    proxy.position.setFromSphericalCoords(pose.distance, pose.polar, pose.azimuth).add(proxyTarget);
    proxy.lookAt(proxyTarget);
    proxy.userData.viewportHeight = camera.userData.viewportHeight;
    proxy.updateProjectionMatrix();
    proxy.updateMatrixWorld();
    return {camera: proxy, target: proxyTarget, distance: pose.distance, polar: pose.polar};
  }
  const t0 = performance.now();
  const full = state.form === 'full';
  let phase = full ? 'A' : 'short', done = false, waveStart = null, pullStart = null, landedAt = null, fadeStart = null, playableAt = null;
  let landmark = null, titleNode = null, inScene = null, hidden = new Set(), admit = null, rect = null, intro = null;
  const marks = {start: t0};
  const origin = new THREE.Vector2();
  const ripple = state.mode === 'ripple';
  const shot = full ? shotCamera(state.shot, project, datum, camera.aspect, ripple) : null;
  // The shot is held exactly: no auto-tilt for the distance, no re-grounding of the pivot, no roof collision, until
  // the pull-out (the game view's own settings, main.js, come back then).
  const freeRig = () => controls.configure?.({autoTilt: true, reground: true, collide: true});
  if (full) {
    controls.configure?.({autoTilt: false, reground: false, collide: false});
    controls.moveTo(shot.position, shot.target, {instant: true});
    origin.set(shot.target.x, shot.target.z);
  } else {
    const home = homePose();
    origin.set(home.target.x, home.target.z);
  }
  // The base's flat backdrop buildings stay hidden for the whole sequence (the base may build them later).
  let backdrop = null;
  const hideBackdrop = () => { backdrop ??= scene.getObjectByName('Base building backdrop'); if (backdrop) backdrop.visible = false; };
  hideBackdrop();
  const greeting = greetingFor(state.opening.greetings, hour());
  const sweepAxis = new THREE.Vector3(), probe = new THREE.Vector3();
  const landmarkAt = () => {
    if (!state.shot.landmark) return shot.target;
    const [x, z] = project([state.shot.landmark.lon, state.shot.landmark.lat]);
    return new THREE.Vector3(x, shot.target.y, z);
  };

  function attach() {
    if (!landmark && state.landmark) {
      landmark = state.landmark;
      if (landmark.parent) landmark.parent.remove(landmark);
      scene.add(landmark);
      landmark.updateMatrixWorld(true);
      marks.landmark = performance.now();
      if (!state.firstFrameMarked) { state.firstFrameMarked = true; performance.mark('intro-first-frame'); }
    }
    const m = getMassing();
    if (!intro && m?.intro) {
      intro = m.intro;
      rect = intro.leafRect;
      admit = new Uint8Array(rect[2] * rect[3]);
      intro.uniforms.massGhostWait.value = 1;
      intro.uniforms.massPulse.value = 1;
      intro.uniforms.massIntroOrigin.value.copy(origin);
      // No ghost or shell of the landmark's own m1 house around the package's landmark.
      intro.uniforms.massIntroClear.value = full ? T.clearRadius : 0;
      intro.uniforms.massIntroRadius.value = 0;
      intro.uniforms.massSweep.value.set(1, 0, -1e6, full ? 1 : 0);
      if (ripple) setupRipple();
      else intro.setGate({admit, awaitAll: true});
      // The ghost city reaches 3 km from the opening camera: beyond it the base ground and the haze, so the sequence
      // costs no more than today's start on the larger profiles either.
      if (full) intro.setRadius(ripple ? R.radius : T.massingRadius);
      if (full && state.shot.package) state.pkg.then(p => p && intro?.prefer([...(p.massing.m1 ?? []), ...(p.massing.m2 ?? [])]));
      if (full) {
        // The sweep runs across the frame: along the camera's right on the ground.
        sweepAxis.set(1, 0, 0).applyQuaternion(camera.quaternion).setY(0).normalize();
        intro.uniforms.massSweep.value.x = sweepAxis.x;
        intro.uniforms.massSweep.value.y = sweepAxis.z;
      }
    }
  }

  // A leaf is admitted when the wave has passed its centre; a tile's buildings are shown when every leaf of it is.
  function leafDistance(column, row) {
    const x = (column + 0.5) * intro.leafSize - intro.cx, z = (row + 0.5) * intro.leafSize - intro.cz;
    return Math.hypot(x - origin.x, z - origin.y);
  }
  function updateWave(radius) {
    const [x0, z0, w, h] = rect;
    let changed = false;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const k = j * w + i;
      if (admit[k]) continue;
      if (leafDistance(x0 + i, z0 + j) <= radius) { admit[k] = 1; changed = true; }
    }
    if (changed) intro.setGate({admit, awaitAll: phase !== 'hold-end'});
  }
  function revealed(record) {
    const leaves = record.entry.parent ? record.entry.leaves ?? [] : [record.entry];
    for (const leaf of leaves) {
      const i = (leaf.column ?? 0) - rect[0], j = (leaf.row ?? 0) - rect[1];
      if (i >= 0 && j >= 0 && i < rect[2] && j < rect[3] && !admit[j * rect[2] + i]) return false;
    }
    return true;
  }
  function gateBuildings(all) {
    for (const record of manager.records.values()) {
      const result = record.result;
      if (!result?.buildingBatches || record.state !== 'built') continue;
      const show = all || Boolean(admit && revealed(record));
      // Held back from drawing until the wave reaches the tile: its buildings, trees and street furniture (loaded,
      // not drawn), so the low opening camera, which sees every home-view tile at once, draws no more than today's
      // start. The tile's ground stays, so the base layer shows no hole. Enforced every frame: the viewer sets
      // building and tree visibility again when a tile is added.
      if (!show) {
        for (const mesh of result.buildingBatches) if (mesh.visible) mesh.visible = false;
        if (result.vegetation?.visible) result.vegetation.visible = false;
        if (result.streetSpace?.visible) result.streetSpace.visible = false;
        hidden.add(record);
        continue;
      }
      if (!hidden.has(record)) continue;
      for (const mesh of result.buildingBatches) mesh.visible = true;
      if (result.vegetation) result.vegetation.visible = true;
      if (result.streetSpace) result.streetSpace.visible = true;
      hidden.delete(record);
    }
    // The package's landmark gives way to its own tile as soon as that tile is displayed: the tile's leaves are
    // admitted at once (the wave starts there) and its buildings shown, so the landmark never doubles or vanishes.
    if (landmark && admit && state.shot && !all) {
      const [lx, lz] = project(state.shot.landmark ? [state.shot.landmark.lon, state.shot.landmark.lat] : state.shot.camera.look_at);
      const column = Math.floor((lx + intro.cx) / intro.leafSize), row = Math.floor((lz + intro.cz) / intro.leafSize);
      const record = displayedOver(column, row);
      if (record) {
        for (const leaf of record.entry.parent ? record.entry.leaves ?? [] : [record.entry]) {
          const i = (leaf.column ?? 0) - rect[0], j = (leaf.row ?? 0) - rect[1];
          if (i >= 0 && j >= 0 && i < rect[2] && j < rect[3]) admit[j * rect[2] + i] = 1;
        }
        intro.setGate({admit, awaitAll: true});
        for (const mesh of record.result.buildingBatches ?? []) mesh.visible = true;
        if (record.result.vegetation) record.result.vegetation.visible = true;
        if (record.result.streetSpace) record.result.streetSpace.visible = true;
        hidden.delete(record);
        dropLandmark();
      }
    } else if (all) dropLandmark();
  }
  function displayedOver(column, row) {
    for (const record of manager.records.values()) {
      if (record.state !== 'built' || !record.displayed || record.fadingOn) continue;
      const e = record.entry;
      if (!e.parent) { if (e.column === column && e.row === row) return record; continue; }
      for (const l of e.leaves ?? []) if (l.column === column && l.row === row) return record;
    }
    return null;
  }
  function leafShown(column, row) {
    for (const record of manager.records.values()) {
      if (record.state !== 'built' || !record.displayed || hidden.has(record)) continue;
      const e = record.entry;
      if (!e.parent) { if (e.column === column && e.row === row) return true; continue; }
      for (const l of e.leaves ?? []) if (l.column === column && l.row === row) return true;
    }
    return false;
  }
  function dropLandmark() {
    if (!landmark) return;
    scene.remove(landmark);
    if (state.landmarkResult) state.landmarkResult.dispose?.(); else landmark.geometry?.dispose();
    landmark = null;
    state.landmark = null;
    state.landmarkResult = null;
    marks.landmarkHandedOver = performance.now();
  }
  let titleShown = false;
  function showTitle() {
    if (titleShown || !full) return;
    titleShown = true;
    titleNode = titleElement(state, greeting);
    titleNode.classList.toggle('intro-day', night() < 0.5);
    document.body.append(titleNode);
    if (state.title === '3') document.fonts?.load("800 330px 'Syne'").then(() => {
      if (!titleNode || done) return;
      // The ripple's close-up has sky behind the landmark: the word stands well behind it, its middle at 70 % of
      // the tower's height, so the tower crosses it against the sky.
      inScene = ripple
        ? sceneTitle(state.opening.title ?? '', "'Syne', sans-serif", camera, landmarkAt(), state.shot.landmark.ground_m + 0.7 * state.shot.landmark.height_m - datum, 2.4, night())
        : sceneTitle(state.opening.title ?? '', "'Syne', sans-serif", camera, landmarkAt(), state.shot.landmark ? state.shot.landmark.ground_m + 1.1 * state.shot.landmark.height_m - datum : shot.target.y);
      scene.add(inScene);
    });
    requestAnimationFrame(() => titleNode?.classList.add('in'));
    marks.title = performance.now();
  }
  function hideTitle(now = false) {
    if (!titleNode) return;
    const node = titleNode, plane = inScene;
    titleNode = null; inScene = null;
    if (now) { node.remove(); if (plane) { scene.remove(plane); plane.material.map.dispose(); plane.material.dispose(); plane.geometry.dispose(); } return; }
    node.classList.add('out');
    setTimeout(() => node.remove(), 900);
    if (plane) {
      const fadeFrom = performance.now();
      const fade = () => { const u = (performance.now() - fadeFrom) / 800; plane.material.opacity = Math.max(0, 0.9 * (1 - u)); render();
        if (u < 1) requestAnimationFrame(fade); else { scene.remove(plane); plane.material.map.dispose(); plane.material.dispose(); plane.geometry.dispose(); } };
      fade();
    }
  }
  function finish() {
    if (done) return;
    done = true;
    phase = 'done';
    hideTitle();
    gateBuildings(true);
    hidden.clear();
    dropLandmark();
    if (intro) {
      intro.setGate(null);
      intro.prefer(null);
      intro.setRadius(null);
      Object.assign(intro.uniforms.massGhostWait, {value: 0});
      intro.uniforms.massPulse.value = 0;
      intro.uniforms.massSweep.value.w = 0;
      intro.uniforms.massIntroRadius.value = 1e9;
      intro.uniforms.massIntroClear.value = 0;
      intro.uniforms.massRipple2.value.w = 0;
    }
    restoreGround();
    for (const record of manager.records.values()) if (record.result?.group && record.displayed) record.result.group.visible = true;
    if (backdrop) backdrop.visible = true;
    if (full) freeRig();
    removeEventListeners();
    document.body.classList.remove('intro-running');
    marks.end = performance.now();
    render();
  }

  // Skip: any tap, click, key or wheel. Captured before the controls see it.
  const skip = event => {
    if (done) return;
    if (event?.type === 'keydown' && ['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
    marks.skipped = performance.now();
    if (full) freeRig();
    controls.flyTo(homePose(), {instant: true});
    if (intro) {
      admit?.fill(1);
      intro.setGate(null);
    }
    hideTitle(true);
    finish();
  };
  state.removeEarly?.();
  const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
  for (const type of events) window.addEventListener(type, skip, {capture: true, passive: true});
  function removeEventListeners() { for (const type of events) window.removeEventListener(type, skip, {capture: true}); }
  state.choice.remember();

  function frame() {
    if (done) return;
    if (state.skipRequested) { state.skipRequested = false; skip(); return; }
    const now = performance.now();
    const t = (now - t0) / 1000;
    attach();
    hideBackdrop();
    // Without the massing intro handles (massing failed or is still missing after 8 s) nothing may stay hidden.
    if (!intro && t > 8) { finish(); return; }
    if (landmark) landmark.userData.setNight?.(night());
    if (intro) intro.uniforms.massSky.value.copy(scene.background);
    if (inScene && titleNode) inScene.material.opacity = Math.min(0.9, inScene.material.opacity + 0.012);
    if (!intro) { gateBuildings(false); return; }
    if (ripple) { rippleFrame(now, t); return; }
    const u = intro.uniforms;
    if (full) {
      if (t >= T.sweepStart && t < T.sweepEnd + 0.5) {
        const k = THREE.MathUtils.clamp((t - T.sweepStart) / (T.sweepEnd - T.sweepStart), 0, 1);
        u.massSweep.value.z = -1600 + 3200 * (k * k * (3 - 2 * k));
        if (waveStart === null) phase = 'B';
      } else if (t >= T.sweepEnd + 0.5) u.massSweep.value.w = 0;
      if (t >= T.title) showTitle();
      // Playable: the game's own milestone (perf.js playable(): the home view's near tiles are shown).
      if (playableAt === null && performance.getEntriesByName?.('playable').length) { playableAt = now; marks.homePlayable = now; }
      if (t >= T.waveMin && !state.hold) {
        if (waveStart === null) { waveStart = now; phase = 'D'; marks.wave = now; }
        const radius = (now - waveStart) / 1000 * T.waveSpeed;
        u.massIntroRadius.value = radius;
        updateWave(radius);
        if ((now - waveStart) / 1000 > T.titleOut) hideTitle();
        // Pull out once the home view is playable and the wave has run, or when holding has lasted holdMax.
        const ran = (now - waveStart) / 1000 > T.pullAfter;
        if (pullStart === null && ran && (playableAt !== null || t > T.holdMax)) {
          pullStart = now; phase = 'E'; marks.pull = now;
          freeRig();
          controls.flyTo(homePose(), {duration: T.pullSeconds}).then(landed => { if (landed) { landedAt = performance.now(); marks.landed = landedAt; } });
        }
      }
    } else {
      // Short form: the pulse breathes once and the wave sweeps everything in view at once.
      if (waveStart === null) { waveStart = now; marks.wave = now; }
      const radius = 400 + (now - waveStart) / 1000 * 6000;
      u.massIntroRadius.value = radius;
      updateWave(radius);
      if (t > T.shortSeconds && landedAt === null) landedAt = now;
    }
    // A pull-out the rig stopped short (a roof in the way, docs: camera-rig.js) still hands over when its time is up.
    if (pullStart !== null && landedAt === null && (now - pullStart) / 1000 > T.pullSeconds + 0.6) { landedAt = now; marks.landed = now; }
    gateBuildings(false);
    // After landing: ghosts hold while their tiles come, then turn into the simple houses.
    // After landing: ghosts hold while the view's tiles come, but the whole sequence ends within T.after seconds of
    // the home view becoming playable; then they turn into the simple houses.
    if (landedAt !== null && fadeStart === null) {
      const deadline = (playableAt ?? landedAt) + (T.after - GHOST_FADE_S) * 1000;
      if (!full || allViewShown() || now > deadline) { fadeStart = now; phase = 'fade'; intro.setGate({admit: admit.fill(1), awaitAll: false}); }
    }
    if (fadeStart !== null) {
      const k = (now - fadeStart) / 1000 / (full ? GHOST_FADE_S : T.shortFade);
      u.massGhostWait.value = Math.max(0.001, 1 - k);
      if (k >= 1) finish();
    }
  }
  // ---------------------------------------------------------------------------------------------- the ripple (?intro=2)
  // One ring from the landmark's base as the camera pulls back: ahead of it nothing (plain ground of the hour, no
  // buildings); behind it a building is a ghost for R.ghost seconds, condenses for R.condense, then is solid (the
  // detailed tile when ready, else the massing house). The ring's clock tau runs at full speed while the massing
  // ahead of it is loaded and eases to R.slow when the ring reaches what has not arrived.
  const R = full
    ? {duration: 3.4, radius: 4000, exponent: 1.25, ghost: 0.6, condense: 0.4, stagger: 0.12, hold: 1.0, pull: 3.6, slow: 0.25,
      frontSeconds: 0.09, faintSeconds: 0.32}
    : {duration: 1.0, radius: 3000, exponent: 1.2, ghost: 0.15, condense: 0.2, stagger: 0.06, hold: 0, pull: 0, slow: 0.5,
      frontSeconds: 0.06, faintSeconds: 0.2};
  const slowDown = Number(new URLSearchParams(location.search).get('introSlow')) || 1;  // debug: slowed recordings
  for (const k of ['duration', 'ghost', 'condense', 'stagger', 'hold', 'pull']) R[k] *= slowDown;
  let tau = 0, lastNow = null, ringStart = null, admitTexture = null, groundMesh = null, groundOriginal = null, playableR = null;
  function setupRipple() {
    const u = intro.uniforms;
    u.massGhostWait.value = 0;
    u.massPulse.value = 0;
    u.massSweep.value.w = 0;
    u.massIntroRadius.value = 0;
    u.massRipple.value.set(0, R.duration, R.radius, 1 / R.exponent);
    u.massRipple2.value.set(R.ghost, R.condense, R.stagger, 1);
    intro.setGate({admit, awaitAll: false});
    admitTexture = new THREE.DataTexture(admit, rect[2], rect[3], THREE.RedFormat, THREE.UnsignedByteType);
    admitTexture.minFilter = admitTexture.magFilter = THREE.NearestFilter;
    admitTexture.needsUpdate = true;
    u.massAdmit = {value: admitTexture};
    plainGround();
  }
  // The base terrain wears a clone of its material for the sequence: ahead of the ring a plain surface in the tone
  // of the hour (the sky's colour by day, deep blue at night) with the water kept darker so the river reads; the
  // ring's front on the ground; behind the ring the real ground. Its mask still gives way to tiles, but only to
  // tiles the ring has admitted (the others are not drawn yet). The base layer's own material is put back at the end.
  function plainGround() {
    if (globalThis.__introProf?.has('ground')) return;
    groundMesh = scene.getObjectByName('Base terrain');
    if (!groundMesh || groundOriginal) return;
    groundOriginal = groundMesh.material;
    const clone = groundOriginal.clone();
    const previous = groundOriginal.onBeforeCompile;
    const u = intro.uniforms;
    clone.onBeforeCompile = (shader, renderer) => {
      previous?.call(groundOriginal, shader, renderer);
      Object.assign(shader.uniforms, {massIntroOrigin: u.massIntroOrigin, massIntroRadius: u.massIntroRadius, massSky: u.massSky,
        massNight: u.massNight, massBandColour: u.massBandColour, massAdmit: u.massAdmit, massLeafRect: u.massLeafRect,
        massFrame: u.massFrame, massLeaf: u.massLeaf, massRingWidth: u.massRingWidth});
      const head = 'uniform vec2 massIntroOrigin;\nuniform float massIntroRadius;\nuniform vec3 massSky;\nuniform float massNight;\n'
        + 'uniform vec3 massBandColour;\nuniform sampler2D massAdmit;\nuniform vec4 massLeafRect;\nuniform vec2 massFrame;\nuniform float massLeaf;\n'
        + 'uniform vec2 massRingWidth;\nvarying vec3 vRippleWorld;\n';
      shader.vertexShader = head + shader.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
        vRippleWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
      shader.fragmentShader = head + `
        bool rippleAdmitted(vec3 w) {
          ivec2 t = ivec2(floor((w.xz + massFrame) / massLeaf)) - ivec2(massLeafRect.xy);
          if (t.x < 0 || t.y < 0 || t.x >= int(massLeafRect.z) || t.y >= int(massLeafRect.w)) return false;
          return texelFetch(massAdmit, t, 0).r > 0.5;
        }
        ` + shader.fragmentShader
        .replace('if (texture2D(baseMask, vMapUv).r > 0.5) discard;', 'if (texture2D(baseMask, vMapUv).r > 0.5 && rippleAdmitted(vRippleWorld)) discard;')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          {
            float rd = length(vRippleWorld.xz - massIntroOrigin) - massIntroRadius;
            if (rd > 0.0) {
              float water = smoothstep(0.01, 0.06, diffuseColor.b - max(diffuseColor.r, diffuseColor.g));
              vec3 tone = mix(massSky * 0.62, vec3(0.035, 0.055, 0.12), massNight);
              diffuseColor.rgb = mix(tone, tone * 0.55, water);
            }
            float rw = massRingWidth.x;
            float ring = exp(-pow(rd / rw, 2.0)) + 0.28 * exp(-pow((rd + massRingWidth.y) / (1.4 * rw), 2.0));
            totalEmissiveRadiance += massBandColour * mix(2.4, 1.1, massNight) * ring * step(1.0, massIntroRadius) * step(massIntroRadius, 1e8);
          }`);
    };
    clone.customProgramCacheKey = () => (groundOriginal.customProgramCacheKey?.() ?? '') + '|ripple-ground-v2';
    groundMesh.material = clone;
  }
  function restoreGround() {
    if (groundMesh && groundOriginal) { groundMesh.material.dispose(); groundMesh.material = groundOriginal; }
    groundOriginal = null;
  }
  const tauAt = d => R.duration * Math.pow(Math.min(d / R.radius, 4), 1 / R.exponent);  // the ring is at Rmax * (tau / T)^exponent
  function rippleFrame(now, t) {
    const u = intro.uniforms;
    if (!groundOriginal) plainGround();
    if (full) {
      if (t >= 0.15) showTitle();
      if (playableAt === null && performance.getEntriesByName?.('playable').length) { playableAt = now; marks.homePlayable = now; }
      const ready = Boolean(landmark) || t > 2.5;
      if (pullStart === null && ready && marks.title && (now - marks.title) / 1000 >= R.hold && !state.hold) {
        pullStart = now; ringStart = now; phase = 'pull'; marks.pull = now;
        freeRig();
        controls.flyTo(homePose(), {duration: R.pull}).then(landed => { if (landed) { landedAt = performance.now(); marks.landed = landedAt; } });
      }
      if (pullStart !== null && (now - pullStart) / 1000 > R.pull + 0.6 && landedAt === null) { landedAt = now; marks.landed = now; }
      if (pullStart !== null && (now - pullStart) / 1000 > 0.8) hideTitle();
    } else if (ringStart === null) { ringStart = now; marks.wave = now; }
    if (ringStart !== null) {
      // The ring's clock: full speed while the massing ahead is loaded, eased at the edge of what has arrived, and
      // hurried when the sequence would end later than T.after seconds after the home view is playable.
      const dt = lastNow === null ? 0 : (now - lastNow) / 1000;
      const radiusNow = R.radius * Math.pow(Math.min(tau / R.duration, 1), R.exponent);
      const ahead = intro.readyRadius(origin.x, origin.y);
      let rate = radiusNow + 40 < ahead ? 1 : R.slow;
      // Hurried only as much as needed to end by T.after seconds (slowed with ?introSlow) after the home view is playable.
      if (playableAt !== null) {
        const remaining = R.duration + R.ghost + R.condense + R.stagger - tau;
        const left = (playableAt + T.after * slowDown * 1000 - now) / 1000 - 0.2;
        if (remaining > 0 && remaining > left) rate = Math.max(rate, left > 0.05 ? remaining / left : 8);
      }
      tau = Math.min(tau + dt * rate, R.duration + R.ghost + R.condense + R.stagger + 0.05);
      const radius = R.radius * Math.pow(Math.min(tau / R.duration, 1), R.exponent);
      u.massRipple.value.x = tau;
      // Widths in time, not metres: the front is as wide as the ring travels in frontSeconds (at least 8 m), the faint
      // ring trails by faintSeconds, so the fast outer ring is as readable as the slow inner one.
      const speed = R.radius * R.exponent / R.duration * Math.pow(Math.max(tau, 0.02) / R.duration, R.exponent - 1) * rate;
      u.massRingWidth.value.set(Math.min(220, Math.max(8, speed * R.frontSeconds)), Math.min(900, Math.max(30, speed * R.faintSeconds)));
      marks.ringSpeed = Math.round(speed);
      u.massIntroRadius.value = tau >= R.duration ? 1e9 : radius;
      if (phase !== 'pull' && full) phase = 'ring';
      // Leaves whose farthest corner the ring passed G + C seconds ago are solid: their tiles may be drawn.
      const [x0, z0, w, h] = rect;
      let changed = false;
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const k = j * w + i;
        if (admit[k]) continue;
        const cx = (x0 + i) * intro.leafSize - intro.cx, cz = (z0 + j) * intro.leafSize - intro.cz;
        const far = Math.hypot(Math.max(Math.abs(cx - origin.x), Math.abs(cx + intro.leafSize - origin.x)),
          Math.max(Math.abs(cz - origin.y), Math.abs(cz + intro.leafSize - origin.y)));
        if (tau - tauAt(far) >= R.ghost + R.condense + R.stagger) { admit[k] = 1; changed = true; }
      }
      if (changed) { intro.setGate({admit, awaitAll: false}); if (admitTexture) admitTexture.needsUpdate = true; }
      marks.ringRadius = radius;
    }
    lastNow = now;
    gateTiles();
    const done_ = tau >= R.duration + R.ghost + R.condense + R.stagger;
    if (done_ && (!full || landedAt !== null)) { marks.ringEnd ??= now; finish(); }
  }
  // Tiles the ring has not admitted are not drawn at all (their ground too: the base clone draws there instead).
  function gateTiles() {
    if (globalThis.__introProf?.has('gate')) return;
    for (const record of manager.records.values()) {
      const group = record.result?.group;
      if (!group || record.state !== 'built' || !record.displayed) continue;
      const show = Boolean(admit && revealed(record));
      if (group.visible !== show) group.visible = show;
      if (!show) hidden.add(record); else hidden.delete(record);
    }
    if (landmark && admit && state.shot) {
      const [lx, lz] = project([state.shot.landmark.lon, state.shot.landmark.lat]);
      const column = Math.floor((lx + intro.cx) / intro.leafSize), row = Math.floor((lz + intro.cz) / intro.leafSize);
      const k = (row - rect[1]) * rect[2] + (column - rect[0]);
      if (admit[k] && displayedOver(column, row)) dropLandmark();
    }
  }

  function nearShown(metres) {
    for (const record of manager.records.values()) {
      if (!record.wanted || record.entry.parent) continue;
      if (record.box.distanceToPoint(probe.set(origin.x, record.box.min.y, origin.y)) > metres) continue;
      if (record.state !== 'built' || !record.displayed || hidden.has(record)) return false;
    }
    return true;
  }
  function allViewShown() {
    for (const record of manager.records.values()) if (record.wanted && (record.state !== 'built' || !record.displayed)) return false;
    return true;
  }
  return {
    frame, skip, active: () => !done, streamView,
    stats: () => ({form: state.form, shot: state.shot?.id, phase, title: state.title, packageMs: state.packageMs, builtMs: state.builtMs ?? null,
      marks: Object.fromEntries(Object.entries(marks).map(([k, v]) => [k, Math.round(v)])), hidden: hidden.size,
      radius: intro ? Math.round(intro.uniforms.massIntroRadius.value) : null}),
  };
}
