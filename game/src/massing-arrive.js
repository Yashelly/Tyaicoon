// How a building arrives (docs/evidence/massing-draw/REPORT.md, "Arrival look"). Behind ?arrive=a|b|c with ?massing=1;
// without it nothing here runs and massing draws as before.
//
// The moment a detailed tile starts to show over a massing m1 house, the house leaves the opaque m1 pass and is drawn
// once more, by an overlay mesh that shares the chunk's geometry, as a skin over the detailed building:
//   a  Quiet        the house in its own colours fades out over 0.4 s; the detailed building is there underneath.
//   b  Materialise  a soft band of light runs up each house from its foot to its roof; below the band the detailed
//                   building shows, above it the house still stands; a faint afterglow settles under the band.
//   c  Ghost        while its leaf is wanted by the tiles and not drawn yet, a house is a translucent cool silhouette
//                   with light on its edges and a slow drift inside; when the detail arrives it condenses into the
//                   building from the ground up, with a cool band. Far houses (no tile wanted) stay solid.
// Where massing has not arrived either, the base layer's flat backdrop buildings (the pale boxes) take the same
// look: tinted from the ground imagery for a and b, ghosts for c.
//
// Cost: one shared state texture over the leaves (RGBA float, 4 floats per 500 m leaf), one overlay material, and
// one overlay draw per m1 chunk that has a house arriving or waiting (bounded by the m1 chunks near the camera,
// never per building). The overlay reuses the chunk's buffers, so no geometry is added. The state texture changes
// only when the drawn or wanted leaves change; the animation runs from one time uniform.
//
// Flash cap: leaves start their arrival at most ARRIVE_PER_WINDOW per arrival duration (a queue, at most
// QUEUE_LIMIT_S late; a waiting house keeps standing over its detail), the start is spread over a quarter second
// across each leaf (a diagonal wave), and the band's light is scaled by 1 / sqrt(arrivals in progress / 2).
import * as THREE from 'three';

export const ARRIVE_VARIANTS = Object.freeze({
  a: {seconds: 0.4, spread: 0.2, band: false, ghost: false},
  b: {seconds: 0.75, spread: 0.25, band: true, ghost: false, bandColour: [1.0, 0.92, 0.76]},
  c: {seconds: 0.9, spread: 0.25, band: true, ghost: true, ghostIn: 0.6, bandColour: [0.6, 0.86, 1.0]},
  // The hybrid (?arrive=1, her choice 2026-12-10): a's waiting state (the house in its colours), then the end of c,
  // short. The house turns into a cool shell in the first 0.1 s and condenses from the ground up behind a cool band
  // by 0.5 s. Above the band the shell is opaque, so the detail never shows before the band reaches it.
  h: {seconds: 0.5, spread: 0.15, band: true, ghost: false, hybrid: true, ghostIn: 0.1, bandColour: [0.6, 0.86, 1.0]},
});
export const ARRIVE_PER_WINDOW = 4;
const QUEUE_LIMIT_S = 1.0;
const NONE = -1e4;
const GHOST_FRAME_MS = 66;  // drift alone redraws at most at 15 frames a second

export function arriveVariant(name) {
  if (name === '1' || name === 'hybrid') return 'h';
  return Object.hasOwn(ARRIVE_VARIANTS, name) ? name : null;
}

// The variant's timings, slowed by `slow` (debug ?arriveSlow=, for stills in the middle of an arrival only).
export function arriveSpec(variant, slow = 1) {
  const spec = ARRIVE_VARIANTS[variant], k = slow > 0 ? slow : 1;
  return {...spec, seconds: spec.seconds * k, spread: spec.spread * k, ...(spec.ghostIn ? {ghostIn: spec.ghostIn * k} : {})};
}

// Leaves present (a tile over them displayed, fading in included) and wanted but not present, into two Uint8Arrays
// over the leaf rectangle. Parents count for each of their leaves.
export function scanLeaves(records, rect, present, awaited) {
  present.fill(0); awaited.fill(0);
  const [x0, z0, w, h] = rect;
  const mark = (array, entry) => {
    if (entry.parent) {
      for (const leaf of entry.leaves ?? []) {
        const i = (leaf.column ?? 0) - x0, j = (leaf.row ?? 0) - z0;
        if (i >= 0 && j >= 0 && i < w && j < h) array[j * w + i] = 1;
      }
    } else {
      const i = (entry.column ?? 0) - x0, j = (entry.row ?? 0) - z0;
      if (i >= 0 && j >= 0 && i < w && j < h) array[j * w + i] = 1;
    }
  };
  for (const record of records) {
    if (record.state === 'built' && record.displayed) mark(present, record.entry);
    else if (record.wanted) mark(awaited, record.entry);
  }
  for (let k = 0; k < present.length; k++) if (present[k]) awaited[k] = 0;
}

