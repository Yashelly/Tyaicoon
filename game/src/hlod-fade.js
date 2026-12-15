import * as THREE from 'three';
import {SCAN_GLSL} from './building-scan.js';

// Screen-door cross-fade between an HLOD parent and its children (docs/MUNICIPAL.md). While a tile fades,
// its meshes draw with "twin" materials: clones of their own material whose fragment shader adds a discard
// test against an interleaved-gradient dither, driven by one shared uniform that each mesh sets just before it
// is drawn: x = fade amount in [0, 1], y selects a mask side. A new node keeps the pixels where
// dither < x, the node it replaces keeps dither >= x, so the two cover every pixel exactly once and nothing
// pops. Outside a fade the meshes have their own materials back: a shader that may discard costs hidden-
// surface removal on tile-based GPUs, so it must not be drawn all the time. Shadows are not dithered: a
// parent and its children cast the same shapes, so the shadow map keeps the outgoing node's casters during
// the fade and is redrawn for the tile's box once the fade ends (tiles.js fadingBoxes); dithered casters gave
// noisy self-shadowing. Shader materials (tree impostors carry their own fade) switch without dither.

export const FADE_SECONDS = 0.3;

// Ground and simplified buildings must agree on when detail covers a
// square. Reversals can leave two partial masks that do not meet yet.
export function drawnLeaves(records) {
  const full = new Set(), low = new Map(), high = new Map();
  for (const r of records) {
    if (r.state !== 'built' || r.prepared === false) continue;
    if (r.displayed === false && !(r.fadingOn && r.result?.group?.visible)) continue;
    const side = r.fade?.value.y ?? (r.displayed === false ? 1 : 0);
    const x = r.fade?.value.x ?? .5;
    for (const leaf of r.entry.parent ? r.entry.leaves ?? [] : [r.entry]) {
      const key = `${leaf.column ?? 0},${leaf.row ?? 0}`;
      if (!r.fadingOn) full.add(key);
      else if (side) high.set(key, Math.min(high.get(key) ?? 1, x));
      else low.set(key, Math.max(low.get(key) ?? 0, x));
    }
  }
  for (const [key,x] of low) if (x >= high.get(key)) full.add(key);
  return full;
}
const fade = {value: new THREE.Vector2(1, 0)};
const scanOrigin = {value: 0};
const opaque = new THREE.Vector2(1, 0);
// Twins are per tile: three uploads a material's uniforms only when the material changes between draws, so two
// tiles fading in opposite directions must not share one.
const bases = new WeakMap();

function inject(shader) {
  shader.uniforms.hlodFade = fade;
  if (shader.fragmentShader.includes('uniform vec2 hlodFade;')) return;
  shader.uniforms.scanOrigin = scanOrigin;
  shader.vertexShader = 'varying vec3 scanWorld;\n' + shader.vertexShader.replace('#include <project_vertex>',
    '#include <project_vertex>\n scanWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
  shader.fragmentShader = SCAN_GLSL + 'varying vec3 scanWorld; uniform float scanOrigin; uniform vec2 hlodFade;\n' + shader.fragmentShader.replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
	if (hlodFade.y < 0.0) {
		if (clamp(scanPhase(scanWorld, scanOrigin), 0.01, 0.99) > hlodFade.x) discard;
	} else if (hlodFade.x < 1.0 || hlodFade.y > 0.5) {
		float hlodDither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
		if ((hlodFade.y > 0.5) == (hlodDither < hlodFade.x)) discard;
	}`);
}

// A material that already dithers: a twin, or a clone of one (Material.clone copies userData). The landmark
// highlight (architecture.js highlightFor) clones whatever the batch wears, a twin during a fade; twinning
// that clone again injected the uniform twice ('hlodFade' : redefinition) and the program failed to compile.
const dithers = material => Boolean(material?.userData?.hlodFade);

function twinOf(material, twins) {
  if (!material || material.isShaderMaterial || dithers(material)) return material;
  let twin = twins.get(material);
  if (!twin) {
    twin = material.clone();
    const previous = material.onBeforeCompile, key = material.customProgramCacheKey;
    twin.onBeforeCompile = (shader, renderer) => {
      previous?.call(material, shader, renderer);
      inject(shader);
    };
    twin.customProgramCacheKey = () => key.call(material) + '|hlod-fade-4';
    twin.userData.hlodFade = true;
    twins.set(material, twin);
    bases.set(twin, material);
  }
  return twin;
}

// For shader warm-up (warmup.js): the other material a mesh wears around a fade, so both programs exist
// before they are first drawn. A twin's own material, or a material with the program key of its twin.
const warmTwins = new WeakMap();
// The renderer acquires program references for compiled partners even
// when they never draw. WeakMap eviction alone cannot release them.
function releasePartner({target: material}) {
  material.removeEventListener('dispose', releasePartner);
  const partner = warmTwins.get(material);
  warmTwins.delete(material);
  partner?.dispose();
}
export function fadePartner(material) {
  const base = bases.get(material);
  if (base) return base;
  const partner = twinOf(material, warmTwins);
  if (partner !== material) material.addEventListener('dispose', releasePartner);
  return partner;
}

const hooked = new WeakSet();

// Gives each mesh callbacks that set the shared uniform from `state.fade` ({value: Vector2}) before it is drawn
// in the main pass. Cheap; the materials change only in setFading.
export function installFade(group, state) {
  group.traverse(object => {
    if (!object.isMesh || hooked.has(object)) return;
    hooked.add(object);
    const previous = object.onBeforeRender;
    object.onBeforeRender = function (renderer, scene, camera, geometry, material, group2) {
      previous?.call(this, renderer, scene, camera, geometry, material, group2);
      if (!dithers(material)) return;
      if (state.rise?.buildings.has(this)) {
        fade.value.set(state.rise.progress, -1);
        scanOrigin.value = state.rise.origin;
      } else fade.value.copy(state.fade?.value ?? opaque);
      material.uniformsNeedUpdate = true;
    };
  });
}

// Puts the dithering twins on (fading) or the meshes' own materials back. A material another module set while
// the tile faded is left alone.
export function setFading(group, state, on) {
  group.traverse(object => {
    if (!object.isMesh) return;
    const list = Array.isArray(object.material) ? object.material : [object.material];
    if (on) {
      if (list.some(m => bases.has(m))) return;
      state.twins ??= new Map();
      object.material = Array.isArray(object.material) ? object.material.map(m => twinOf(m, state.twins)) : twinOf(object.material, state.twins);
    } else {
      if (list.every(m => bases.has(m))) {
        object.material = Array.isArray(object.material) ? object.material.map(m => bases.get(m)) : bases.get(object.material);
      }
    }
  });
}
