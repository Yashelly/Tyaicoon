import {Box3, Frustum, Matrix4, Mesh, Ray, StaticDrawUsage} from 'three';

// A merged tile can span several kilometres. Keep its single draw and the original face
// order for picking, but skip whole runs at either end that cannot touch the viewport.
const RUN = 128 * 3;
const installed = new WeakSet();
const runs = new WeakMap();
const pending = new Set();
let scheduled = false;

// Share one small idle budget across all arriving tiles. Until a mesh is ready it draws
// normally. Evicting a tile removes its unfinished work, including any partially built bounds.
function schedule() {
  if (scheduled || !pending.size) return;
  scheduled = true;
  if (typeof requestIdleCallback === 'function') requestIdleCallback(prepare, {timeout: 40});
  else setTimeout(prepare, 16);
}

function prepare(deadline) {
  scheduled = false;
  // A busy renderer may only receive timed-out callbacks with zero timeRemaining().
  const budget = deadline?.didTimeout ? 1 : Math.min(1.5, deadline?.timeRemaining() ?? 1.5);
  const end = performance.now() + budget;
  for (const job of pending) {
    do {
      if (job.next().done) {
        pending.delete(job);
        break;
      }
    } while (performance.now() < end);
    if (performance.now() >= end) break;
  }
  schedule();
}

function staticMaterial(material) {
  // The land-cover shader (extraUnits) can move ground vertices to match the base map.
  return material?.isMaterial && !material.isShaderMaterial && !material.displacementMap &&
    !material.wireframe && material.userData.extraUnits === undefined;
}

function staticCount(mesh) {
  if (!mesh.isMesh || mesh.isInstancedMesh || mesh.isBatchedMesh || mesh.isSkinnedMesh) return 0;
  const geometry = mesh.geometry, position = geometry.attributes.position, index = geometry.index;
  if (geometry.morphAttributes.position || !position?.isBufferAttribute || position.itemSize !== 3 ||
    position.usage !== StaticDrawUsage || position.normalized || !(position.array instanceof Float32Array) ||
    (index && (!index.isBufferAttribute || index.usage !== StaticDrawUsage || !index.array))) return 0;
  const count = index?.count ?? position.count;
  return count >= 8 * RUN && count % 3 === 0 ? count : 0;
}

export function installStaticRanges(group) {
  group.traverse(mesh => {
    if (installed.has(mesh) || !staticMaterial(mesh.material)) return;
    const count = staticCount(mesh);
    if (!count) return;
    const geometry = mesh.geometry, position = geometry.attributes.position, index = geometry.index;
    installed.add(mesh);
    const job = build(mesh, geometry, position, index, count);
    const cancel = () => {
      pending.delete(job);
      geometry.removeEventListener('dispose', cancel);
    };
    geometry.addEventListener('dispose', cancel);
    pending.add(job);
  });
  schedule();
}

// A roof probe can arrive before the idle builder or the picking BVH.
// Both paths finish the same job, with a weak cache keyed by geometry.
function runsFor(geometry, position, index, count) {
  let data = runs.get(geometry);
  if (data && data.position === position && data.index === index &&
      data.xyz === position.array && data.indices === index?.array &&
      data.version === position.version && data.indexVersion === index?.version) return data;
  data = {position, index, xyz: position.array, indices: index?.array,
    version: position.version, indexVersion: index?.version,
    bounds: new Float32Array(Math.ceil(count / RUN) * 6)};
  data.job = measure(data, count);
  runs.set(geometry, data);
  return data;
}

function* measure({xyz, indices, bounds}, count) {
  for (let first = 0, offset = 0; first < count; first += RUN, offset += 6) {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    const end = Math.min(first + RUN, count);
    for (let i = first; i < end; i++) {
      const j = (indices ? indices[i] : i) * 3;
      const x = xyz[j], y = xyz[j + 1], z = xyz[j + 2];
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); z0 = Math.min(z0, z);
      x1 = Math.max(x1, x); y1 = Math.max(y1, y); z1 = Math.max(z1, z);
    }
    // Pad the local boxes for GPU float rounding close to a clipping plane.
    bounds[offset] = x0 - .25; bounds[offset + 1] = y0 - .25; bounds[offset + 2] = z0 - .25;
    bounds[offset + 3] = x1 + .25; bounds[offset + 4] = y1 + .25; bounds[offset + 5] = z1 + .25;
    if (end % (16 * RUN) === 0) yield;
  }
}