// The arrival clock over the leaves. update() compares the scan with the last one and writes start times (seconds on
// the module clock) into the texture: r = arrival start (NONE when no tile is present), g = since when the leaf has
// been waiting (kept through its arrival, so c knows the house was a ghost), b = the leaf's arrival end.
export function createArrivalClock(rect, variant, slow = 1) {
  const spec = arriveSpec(variant, slow);
  const count = rect[2] * rect[3];
  const data = new Float32Array(4 * count).fill(NONE);
  const texture = new THREE.DataTexture(data, rect[2], rect[3], THREE.RGBAFormat, THREE.FloatType);
  texture.minFilter = texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  const present = new Uint8Array(count), awaited = new Uint8Array(count);
  const wasPresent = new Uint8Array(count), wasAwaited = new Uint8Array(count);
  // Arrivals in progress, as leaf indices in a fixed ring (no allocation per frame).
  const active = new Int32Array(count);
  let activeCount = 0, nextSlot = 0, lastEnd = 0, ghosts = 0, started = 0, queuedMax = 0;
  const gap = spec.seconds / ARRIVE_PER_WINDOW;
  // gate (the intro, intro.js): admit[k] = 0 holds leaf k back as waiting although a tile is present (the wave has
  // not reached it); awaitAll makes every leaf without a present tile wait (a ghost), wanted or not.
  function update(records, now, firstFrame, gate = null) {
    scanLeaves(records, rect, present, awaited);
    if (gate) {
      for (let k = 0; k < count; k++) {
        if (present[k] && gate.admit && !gate.admit[k]) { present[k] = 0; awaited[k] = 1; }
        if (gate.awaitAll && !present[k]) awaited[k] = 1;
      }
    }
    let changed = false;
    ghosts = 0;
    for (let k = 0; k < count; k++) {
      if (awaited[k]) ghosts++;
      if (present[k] === wasPresent[k] && awaited[k] === wasAwaited[k]) continue;
      changed = true;
      const o = 4 * k;
      if (present[k] && !wasPresent[k]) {
        // A tile appears over this leaf. On the first frame nothing animates (the opening view is not an arrival).
        const start = firstFrame ? now - spec.seconds - spec.spread : Math.max(now, Math.min(nextSlot, now + QUEUE_LIMIT_S));
        if (!firstFrame) { nextSlot = start + gap; queuedMax = Math.max(queuedMax, start - now); started++; }
        data[o] = start;
        data[o + 2] = start + spec.seconds + spec.spread;
        lastEnd = Math.max(lastEnd, data[o + 2]);
        if (activeCount < count) active[activeCount++] = k;
      } else if (!present[k] && wasPresent[k]) {
        data[o] = NONE; data[o + 2] = NONE;
      }
      if (awaited[k] && !wasAwaited[k]) data[o + 1] = firstFrame ? now - 10 : now;
      else if (!awaited[k] && !present[k]) data[o + 1] = NONE;
      wasPresent[k] = present[k]; wasAwaited[k] = awaited[k];
    }
    if (changed) texture.needsUpdate = true;
    return changed;
  }
  // Arrivals in progress now (for the light scale) and the end of the last one.
  function inProgress(now) {
    let n = 0, w = 0;
    for (let i = 0; i < activeCount; i++) {
      const k = active[i];
      if (data[4 * k + 2] > now) { active[w++] = k; if (data[4 * k] <= now) n++; }
    }
    activeCount = w;
    return n;
  }
  const leafState = k => ({start: data[4 * k], waiting: data[4 * k + 1], end: data[4 * k + 2]});
  return {texture, data, update, inProgress, leafState,
    get ghosts() { return ghosts; }, get lastEnd() { return lastEnd; }, get started() { return started; }, get queuedMax() { return queuedMax; },
    resetCounters() { started = 0; queuedMax = 0; },
    dispose() { texture.dispose(); }};
}

