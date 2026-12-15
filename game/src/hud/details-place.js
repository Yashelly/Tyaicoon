// Where the details block stands next to the selected thing (game/README.md, section 4, "Details"). Pure: screen rectangles in,
// a placement out; no DOM, no three.js, so it runs in node tests and per frame without layout.
//
// The block must not cover the thing. In order of preference:
//   above   on the name's leader, its foot `reach` px over the top of the thing (the anchor is on the roof)
//   right / left   beside the thing, `gap` px from its screen box, top-aligned with the roof, on a leader from the anchor; the freer
//           side first, chosen after clamping to the screen (a side that only fits by sliding over the thing does not count)
//   below   under the thing, the last choice
// It never jumps: the previous placement is kept as long as it stays on the screen and clear of the thing. When nothing stands clear,
// the least covering place off the thing's mark is returned with `clear: false`; only the unfolded form asks the caller to ease the
// camera (`nudge`, once per opening), a plain selection never moves the view.
//
// placeDetails({anchor: {x, y}, box: {left, top, right, bottom} | null, size: {w, h}, view: {width, height},
//   reserve: {top, right, bottom, left}, previous: 'above' | 'right' | 'left' | 'below' | null, reach, gap, state: 'short' | 'full'})
//   -> {mode, x, y, clear, nudge, leader: null | {x1, y1, x2, y2}}   nudge: the caller may ease the camera (only unfolded, never clear)

export const PLACE = {reach: 40, gap: 22, margin: 4, around: 18};

const overlaps = (a, b, m = PLACE.margin) => a.left < b.right - m && a.right > b.left + m && a.top < b.bottom - m && a.bottom > b.top + m;
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

// The thing's screen box, or a small one around the anchor when it has none (a street, a stop seen from far away).
export function thingBox(anchor, box) {
  if (box && box.right > box.left && box.bottom > box.top) return box;
  const r = PLACE.around;
  return {left: anchor.x - r, right: anchor.x + r, top: anchor.y - r / 2, bottom: anchor.y + r};
}

function candidate(mode, {anchor, box, size, view, reserve, reach, gap}) {
  const {w, h} = size;
  const minX = reserve.left, maxX = view.width - reserve.right - w, minY = reserve.top, maxY = view.height - reserve.bottom - h;
  let x, y;
  if (mode === 'above') {
    y = Math.min(anchor.y, box.top) - reach - h;
    x = clamp(anchor.x - w / 2, minX, maxX);
    if (y < minY) return null;
  } else if (mode === 'below') {
    y = box.bottom + reach;
    x = clamp(anchor.x - w / 2, minX, maxX);
    if (y > maxY) return null;
  } else {
    x = mode === 'right' ? box.right + gap : box.left - gap - w;
    x = clamp(x, minX, maxX);
    y = clamp(Math.min(anchor.y, box.top) - 8, minY, maxY);
  }
  const rect = {left: x, top: y, right: x + w, bottom: y + h};
  const onScreen = rect.left >= minX - .5 && rect.right <= view.width - reserve.right + .5 && rect.top >= minY - .5 && rect.bottom <= view.height - reserve.bottom + .5;
  const clear = onScreen && !overlaps(rect, box);
  return {mode, x, y, rect, clear};
}

// The leader from the thing to the block: none above (the name's own leader joins them), a line from the anchor to the near edge
// beside, from the bottom of the thing to the block below.
function leaderFor(c, anchor, box) {
  if (c.mode === 'above') return null;
  if (c.mode === 'below') return {x1: anchor.x, y1: box.bottom + 2, x2: clamp(anchor.x, c.rect.left + 8, c.rect.right - 8), y2: c.rect.top - 4};
  const edge = c.mode === 'right' ? c.rect.left - 4 : c.rect.right + 4;
  return {x1: anchor.x, y1: anchor.y, x2: edge, y2: c.rect.top + 12};
}

