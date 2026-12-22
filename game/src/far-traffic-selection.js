// SPDX-License-Identifier: GPL-3.0-or-later
import {IndirectStorageBufferAttribute, StorageBufferAttribute, Vector3, Vector4} from 'three/webgpu';
import {
  Fn, If, Loop, dot, instanceIndex, localId, max, select, sqrt, storage, uint,
  uniform, uniformArray, vertexIndex, workgroupArray, workgroupBarrier,
} from 'three/tsl';

// The active road window is bounded to 4096 segments. Give each lane up to
// 32 consecutive segments, then prefix-sum the counts within one workgroup.
// Appending with atomicAdd would reorder overlapping transparent dashes.
const LANES = 128;

export function createTrafficSelection(renderer, {quad, lineGeometry, capacity, slots}) {
  if (!renderer.backend?.isWebGPUBackend || !Number.isInteger(capacity) || capacity < 1 || capacity > LANES * 32) {
    throw new Error('GPU traffic selection needs WebGPU and a window of 1–4096 segments.');
  }
  const span = Math.ceil(capacity / LANES);
  const segments = new StorageBufferAttribute(capacity * 3, 4);
  const roads = storage(segments, 'vec4', capacity * 3).toReadOnly();
  const ids = new StorageBufferAttribute(capacity, 1, Uint32Array);
  const visible = storage(ids, 'uint', capacity);
  const dashArgs = new IndirectStorageBufferAttribute(new Uint32Array([slots * 6, 0, 0, 0, 0]), 1);
  const tintArgs = new IndirectStorageBufferAttribute(new Uint32Array([0, 1, 0, 0]), 1);
  const dash = storage(dashArgs, 'uint', 5), tint = storage(tintArgs, 'uint', 4);
  const eye = uniform(new Vector3()), cutoff = uniform(0), margin = uniform(0), spread = uniform(0);
  const count = uniform(0, 'uint');
  const planes = Array.from({length: 4}, () => new Vector4(0, 0, 0, 0));
  const sides = uniformArray(planes);
  const scan = workgroupArray('uint', LANES);
  const selectRoads = Fn(() => {
    const lane = localId.x, start = lane.mul(uint(span));
    const mask = uint(0).toVar(), total = uint(0).toVar();
    Loop({start: 0, end: span, type: 'uint'}, ({i}) => {
      const index = start.add(i);
      If(index.lessThan(count), () => {
        const base = index.mul(uint(3));
        const a = roads.element(base).xyz.toVar(), b = roads.element(base.add(1)).xyz.toVar();
        const da = a.sub(eye), db = b.sub(eye);
        const far = max(dot(da, da), dot(db, db)).toVar();
        const pad = margin.add(sqrt(far).add(margin).mul(spread)).add(24);
        const keep = far.greaterThanEqual(cutoff).toVar();
        for (let k = 0; k < 4; k++) {
          const plane = sides.element(k);
          keep.assign(keep.and(max(dot(plane.xyz, a), dot(plane.xyz, b)).add(plane.w).greaterThanEqual(pad.negate())));
        }
        If(keep, () => {
          mask.assign(mask.bitOr(uint(1).shiftLeft(i)));
          total.addAssign(uint(1));
        });
      });
    });
    scan.element(lane).assign(total);
    workgroupBarrier();
    for (let step = 1; step < LANES; step *= 2) {
      // Read the previous round completely before any lane writes this round.
      const offset = uint(step);
      const add = select(lane.greaterThanEqual(offset), scan.element(max(lane, offset).sub(offset)), uint(0)).toVar();
      workgroupBarrier();
      scan.element(lane).addAssign(add);
      workgroupBarrier();
    }
    const end = scan.element(lane).toVar();
    const out = end.sub(total).toVar();
    Loop({start: 0, end: span, type: 'uint'}, ({i}) => {
      If(mask.bitAnd(uint(1).shiftLeft(i)).notEqual(uint(0)), () => {
        visible.element(out).assign(start.add(i));
        out.addAssign(uint(1));
      });
    });
    If(lane.equal(uint(LANES - 1)), () => {
      dash.element(1).assign(end);
      tint.element(0).assign(end.mul(uint(2)));
    });
  })().compute(LANES, [LANES]);

  // Keep the CPU draw range valid even for an empty selection. The GPU
  // supplies the actual per-pass counts without any readback during play.
  quad.instanceCount = capacity;
  quad.setIndirect(dashArgs);
  lineGeometry.setDrawRange(0, capacity * 2);
  lineGeometry.setIndirect(tintArgs);
  const order = storage(ids, 'uint', capacity).toReadOnly();
  const body = order.element(instanceIndex).mul(uint(3));
  const line = order.element(vertexIndex.shiftRight(uint(1))).mul(uint(3));
  const second = vertexIndex.bitAnd(uint(1));
  const info = roads.element(line.add(2));
  return {
    inputs: {
      dash: {p0: roads.element(body).xyz, p1: roads.element(body.add(1)).xyz, piece: roads.element(body.add(2)).xyz},
      tint: {position: roads.element(line.add(second)).xyz, piece: info.xyz, along: select(second.equal(uint(0)), 0, info.w)},
    },
    bind({ids, endpoints, lines, linkSlots}) {
      count.value = ids.length;
      const data = segments.array;
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i], link = lines.pieces.link[id], p = 6 * i, j = 12 * i;
        for (let axis = 0; axis < 3; axis++) {
          data[j + axis] = endpoints[p + axis];
          data[j + 4 + axis] = endpoints[p + 3 + axis];
        }
        data[j + 8] = lines.pieces.offset[id];
        data[j + 9] = lines.lengths[link];
        data[j + 10] = linkSlots.get(link);
        data[j + 11] = Math.hypot(lines.pieces.x1[id] - lines.pieces.x0[id], lines.pieces.z1[id] - lines.pieces.z0[id]);
      }
      segments.needsUpdate = true;
    },
    update(view) {
      eye.value.copy(view.eye);
      cutoff.value = view.cutoff;
      margin.value = view.margin;
      spread.value = view.turn + 0.004 + 6 * view.pixelWorld;
      for (let k = 0; k < 4; k++) {
        const side = view.planes?.[k];
        if (side) planes[k].set(side.normal.x, side.normal.y, side.normal.z, side.constant);
        else planes[k].set(0, 0, 0, 0);
      }
      renderer.compute(selectRoads);
    },
    // Only the offline parity check needs to inspect what was drawn.
    buffers: {ids, dashArgs, tintArgs, segments},
    dispose() {
      selectRoads.dispose();
      // These are storage bindings, outside the geometry's vertex attributes.
      // Three r180 does not release them with the geometry.
      for (const buffer of [segments, ids, dashArgs, tintArgs]) {
        if (renderer.backend.has(buffer)) renderer.backend.destroyAttribute(buffer);
      }
    },
  };
}
