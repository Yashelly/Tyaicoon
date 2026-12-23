// SPDX-License-Identifier: GPL-3.0-or-later
// Shared vertex and fragment graphs for the WebGPU and WebGL 2 backends of WebGPURenderer.
import {DoubleSide, NodeMaterial} from 'three/webgpu';
import {
  Fn, If, attribute, ceil, clamp, distance, dot, exp2, float, floor, fract, ivec2,
  log2, max, min, mix, mod, normalize, sin, smoothstep, step, textureLoad, uniform,
  varyingProperty, vec3, vec4,
} from 'three/tsl';

// Each road owns two adjacent RGBA texels. The same table drives the ordinary
// traffic layer. Load by integer coordinate so float filtering is unnecessary.
function trafficState(uniforms) {
  const live = source => uniform(source.value).onRenderUpdate(() => source.value);
  const eye = uniform(uniforms.eye.value);
  const pixelWorld = live(uniforms.pixelWorld);
  const start = live(uniforms.nearStart), end = live(uniforms.nearEnd);
  const width = uniforms.texWidth.value;
  const texel = i => textureLoad(uniforms.linkData.value, ivec2(mod(i, width), floor(i.div(width)))).toVar();
  return {
    eye, dt: live(uniforms.dt), night: live(uniforms.night), wall: live(uniforms.wall),
    queueSpeed: live(uniforms.queueSpeed),
    link: piece => [texel(piece.z.mul(2)), texel(piece.z.mul(2).add(1))],
    pixelAt: point => pixelWorld.mul(distance(point, eye)),
    nearFade: point => smoothstep(start, end, distance(point, eye)),
    // Shift along the view ray to keep distant traffic above the terrain.
    biased: point => point.add(normalize(eye.sub(point)).mul(max(3, distance(point, eye).mul(0.003)))),
  };
}

// Select every 2^k-th car. The next level fades out alternate slots while
// keeping the surviving vehicles in place, even as the camera moves.
function thin(spacing, flow, pixel) {
  const level = clamp(log2(max(pixel.mul(4).div(spacing), 1)), 0, 6).toVar();
  const stride = exp2(floor(level)).toVar();
  const phase = flow.div(stride).toVar();
  const gap = spacing.mul(stride).toVar();
  return {
    gap, offset: fract(phase).mul(gap), parity: mod(floor(phase), 2),
    drop: fract(level).mul(step(level, 5.999)),
  };
}