// The ghost (c): a cool translucent silhouette, light on the edges (facing away from the eye), a slow vertical drift
// inside. Deeper blue and thinner by day, so it does not read as a pale box; it glows at night. Its fill thins with
// distance (from 0.8 to 3 km) and the edges stay, so far ghosts do not wash the view out.
export const GHOST_GLSL = `
uniform vec3 massSky;
vec4 massGhost(vec3 n, vec3 viewPosition, vec3 w) {
  float fres = pow(1.0 - abs(dot(n, normalize(viewPosition))), 2.0);
  float drift = 0.5 + 0.5 * sin(w.y * 0.42 - massNow * 0.8 + 2.0 * sin(w.x * 0.061 + w.z * 0.047 + massNow * 0.23));
  float far = smoothstep(800.0, 3000.0, length(viewPosition));
  // By day: glass that takes the sky (the background colour), clearly not solid, with a bright edge where the face
  // turns away; the fill is almost nothing. At night: the cool glow.
  vec3 day = mix(massSky * 1.08, vec3(1.0), 0.55 * fres) + vec3(0.02, 0.04, 0.07) * drift;
  float dayA = (0.035 + 0.03 * drift) * (1.0 - 0.6 * far) + 0.42 * pow(fres, 1.6);
  vec3 night = vec3(0.36, 0.66, 1.0) * 2.6 * (0.8 + 0.3 * drift + 0.8 * fres);
  float nightA = (0.12 + 0.07 * drift) * (1.0 - 0.7 * far) + 0.55 * fres;
  return vec4(mix(day, night, massNight), clamp(mix(dayA, nightA, massNight), 0.0, 0.8));
}
`;

// The ripple (?intro=2, intro.js): one ring leaves the landmark; a building is a ghost for G seconds after the ring has
// passed it, then condenses for C seconds, then is solid. massRipple = (tau now, ring duration T, ring end radius
// Rmax, 1 / exponent): the ring stands at Rmax * (tau / T)^exponent (slow near the landmark, faster outwards), so it
// passes distance d at tau_d = T * (d / Rmax)^(1 / exponent). massRipple2 = (G, C, per-building stagger, on).
export const RIPPLE_GLSL = `
uniform vec4 massRipple;
uniform vec4 massRipple2;
float massRippleAge(vec3 w, vec2 origin, vec2 frame) {
  float d = length(w.xz - origin);
  float tauD = massRipple.y * pow(min(d / massRipple.z, 4.0), massRipple.w);
  vec2 cell = floor((w.xz + frame) / 20.0);
  float stagger = fract(sin(dot(cell, vec2(41.31, 289.17))) * 43758.5453) * massRipple2.z;
  return massRipple.x - tauD - stagger;
}
`;

// GLSL shared by the opaque owner pass and the overlay.
export const ARRIVE_COMMON = `
uniform sampler2D massArrive;
uniform float massNow;
vec4 massArriveState(ivec2 leaf) {
  ivec2 t = leaf - ivec2(massLeafRect.xy);
  if (t.x < 0 || t.y < 0 || t.x >= int(massLeafRect.z) || t.y >= int(massLeafRect.w)) return vec4(${NONE.toFixed(1)});
  return texelFetch(massArrive, t, 0);
}
`;

// The opaque m1 pass under ?arrive: a house leaves it as soon as a tile is present over its leaf (fading in
// included: the overlay covers the fade), and in c while its leaf waits (it is a ghost then).
export function opaqueHide(ghost, hybrid = false) {
  return `(massArriveState(massLeafCell).r > -1000.0${ghost ? ' || massArriveState(massLeafCell).g > -1000.0' : ''}`
    + `${hybrid ? ' || (massArriveState(massLeafCell).g > -1000.0 && massGhostWait > 0.0)'
      + ' || (massRipple2.w > 0.5 && massRippleAge((modelMatrix * vec4(transformed, 1.0)).xyz, massIntroOrigin, massFrame) < massRipple2.x + massRipple2.y)' : ''})`;
}