export function placeDetails({anchor, box: raw = null, size, view, reserve = {top: 0, right: 0, bottom: 0, left: 0}, previous = null, reach = PLACE.reach, gap = PLACE.gap, state = 'short'}) {
  const box = thingBox(anchor, raw), ctx = {anchor, box, size, view, reserve, reach, gap};
  const freer = view.width - box.right >= box.left ? 'right' : 'left', other = freer === 'right' ? 'left' : 'right';
  const order = ['above', freer, other, 'below'];
  const done = (c, clear) => ({mode: c.mode, x: c.x, y: c.y, clear, nudge: !clear && state === 'full', leader: leaderFor(c, anchor, box)});
  // No jumps: keep the previous placement while it stays on the screen and clear of the thing.
  if (previous) {
    const kept = candidate(previous, ctx);
    if (kept?.clear) return done(kept, true);
  }
  const tried = order.map(mode => candidate(mode, ctx)).filter(Boolean);
  const best = tried.find(c => c.clear);
  if (best) return done(best, true);
  // Nothing stands clear. The block never moves the view for the short form (project, 2026-12-11: a click does not move the camera):
  // it stands where it covers the least of the thing, never over the thing's mark (the anchor), always on the screen. Beside first;
  // then the corners of the free screen, which is where a thing larger than the free screen leaves it (the old top-left corner).
  // Only the unfolded form asks for a camera ease (`nudge`).
  const area = c => { const r = c.rect; return Math.max(0, Math.min(r.right, box.right) - Math.max(r.left, box.left)) * Math.max(0, Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top)); };
  const onMark = c => anchor.x > c.rect.left - 8 && anchor.x < c.rect.right + 8 && anchor.y > c.rect.top - 8 && anchor.y < c.rect.bottom + 8;
  const {w, h} = size, minX = reserve.left, maxX = Math.max(minX, view.width - reserve.right - w), minY = reserve.top, maxY = Math.max(minY, view.height - reserve.bottom - h);
  const corner = (x, y) => ({mode: x + w / 2 < anchor.x ? 'left' : 'right', x, y, rect: {left: x, top: y, right: x + w, bottom: y + h}, clear: false});
  const beside = tried.filter(c => c.mode !== 'above' && c.mode !== 'below');
  const pool = [...beside, ...tried.filter(c => c.mode === 'above' || c.mode === 'below'), corner(minX, minY), corner(maxX, minY), corner(minX, maxY), corner(maxX, maxY)];
  const offMark = pool.filter(c => !onMark(c));
  const rank = (a, b) => area(a) - area(b) || pool.indexOf(a) - pool.indexOf(b);
  const pick = (offMark.length ? offMark : pool).sort(rank)[0];
  // Keep the previous side while it is about as good (within 15 % of the least cover) and off the mark: no flip-flop while the camera moves.
  if (previous) {
    const kept = (offMark.length ? offMark : pool).find(c => c.mode === previous);
    if (kept && area(kept) <= area(pick) * 1.15 + 1) return done(kept, false);
  }
  return done(pick, false);
}

// Where the camera should bring the anchor so that the block can stand above the thing (the screen point the ease aims at).
export function easeTarget({anchor, box: raw, size, view, reserve, reach = PLACE.reach}) {
  const box = thingBox(anchor, raw), lift = anchor.y - box.top;
  // A thing bigger than the free screen (a long block seen close) leaves no clear spot wherever the camera stands: no ease (null).
  const freeW = view.width - reserve.left - reserve.right, freeH = view.height - reserve.top - reserve.bottom;
  if (box.right - box.left > freeW - size.w - PLACE.gap && box.bottom - box.top > freeH - size.h - reach) return null;
  // Room above for the block; the anchor goes no lower than three quarters of the screen (a tall thing may run off the bottom).
  const y = Math.min(view.height * .75, reserve.top + size.h + reach + 16 + lift);
  return {x: (reserve.left + view.width - reserve.right) / 2, y};
}

// Where an unfolded block that does not fit cuts its scrolling body: after the last whole row that fits, never between two lines of a
// row (a city line cut after "13,015 buildings are modelled on" reads as a broken sentence), and nothing of the next row kept (`peek`
// 0: a peeking first line under the controls read as a cut row too). `units`: the bottoms of the rows, px from the top of the body's
// content. Returns the content height to keep, or null when everything fits (or not even the first row does: then the plain cut stands).
export function wholeCut(units, allowed, peek = 0) {
  const total = units.length ? Math.max(...units) : 0;
  if (total <= allowed + 1) return null;
  let best = null;
  for (const bottom of units) if (bottom + peek <= allowed && (best === null || bottom > best)) best = bottom;
  return best === null ? null : Math.min(allowed, best + peek);
}

// The phone's sheet must leave the selected thing clear: the screen point the camera should bring the anchor to so that the thing's
// screen box ends `gap` px above the sheet (and keeps below the top reserve), or a zoom-out factor first when the thing is taller than
// the room above the sheet; null when it is clear already.
export function sheetClear({anchor, box: raw, sheetTop, top = 60, gap = 16}) {
  const box = thingBox(anchor, raw), room = sheetTop - gap - top, h = box.bottom - box.top;
  if (box.bottom <= sheetTop - gap && box.top >= top - 1) return null;
  if (room <= 20) return null;
  if (h > room) return {zoom: Math.min(3, (h / room) * 1.12)};
  const dy = box.bottom > sheetTop - gap ? box.bottom - (sheetTop - gap) : box.top - top;   // up, or down when the top ran off
  return {x: anchor.x, y: anchor.y - dy};
}

// Which edge of the scrolling body fades: only an edge with a row (or part of one) beyond it. The body's scroll height alone also counts
// a few pixels of marks, margins and glyph shadow, and a fade on that dimmed the last whole row (the city line, 2026-12-11).
// `rows`: [{top, bottom}] in px relative to the visible content box (0 … height). `cut`: the body was cut after a whole row.
export function edgeFade(rows, height, cut = false) {
  const below = rows.some(r => r.bottom > height + 1), above = rows.some(r => r.top < -1);
  return below && above ? 'both' : below ? (cut ? 'cut' : 'bottom') : above ? 'top' : '';
}
