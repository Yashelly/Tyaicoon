import * as THREE from 'three';

export function footprintShape(rings, project) {
  function ringPath(coordinates, path) {
    const points = coordinates.map(project);
    path.moveTo(points[0][0], -points[0][1]);
    for (const [x, z] of points.slice(1)) path.lineTo(x, -z);
    path.closePath();
    return path;
  }
  if (!rings[0] || rings[0].length < 4) return null;
  const shape = ringPath(rings[0], new THREE.Shape());
  shape.holes = rings.slice(1).filter(ring => ring.length >= 4).map(ring => ringPath(ring, new THREE.Path()));
  return shape;
}