function dashPosition(state, inputs, colour) {
  const {p0, p1, piece} = inputs;
  const {dt, night, queueSpeed, wall, eye} = state;
  const corner = attribute('corner', 'vec2'), slot = attribute('slot', 'float');
  const [a, b] = state.link(piece);
  const length = piece.y, offset = piece.x;
  const segment = distance(p0.xz, p1.xz).toVar();
  const pixel = state.pixelAt(p0.add(p1).mul(0.5)).toVar();
  const movingEnd = length.mul(b.x.oneMinus()).toVar();
  const flow = a.x.add(a.y.mul(dt)).add(a.z.mul(0.5).mul(dt).mul(dt));
  const moving = thin(a.w, flow, pixel);
  const lo = max(offset, 0), hi = min(offset.add(segment), movingEnd);
  const first = ceil(lo.sub(moving.offset).div(moving.gap)).toVar();
  const count = hi.greaterThan(lo).select(
    max(0, floor(hi.sub(moving.offset).div(moving.gap)).sub(first).add(1)), float(0)
  ).toVar();

  const queued = slot.greaterThanEqual(count);
  const index = first.add(slot).toVar();
  const s = moving.offset.add(index.mul(moving.gap)).toVar();
  const spacing = moving.gap.toVar(), parity = moving.parity.toVar(), drop = moving.drop.toVar();
  If(queued, () => {
    const queue = thin(b.y, b.z.add(queueSpeed.div(b.y).mul(dt)), pixel);
    const start = max(offset, movingEnd), end = min(offset.add(segment), length);
    index.assign(ceil(start.sub(queue.offset).div(queue.gap)).add(slot).sub(count));
    s.assign(queue.offset.add(index.mul(queue.gap)));
    If(end.lessThanEqual(start).or(s.greaterThan(end)), () => { s.assign(-1); });
    spacing.assign(queue.gap);
    parity.assign(queue.parity);
    drop.assign(queue.drop);
  });

  // Empty slots collapse to a point. Only occupied slots need the appearance
  // calculations. Using positionNode also gives scene fog the correct view depth.
  const position = vec3(0).toVar();
  colour.assign(vec4(0));
  If(s.greaterThanEqual(0), () => {
    const leaving = mod(index.sub(parity).add(256), 2);
    const dir = normalize(vec3(p1.x.sub(p0.x), 0, p1.z.sub(p0.z))).toVar();
    const side = vec3(dir.z.negate(), 0, dir.x);
    const centre = mix(p0, p1, clamp(s.sub(offset).div(max(segment, 0.001)), 0, 1));
    const px = state.pixelAt(centre).toVar();
    const load = queued.select(float(1), smoothstep(0.04, 1, px.div(a.w))).toVar();
    const extra = night.oneMinus().mul(0.2);
    const width = max(1.9, mix(1.1, 2.4, load).add(extra).mul(px));
    const size = max(4.5, mix(1.6, 2.2, load).add(extra).mul(px));
    const extent = queued.select(max(size, spacing.mul(mix(0.6, 1.05, night))), size);
    const coverage = clamp(min(1, float(1.9).div(px)).mul(min(1, float(4.5).div(px))).mul(4),
      mix(0.75, 0.55, night), 1);
    const lane = centre.add(side.mul(max(2.5, px.mul(0.8)))).toVar();
    const world = lane.add(dir.mul(corner.x).mul(extent).mul(0.5)).add(side.mul(corner.y).mul(width).mul(0.5));
    position.assign(state.biased(world));

    const away = dot(dir.xz, normalize(lane.xz.sub(eye.xz))).greaterThan(0);
    const h = fract(sin(piece.z.mul(12.9898).add(index.mul(78.233))).mul(43758.5453)).toVar();
    const paint = h.lessThan(0.55).select(vec3(0.98, 0.98, 0.96), vec3(0.2, 0.21, 0.23));
    const glint = night.oneMinus().mul(step(h, 0.55)).mul(step(fract(h.mul(37).add(wall.mul(0.35))), 0.035));
    const body = mix(paint, vec3(1, 0.97, 0.85).mul(1.6), glint);
    const lights = away.select(vec3(1, 0.1, 0.05), vec3(1, 0.97, 0.9));
    const jam = mix(vec3(1, 0.62, 0.12), vec3(0.95, 0.18, 0.1), step(2.5, b.w));
    const brake = mix(vec3(0.78, 0.36, 0.27), jam, night);
    const intensity = step(1.5, b.w).mul(mix(0.15, 0.45, night)).mul(mix(0.6, 1, load));
    const rgb = mix(mix(body, lights, night), brake, intensity);

    const edge = min(spacing.mul(0.4), length.mul(0.25));
    const ends = smoothstep(0, edge, s).mul(queued.select(float(1), smoothstep(0, edge, length.sub(s))));
    const alpha = coverage.mul(state.nearFade(lane)).mul(mix(0.9, 1, night))
      .mul(mix(mix(0.3, 1, load), mix(0.9, 1, load), night)).mul(ends).mul(drop.mul(leaving).oneMinus());
    colour.assign(vec4(rgb, alpha));
  });
  return position;
}

function tintPosition(state, {position, piece, along}, colour) {
  const [a, b] = state.link(piece);
  const inQueue = step(piece.y.mul(b.x.oneMinus()), piece.x.add(along));
  const pixel = state.pixelAt(position);
  const spacing = mix(a.w, b.y, inQueue);
  const perPixel = clamp(pixel.div(max(spacing, 0.1)), 0, 1);
  const dense = smoothstep(1.2, 2.4, spacing.div(pixel)).oneMinus();
  const congested = step(1.5, b.w);
  const glow = mix(vec3(1, 0.78, 0.5), vec3(1, 0.25, 0.12), congested);
  const rgb = mix(vec3(0.9, 0.9, 0.88), glow, state.night);
  const alpha = perPixel.mul(0.6).add(0.12).mul(max(dense, congested.mul(0.5).mul(state.night)))
    .mul(mix(0.5, 1, state.night)).mul(state.nearFade(position));
  colour.assign(vec4(rgb, alpha));
  return state.biased(position.add(vec3(0, 0.5, 0)));
}

function trafficMaterial(position) {
  const material = new NodeMaterial();
  material.transparent = true;
  material.depthWrite = false;
  const colour = varyingProperty('vec4');
  material.positionNode = Fn(() => position(colour))();
  material.fragmentNode = Fn(() => {
    colour.a.lessThan(0.004).discard();
    return colour;
  })();
  return material;
}

// An indirect draw can fetch the same inputs from storage by visible ID.
// The CPU-selected path uses the original instanced and line attributes.
export function createTrafficMaterials(uniforms, inputs = {}) {
  const state = trafficState(uniforms);
  const dash = trafficMaterial(colour => dashPosition(state, inputs.dash ?? {
    p0: attribute('p0', 'vec3'), p1: attribute('p1', 'vec3'), piece: attribute('piece', 'vec3'),
  }, colour));
  dash.side = DoubleSide;
  dash.forceSinglePass = true;
  const tint = trafficMaterial(colour => tintPosition(state, inputs.tint ?? {
    position: attribute('position', 'vec3'), piece: attribute('piece', 'vec3'), along: attribute('along', 'float'),
  }, colour));
  return {dash, tint};
}