// The overlay: the same chunk geometry, drawn after the opaque pass, blended, pulled slightly towards the camera so it
// wins over the detailed building's coplanar walls without flicker.
export function overlayMaterial(variant, uniforms, slow = 1) {
  const spec = arriveSpec(variant, slow);
  const material = new THREE.MeshLambertMaterial({vertexColors: true, flatShading: true, transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4});
  material.name = `massing arrive ${variant}`;
  material.defines = {ARRIVE_BAND: spec.band ? 1 : 0, ARRIVE_GHOST: spec.ghost ? 1 : 0, ARRIVE_HYBRID: spec.hybrid ? 1 : 0};
  const band = new THREE.Vector3(...(spec.bandColour ?? [1, 1, 1]));
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms, {massArriveSeconds: {value: spec.seconds}, massArriveSpread: {value: spec.spread},
      massGhostIn: {value: spec.ghostIn ?? 0.6}, massBandColour: {value: band}});
    const common = 'uniform sampler2D massLeaves;\nuniform vec4 massLeafRect;\nuniform vec2 massFrame;\nuniform float massChunk;\nuniform float massLeaf;\n'
      + 'uniform float massArriveSeconds;\nuniform float massArriveSpread;\nuniform float massGhostIn;\nuniform float massArriveGain;\nuniform float massNight;\n'
      + 'uniform vec3 massBandColour;\nuniform float massGhostWait;\nuniform vec4 massSweep;\nuniform vec2 massIntroOrigin;\nuniform float massPulse;\nuniform float massIntroClear;\nuniform float massIntroRadius;\n'
      + RIPPLE_GLSL + 'uniform vec2 massRingWidth;\n'
      + ARRIVE_COMMON + GHOST_GLSL
      + 'varying float vArriveT;\nvarying float vGhost;\nvarying float vH;\nvarying vec3 vArriveWorld;\n';
    shader.vertexShader = common + shader.vertexShader
      .replace('#include <color_vertex>', `#include <color_vertex>
        vColor.rgb = mix(vColor.rgb / 12.92, pow((vColor.rgb + 0.055) / 1.055, vec3(2.4)), step(0.04045, vColor.rgb));
        vColor.a = 1.0;`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        {
          int massRaw = int(color.a * 255.0 + 0.5);
          int massCode = massRaw & 63;
          vH = massRaw >= 128 ? 0.0 : 1.0;
          vArriveT = -1.0; vGhost = 0.0;
          bool keep = false;
          vArriveWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
          if (massCode > 0) {
            ivec2 massChunkCell = ivec2(floor((modelMatrix[3].xz + massFrame) / massChunk));
            int k = massCode - 1;
            vec4 st = massArriveState(massChunkCell * 4 - 1 + ivec2(k - (k / 6) * 6, k / 6));
            // A diagonal wave across the leaf, so a leaf's houses do not all change on one frame.
            vec2 inLeaf = fract((vArriveWorld.xz + massFrame) / massLeaf);
            float lag = 0.5 * (inLeaf.x + inLeaf.y) * massArriveSpread;
            if (st.r > -1000.0) {
              float t = (massNow - st.r - lag) / massArriveSeconds;
              if (t < 1.0) { keep = true; vArriveT = max(t, 0.0); }
              #if ARRIVE_GHOST
                vGhost = st.g > -1000.0 ? clamp((st.r - st.g) / massGhostIn, 0.0, 1.0) : 0.0;
              #elif ARRIVE_HYBRID
                // Arriving from a ghost (the intro): the shell is there from the first frame.
                vGhost = massGhostWait > 0.0 && st.g > -1000.0 && st.g < st.r ? 1.0 : 0.0;
              #endif
            }
            #if ARRIVE_GHOST
              else if (st.g > -1000.0) { keep = true; vGhost = clamp((massNow - st.g - lag) / massGhostIn, 0.0, 1.0); }
            #elif ARRIVE_HYBRID
              // Ghost waiting only while the intro asks for it (massGhostWait, fading 1 -> 0 at its end).
              else if (st.g > -1000.0 && massGhostWait > 0.0) { keep = true; vGhost = massGhostWait * clamp((massNow - st.g) / 0.35, 0.0, 1.0); }
              // The ripple: ghost for G after the ring passes, then condense from the ground up for C.
              else if (massRipple2.w > 0.5) {
                float age = massRippleAge(vArriveWorld, massIntroOrigin, massFrame);
                if (age >= 0.0 && age < massRipple2.x) { keep = true; vGhost = 1.0; }
                else if (age >= massRipple2.x && age < massRipple2.x + massRipple2.y) { keep = true; vGhost = 1.0; vArriveT = (age - massRipple2.x) / massRipple2.y; }
              }
            #endif
          }
          if (!keep) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
        }`);
    shader.fragmentShader = common + shader.fragmentShader
      .replace('#include <opaque_fragment>', `
        vec3 massCol = outgoingLight;
        float massA = 1.0;
        if ((massGhostWait > 0.0 || massRipple2.w > 0.5) && length(vArriveWorld.xz - massIntroOrigin) < massIntroClear) discard;
        #if ARRIVE_GHOST
          if (vGhost > 0.0) {
            vec4 ghost = massGhost(normal, vViewPosition, vArriveWorld);
            massCol = mix(massCol, ghost.rgb, vGhost);
            massA = mix(1.0, ghost.a, vGhost);
          }
        #elif ARRIVE_HYBRID
          if (vGhost > 0.0 && vArriveT < 0.0) {
            vec4 ghost = massGhost(normal, vViewPosition, vArriveWorld);
            // The intro: a breathing pulse per block (40 m cells), and nothing before the scanner's front (massSweep:
            // ground axis xz, front in metres along it from massIntroOrigin, on), with a thin light at the front.
            vec2 cell = floor((vArriveWorld.xz + massFrame) / 40.0);
            float seed = fract(sin(dot(cell, vec2(12.9898, 78.233))) * 43758.5453);
            float pulse = mix(1.0, 0.55 + 0.45 * sin(massNow * 2.1 + seed * 6.2832), massPulse);
            float front = 1.0, line = 0.0;
            if (massSweep.w > 0.5) {
              float d = dot(vArriveWorld.xz - massIntroOrigin, massSweep.xy);
              front = smoothstep(massSweep.z + 4.0, massSweep.z - 40.0, d);
              // The scanner's line widens with distance so it still reads on the far city.
              float lw = 6.0 + 0.012 * length(vViewPosition);
              line = exp(-pow((d - massSweep.z) / lw, 2.0));
            }
            // In the intro the ghosts must carry the whole city by day: denser than the waiting ghosts of variant c.
            ghost.a = min(0.85, ghost.a * (1.0 + 0.5 * massPulse)) * pulse * front;
            ghost.rgb += massBandColour * 1.6 * line;
            ghost.a = max(ghost.a, 0.8 * line);
            massCol = mix(massCol, ghost.rgb, vGhost);
            massA = mix(1.0, ghost.a, vGhost);
          }
        #endif
        if (vArriveT >= 0.0) {
          #if ARRIVE_HYBRID
          // Behind the ripple's wave the exchange of a solid massing house for its detailed building is a plain
          // cross-fade (no cold shell, no band); the ripple's own condensing ghosts (vGhost = 1) keep them.
          if (massRipple2.w > 0.5 && vGhost < 0.5) { massA *= 1.0 - smoothstep(0.0, 1.0, vArriveT); } else {
          #endif
          #if ARRIVE_BAND
            float bw = 0.16;
            #if ARRIVE_HYBRID
              // The flash into a shell (the first ghostIn of the arrival), then the band climbs over the rest.
              float fs = massGhostIn / massArriveSeconds;
              float shell = max(smoothstep(0.0, fs, vArriveT), vGhost);
              float climb = clamp((vArriveT - fs) / (1.0 - fs), 0.0, 1.0);
              float p = vArriveT < fs ? -bw : climb * (1.0 + 2.0 * bw) - bw;
              vec4 ghost = massGhost(normal, vViewPosition, vArriveWorld);
              // Opaque: the house's own shading turned cool, with the ghost's edge light; not its transparency, and not
              // a flat white (a milky city by day).
              // (Linear light: a small edge term already reads bright.)
              float massEdge = pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 3.0);
              vec3 massShell = massCol * vec3(0.55, 0.72, 1.0) + ghost.rgb * (0.03 + 0.16 * massEdge);
              massCol = mix(massCol, massShell, shell);
            #else
              float p = vArriveT * (1.0 + 2.0 * bw) - bw;
            #endif
            float above = smoothstep(p - 0.03, p + 0.03, vH);
            float band = exp(-pow((vH - p) / (0.5 * bw), 2.0));
            float tail = (1.0 - above) * exp(-max(p - vH, 0.0) / 0.22) * 0.3 * (1.0 - vArriveT);
            // Roofs sit at height 1, so the band would light a whole roof at once: a flat white plate, worst at night.
            // Horizontal faces take a third of the light.
            vec3 massUp = normalize(cross(dFdx(vArriveWorld), dFdy(vArriveWorld)));
            float glow = (band + tail) * massArriveGain * (1.0 - 0.65 * abs(massUp.y));
            #if ARRIVE_GHOST
              massA = mix(massA, min(1.0, massA * 2.2), vGhost * vArriveT);
            #endif
            // Against the dark at night the same light reads far stronger: it is turned down there (flash cap).
            vec3 light = massBandColour * mix(1.4, 0.8, massNight);
            massCol = massCol * above + light * glow;
            massA = max(massA * above, clamp(glow, 0.0, 1.0));
          #else
            massA *= 1.0 - smoothstep(0.0, 1.0, vArriveT);
          #endif
          #if ARRIVE_HYBRID
          }
          #endif
        }
        #if ARRIVE_HYBRID
          // The ring's front climbing the walls it crosses (massRingWidth.x metres wide, set from the ring's speed so
          // a fast ring is not a hairline), and one faint ring massRingWidth.y metres behind it.
          if (massRipple2.w > 0.5) {
            float rd = length(vArriveWorld.xz - massIntroOrigin) - massIntroRadius;
            float rw = massRingWidth.x;
            float ring = exp(-pow(rd / rw, 2.0)) + 0.28 * exp(-pow((rd + massRingWidth.y) / (1.4 * rw), 2.0));
            massCol += massBandColour * mix(2.6, 1.2, massNight) * ring;
            massA = max(massA, 0.9 * ring);
          }
        #endif
        if (massA < 0.004) discard;
        gl_FragColor = vec4(massCol, massA);`);
  };
  material.customProgramCacheKey = () => `massing-arrive-${variant}-v13`;
  return material;
}

// The base layer's backdrop buildings with massing on: a clone of their material (the base layer's mask kept). Its
// fragments are dropped inside any massing chunk marked in `massCovered` (massing.js coveredChunks), so a pale box is
// never drawn where the chunk's massing houses stand, chunk by chunk as they arrive. Under ?arrive the boxes also take
// the variant's look. Returns the material to wear; the caller keeps the original to put back.
export const BACKDROP_CUT_GLSL = `
  {
    vec2 massCut = floor((vArriveWorld.xz + massFrame) / massChunk) - massCoveredRect.xy;
    if (all(greaterThanEqual(massCut, vec2(0.0))) && all(lessThan(massCut, massCoveredRect.zw))
        && texture2D(massCovered, (massCut + 0.5) / massCoveredRect.zw).r > 0.5) discard;
  }`;
export function backdropMaterial(original, variant, uniforms) {
  const spec = variant ? ARRIVE_VARIANTS[variant] : null;
  const material = original.clone();
  const previous = original.onBeforeCompile;
  if (spec?.ghost) Object.assign(material, {transparent: true, depthWrite: false});
  material.onBeforeCompile = (shader, renderer) => {
    previous?.call(original, shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    const cut = 'uniform vec2 massFrame;\nuniform float massChunk;\nuniform sampler2D massCovered;\nuniform vec4 massCoveredRect;\nvarying vec3 vArriveWorld;\n';
    const common = cut + (spec ? 'uniform float massNow;\nuniform float massNight;\nuniform sampler2D massGround;\nuniform vec4 massGroundRect;\nuniform float massGroundReady;\n' + GHOST_GLSL : '');
    shader.vertexShader = cut + shader.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
      vArriveWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
    let fragment = common + shader.fragmentShader.replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>${BACKDROP_CUT_GLSL}`);
    if (spec) fragment = fragment
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          vec2 uv = (vArriveWorld.xz + massFrame - massGroundRect.xy) / massGroundRect.zw;
          if (massGroundReady > 0.5 && all(greaterThan(uv, vec2(0.0))) && all(lessThan(uv, vec2(1.0))))
            diffuseColor.rgb = mix(diffuseColor.rgb * 0.8, texture2D(massGround, uv).rgb, 0.7);
        }`)
      .replace('#include <opaque_fragment>', spec.ghost ? `
        {
          gl_FragColor = massGhost(normalize(normal), vViewPosition, vArriveWorld);
        }` : '#include <opaque_fragment>');
    shader.fragmentShader = fragment;
  };
  const key = original.customProgramCacheKey;
  material.customProgramCacheKey = () => key.call(original) + `|backdrop-cut-${variant ?? 'none'}-v4`;
  return material;
}

export const ghostFrameMs = GHOST_FRAME_MS;
