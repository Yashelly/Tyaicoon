// The name of the selected thing, drawn straight on the map in the interface's own type (game/README.md, section 4):
// no patch, no box, only the glyphs' own shadow. A building's name stands above its roof on a thin leader; a street's name
// runs along the street at the clicked point; a stop, a monument or a fountain gets a leader from the clicked point; a
// vehicle's name follows it. One selection at a time. The element is placed with a transform only, from the frames the
// viewer renders anyway (`update()`), and fades when its object leaves the screen. Nothing here asks for a frame.
//
// The hook for the details card that will grow out of the name: `selection-change` (below) carries what was selected, and
// the root has `data-selection-type`, so the card can open from the name's own element.
import {Vector3} from 'three';
import {textAngle} from './selectable.js';
import {keepAddress} from './fact-text.js';

export function createSelectionName({element, camera, canvas}) {
  const root = element, title = root.querySelector('.sel-title'), sub = root.querySelector('.sel-sub'), detail = root.querySelector('.sel-detail'), text = root.querySelector('.sel-text');
  const point = new Vector3(), a = new Vector3(), b = new Vector3();
  let anchor = null, along = null, mode = 'leader', shown = false, onLost = null, lastKey = '', boxW = 0, boxH = 0, lostAt = 0;
  const GRACE_MS = 2500;   // a vehicle that is out of sight for a moment (its model is swapped for a far one) keeps its name
  const MARGIN = 10, REACH = 40;   // the leader's length is 40 px (hud.css); the name keeps 10 px from the screen's edge
  root.hidden = true;

  function place() {
    if (!shown) return;
    const here = typeof anchor === 'function' ? anchor() : anchor;
    if (!here) {
      const now = performance.now();
      lostAt ||= now;
      if (now - lostAt > GRACE_MS) { const lost = onLost; hide(); lost?.(); } else if (root.dataset.on !== 'false') root.dataset.on = 'false';
      return;
    }
    lostAt = 0;
    point.copy(here).project(camera);
    const width = canvas.clientWidth, height = canvas.clientHeight;
    const x = (point.x + 1) / 2 * width, y = (1 - point.y) / 2 * height;
    const on = point.z < 1 && x > -12 && x < width + 12 && y > -12 && y < height + 12;
    if (root.dataset.on !== String(on)) root.dataset.on = String(on);
    if (!on) return;
    // While the details block carries the name (data-details=open) the name's text is hidden (hud.css): only the ring moves, and the
    // text's transform is written again once it shows (the key carries the state, so the first frame after folding writes it).
    const quiet = root.dataset.details === 'open';
    const key = `${x.toFixed(1)},${y.toFixed(1)},${quiet}`;
    if (quiet) {
      if (key !== lastKey) { lastKey = key; root.style.transform = `translate3d(${x}px, ${y}px, 0)`; }
      return;
    }
    if (mode === 'along' && along) {
      a.copy(along[0]).project(camera); b.copy(along[1]).project(camera);
      const angle = textAngle((a.x + 1) / 2 * width, (1 - a.y) / 2 * height, (b.x + 1) / 2 * width, (1 - b.y) / 2 * height);
      const k = `${key},${angle.toFixed(3)}`;
      if (k !== lastKey) { lastKey = k; root.style.transform = `translate3d(${x}px, ${y}px, 0)`; text.style.transform = `translate(-50%, -50%) rotate(${angle}rad)`; }
      return;
    }
    if (key !== lastKey) {
      lastKey = key;
      root.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      // The name stands above its thing, under it when the top of the screen is too near, and never leaves the screen sideways.
      const flip = y - REACH - boxH < MARGIN + 40;
      if (root.dataset.flip !== String(flip)) root.dataset.flip = String(flip);
      const left = Math.min(Math.max(x - boxW / 2, MARGIN), Math.max(MARGIN, width - boxW - MARGIN));
      text.style.transform = `translateX(${left - x}px)`;
    }
  }
  // The kind under the name, then the address under the kind; either is left out when the data has none.
  function lines(kind, address) {
    sub.textContent = kind; sub.hidden = !kind;
    detail.textContent = keepAddress(address); detail.hidden = !address;   // a house number stays with its street
  }
  function measure() { boxW = text.offsetWidth; boxH = text.offsetHeight; }

  function hide() {
    shown = false; anchor = null; along = null; onLost = null; lastKey = ''; lostAt = 0;
    root.dataset.on = 'false';
    delete root.dataset.selectionType;
    // The fade is the element's own opacity transition; it leaves the layout once it has faded.
    clearTimeout(hide.timer);
    hide.timer = setTimeout(() => { if (!shown) root.hidden = true; }, 260);
  }

  return {
    // anchor: a Vector3 or a function returning one (null when the thing is gone); along: [Vector3, Vector3] points on a street.
    show({anchor: at, along: line = null, mode: how = 'leader', type = '', title: heading, subtitle = '', detail: address = '', onGone = null}) {
      clearTimeout(hide.timer);
      anchor = typeof at === 'function' ? at : at.clone();
      along = line ? [line[0].clone(), line[1].clone()] : null;
      mode = how; onLost = onGone; shown = true; lastKey = '';
      root.hidden = false;
      root.dataset.mode = how;
      root.dataset.selectionType = type;
      title.textContent = keepAddress(heading);
      lines(subtitle, address);
      root.dataset.on = 'false';
      measure();               // one style flush per selection, so that the fade starts from the hidden state
      place();
    },
    text(heading, subtitle = '', address = '') {
      if (!shown) return;
      title.textContent = keepAddress(heading); lines(subtitle, address);
      measure(); lastKey = ''; place();
    },
    // Where the anchor is on the screen now (px, relative to the canvas) and in the world: the details ease the camera with it.
    // Pass the canvas size when it is known (per frame), so that no layout is read.
    screen(width = canvas.clientWidth, height = canvas.clientHeight) {
      const here = shown ? (typeof anchor === 'function' ? anchor() : anchor) : null;
      if (!here) return null;
      point.copy(here).project(camera);
      if (point.z >= 1) return null;
      return {x: (point.x + 1) / 2 * width, y: (1 - point.y) / 2 * height, world: here};
    },
    hide,
    update: place,
    get visible() { return shown; },
  };
}
