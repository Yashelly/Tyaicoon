import * as THREE from 'three';

const roofProfiles = {
  gabled: (across) => 1 - across,
  hipped: (across, along) => Math.min(1 - across, 1 - along),
  pyramidal: (across, along) => 1 - Math.max(across, along),
  dome: (across, along) => Math.sqrt(Math.max(0, 1 - across ** 2 - along ** 2)),
  shed: (_across, _along, signedAcross) => (1 + signedAcross) / 2,
};

export function subdivideTriangle(a, b, c, maxEdge, emit) {
  const longest = Math.max(a.distanceTo(b), a.distanceTo(c), b.distanceTo(c));
  if (longest <= maxEdge) {
    emit(a, b, c);
    return;
  }
  const ab = a.clone().lerp(b, 0.5);
  const ac = a.clone().lerp(c, 0.5);
  const bc = b.clone().lerp(c, 0.5);
  subdivideTriangle(a, ab, ac, maxEdge, emit);
  subdivideTriangle(ab, b, bc, maxEdge, emit);
  subdivideTriangle(ac, bc, c, maxEdge, emit);
  subdivideTriangle(ab, bc, ac, maxEdge, emit);
}

export function modeledRoof(shape, roofShape, height, base, elevation) {
  if (!Object.hasOwn(roofProfiles, roofShape)) return null;
  const profile = roofProfiles[roofShape];
  const contour = shape.extractPoints(1);
  const axis = new THREE.Vector2(1, 0);
  for (let index = 1; index < contour.shape.length; index++) {
    const edge = contour.shape[index].clone().sub(contour.shape[index - 1]);
    if (edge.lengthSq() > axis.lengthSq()) axis.copy(edge);
  }
  axis.normalize();
  const crossAxis = new THREE.Vector2(-axis.y, axis.x);
  const longRange = new THREE.Box2();
  for (const point of contour.shape) {
    longRange.expandByPoint(new THREE.Vector2(point.dot(axis), point.dot(crossAxis)));
  }
  const span = longRange.getSize(new THREE.Vector2());
  const center = longRange.getCenter(new THREE.Vector2());
  if (span.x < 1 || span.y < 1) return null;
  const roofDepth = Math.min(height * 0.3, span.y * 0.36, 12);
  const eave = base + height - roofDepth;
  const roofElevation = point => {
    const along = THREE.MathUtils.clamp((point.dot(axis) - center.x) / (span.x / 2), -1, 1);
    const across = THREE.MathUtils.clamp((point.dot(crossAxis) - center.y) / (span.y / 2), -1, 1);
    return eave + roofDepth * profile(Math.abs(across), Math.abs(along), across);
  };
  const positions = [];
  const addSurface = (point, y) => positions.push(point.x, y, -point.y);
  const flat = new THREE.ShapeGeometry(shape);
  const vertices = flat.getAttribute('position');
  const indices = flat.getIndex();
  const maxEdge = roofShape === 'dome' ? 1.5 : 3.5;
  const boundary = new Map();
  for (let index = 0; index < indices.count; index += 3) {
    const [ia, ib, ic] = [indices.getX(index), indices.getX(index + 1), indices.getX(index + 2)];
    const triangle = [ia, ib, ic].map(id => new THREE.Vector2(vertices.getX(id), vertices.getY(id)));
    const [a, b, c] = triangle;
    const longest = Math.max(a.distanceTo(b), a.distanceTo(c), b.distanceTo(c));
    const segments = 2 ** Math.max(0, Math.ceil(Math.log2(longest / maxEdge)));
    for (const [from, to, start, end] of [[ia, ib, a, b], [ib, ic, b, c], [ic, ia, c, a]]) {
      const key = from < to ? `${from}:${to}` : `${to}:${from}`;
      if (boundary.has(key)) boundary.delete(key);
      else boundary.set(key, { start: end, end: start, segments });
    }
    subdivideTriangle(...triangle, maxEdge, (p1, p2, p3) => {
      for (const point of [p1, p2, p3]) addSurface(point, roofElevation(point));
    });
  }
  flat.dispose();
  for (const { start, end, segments } of boundary.values()) {
    for (let segment = 0; segment < segments; segment++) {
      const a = start.clone().lerp(end, segment / segments);
      const b = start.clone().lerp(end, (segment + 1) / segments);
      const bottomA = elevation(a.x, -a.y) - 0.15;
      const bottomB = elevation(b.x, -b.y) - 0.15;
      const topA = roofElevation(a);
      const topB = roofElevation(b);
      addSurface(a, bottomA);
      addSurface(a, topA);
      addSurface(b, topB);
      addSurface(a, bottomA);
      addSurface(b, topB);
      addSurface(b, bottomB);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return geometry;
}