function* build(mesh, geometry, position, index, count) {
  if (!position.array?.length || (index && !index.array?.length)) return;
  const {bounds, xyz, indices, version, indexVersion, job} = runsFor(geometry, position, index, count);
  yield* job;
  function trim(camera, shape, material, group, range) {
    // Other passes can supply replacement materials or a partial draw range of their own.
    if (shape !== geometry || !camera?.isCamera || !staticMaterial(material) || group ||
      shape.drawRange.start !== 0 || shape.drawRange.count !== Infinity ||
      shape.attributes.position !== position || shape.index !== index ||
      position.version !== version || index?.version !== indexVersion ||
      position.array !== xyz || index?.array !== indices) return null;
    visibleSpan(bounds, count, camera, mesh.matrixWorld, range);
    const saved = shape.drawRange;
    shape.drawRange = range;
    return saved;
  }

  const before = mesh.onBeforeRender, after = mesh.onAfterRender;
  const range = {start: 0, count: 0};
  let original;
  mesh.onBeforeRender = function (renderer, scene, camera, shape, material, group) {
    before.call(this, renderer, scene, camera, shape, material, group);
    // Selection highlights can borrow the source mesh's callbacks.
    if (this === mesh) original = trim(camera, shape, material, group, range);
  };
  mesh.onAfterRender = function (renderer, scene, camera, shape, material, group) {
    if (this === mesh && original) {
      geometry.drawRange = original;
      original = null;
    }
    after.call(this, renderer, scene, camera, shape, material, group);
  };

  if (!mesh.castShadow) return;
  // A building outside the eye view can still shadow a visible street. Each sun cascade
  // clips against its own light camera, using the same padded runs as the main draw.
  const beforeShadow = mesh.onBeforeShadow, afterShadow = mesh.onAfterShadow;
  const shadowRange = {start: 0, count: 0};
  let shadowOriginal;
  mesh.onBeforeShadow = function (renderer, object, eye, light, shape, depth, group) {
    beforeShadow.call(this, renderer, object, eye, light, shape, depth, group);
    if (this !== mesh || object !== mesh || !mesh.castShadow || !light?.isOrthographicCamera ||
      mesh.customDepthMaterial || mesh.customDistanceMaterial || !depth?.isMeshDepthMaterial ||
      Object.hasOwn(depth, 'onBeforeCompile') || !staticMaterial(mesh.material) || shape?.morphAttributes?.position) return;
    shadowOriginal = trim(light, shape, depth, group, shadowRange);
  };
  mesh.onAfterShadow = function (renderer, object, eye, light, shape, depth, group) {
    if (this === mesh && object === mesh && shadowOriginal) {
      geometry.drawRange = shadowOriginal;
      shadowOriginal = null;
    }
    afterShadow.call(this, renderer, object, eye, light, shape, depth, group);
  };
}

const clip = new Matrix4(), frustum = new Frustum(), box = new Box3();
const local = new Ray(), inverse = new Matrix4();

// Until the worker BVH arrives, a drag may otherwise test every triangle
// in several overlapping city blocks for each of the camera's five probes.
// Keep Three's exact triangle, material, layer and distance tests.
export function intersectRoof(mesh, raycaster, hits) {
  const shape = mesh.geometry, count = staticCount(mesh);
  if (!count || shape.boundsTree || mesh.raycast !== Mesh.prototype.raycast ||
      shape.drawRange.start || shape.drawRange.count !== Infinity || Array.isArray(mesh.material)) {
    raycaster.intersectObject(mesh, false, hits);
    return;
  }
  if (!mesh.layers.test(raycaster.layers)) return;
  const {bounds, job} = runsFor(shape, shape.attributes.position, shape.index, count);
  while (!job.next().done) { /* finish only this mesh's pending bounds */ }
  local.copy(raycaster.ray).applyMatrix4(inverse.copy(mesh.matrixWorld).invert());
  const saved = shape.drawRange;
  const range = {start: 0, count: 0};
  try {
    shape.drawRange = range;
    for (let i = 0; i < bounds.length; i += 6) {
      box.min.fromArray(bounds, i);
      box.max.fromArray(bounds, i + 3);
      if (!local.intersectsBox(box)) continue;
      range.start = i / 6 * RUN;
      range.count = Math.min(RUN, count - range.start);
      mesh.raycast(raycaster, hits);
    }
  } finally {
    shape.drawRange = saved;
  }
}

function intersects(bounds, offset) {
  box.min.fromArray(bounds, offset);
  box.max.fromArray(bounds, offset + 3);
  return frustum.intersectsBox(box);
}

function visibleSpan(bounds, count, camera, world, range) {
  clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(world);
  frustum.setFromProjectionMatrix(clip, camera.coordinateSystem, camera.reversedDepth);
  let low = 0, high = bounds.length;
  while (low < high && !intersects(bounds, low)) low += 6;
  while (high > low + 6 && !intersects(bounds, high - 6)) high -= 6;
  range.start = Math.min(count, low / 6 * RUN);
  range.count = Math.min(count, high / 6 * RUN) - range.start;
}
