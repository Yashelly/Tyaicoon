// One-line name label next to the selected object in the game view (game/README.md, a stand-in until the
// selection card of M4). The label follows the clicked point on screen; the outline comes from main.js.
import {Vector3} from 'three';
import {buildingTitle, outdoorAdNames, readable} from './object-inspection.js';

export function selectionName(feature, architecture) {
  const properties = feature?.properties ?? {};
  const id = String(feature?.id ?? '');
  if (Object.hasOwn(outdoorAdNames, properties.kind)) return outdoorAdNames[properties.kind];
  if (id.startsWith('building-') || properties.height_m != null || properties.activity) return buildingTitle(properties, architecture);
  if (architecture) return architecture.name || buildingTitle(properties, architecture);
  const name = typeof properties.name === 'string' ? properties.name.trim() : '';
  if (name) return name;
  const kind = properties.kind === 'water' ? properties.waterType ?? 'water' : properties.kind ?? properties.highway;
  return kind ? readable(kind) : 'Selected object';
}

export function createSelectionLabel(element, camera, canvas) {
  const anchor = new Vector3(), projected = new Vector3();
  let visible = false;
  function place() {
    if (!visible) return;
    projected.copy(anchor).project(camera);
    const behind = projected.z > 1 || Math.abs(projected.x) > 1.2 || Math.abs(projected.y) > 1.2;
    element.hidden = behind;
    if (behind) return;
    const width = canvas.clientWidth, height = canvas.clientHeight;
    element.style.transform = `translate(${(projected.x + 1) / 2 * width}px, ${(1 - projected.y) / 2 * height}px)`;
  }
  return {
    show(point, text) {
      anchor.copy(point);
      element.textContent = text;
      element.title = text;
      visible = true;
      place();
    },
    text(text) { if (visible) { element.textContent = text; element.title = text; } },
    hide() { visible = false; element.hidden = true; },
    update: place,
  };
}
