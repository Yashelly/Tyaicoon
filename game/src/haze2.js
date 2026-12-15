// Haze version 2 (?haze=2 with ?massing=1; proposal in docs/MUNICIPAL.md, "Haze 2"). Aerial perspective instead
// of a fog wall: the haze grows with view depth z and never reaches the background colour.
//
//   h(z) = cap · (1 − exp(−z / L)),   L = d / −ln(1 − target / cap)
//
// d is the camera's distance to the point it looks at, so h(d) = target exactly at every zoom, h rises monotonically
// with depth and stays below cap at the horizon. One formula for every profile; a profile may only change the cap.
//
// three.js linear fog has two uniforms (fogNear, fogFar). Haze 2 passes −L in fogNear, so a negative near selects
// the formula in the shader. fogFar keeps today's haze far edge, which nothing draws with any more but the
// individual-car and transit draw limits read (road-traffic.js, transit-street.js): those limits stay where they are
// today. The chunk is patched only when the flag is on, so the default game compiles today's shaders.
export const HAZE2 = Object.freeze({target: 0.15, cap: 0.6});

export function haze2Length(distance, target = HAZE2.target, cap = HAZE2.cap) {
  return Math.max(1, distance) / -Math.log(1 - target / cap);
}

export function haze2At(depth, distance, target = HAZE2.target, cap = HAZE2.cap) {
  return cap * (1 - Math.exp(-Math.max(0, depth) / haze2Length(distance, target, cap)));
}

const LINEAR = 'float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );';
export function patchFogChunk(ShaderChunk, cap = HAZE2.cap) {
  if (!ShaderChunk.fog_fragment.includes(LINEAR)) throw new Error('three.js fog chunk changed; haze 2 cannot patch it.');
  ShaderChunk.fog_fragment = ShaderChunk.fog_fragment.replace(LINEAR,
    `float fogFactor = fogNear < 0.0 ? ${cap.toFixed(4)} * ( 1.0 - exp( vFogDepth / fogNear ) ) : smoothstep( fogNear, fogFar, vFogDepth );`);
}
